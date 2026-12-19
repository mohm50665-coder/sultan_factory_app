import { describe, expect, it } from "vitest";
import { applyCommand } from "../shared/operations-engine";
import {
  APPROVED_MACHINE_NAMES,
  sortMachines,
} from "../shared/operations-machines";
import { calculateProductionYarnUsage } from "../shared/operations-production-calculations";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";

const at = new Date("2026-12-20T07:00:00.000Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const admin: OpActor = {
  id: 1,
  name: "أدمن اختبار",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير الإنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const rosso: OpActor = {
  id: 3,
  name: "موظف الروسو",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const sales: OpActor = {
  id: 4,
  name: "مندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const staff = [admin, director, rosso, sales];
const options = { staff, productionReceiverId: 2 };
const orderData = (name = "اختبار الإنتاج"): OpData => ({
  name,
  size: "M",
  color: "أبيض",
  colorNumber: "0012",
  type: "رياضي",
  orderKind: "product",
  source: "warehouse",
  pairs: 24,
  yarnComposition: [
    { name: "قطن ممشط", percentage: 80 },
    { name: "نايلون", percentage: 20 },
  ],
  customer: { name: "عميل اختبار", phone: "0500000000" },
  dueAt: "2026-12-23T12:00:00.000Z",
  signature,
  attachments: [{ key: "private/operations/1/design.pdf", name: "design.pdf" }],
});
const finishData = (
  firstPairs = 11,
  secondPairs = 1,
  wasteGrams = 5,
): OpData => ({
  firstPairs,
  secondPairs,
  needles: 2,
  wasteGrams,
  yarnUsedGrams: 999999,
  components: [
    { name: "قطن ممشط", grams: 8, unitPricePerKg: 20 },
    { name: "نايلون", grams: 2, unitPricePerKg: 30 },
  ],
  manufacturingCostPerPair: 0.3,
  receiverId: rosso.id,
  signature,
});
function fixture(receive = true) {
  let state = EMPTY_OP_STATE();
  let sequence = 0;
  const run = (action: string, data: OpData, id?: string, actor = admin) => {
    const record = state.records.find((record) => record.id === id);
    const command = {
      key: `prod-fixture-${++sequence}`,
      action,
      data,
      ...(id ? { id, version: record?.version } : {}),
    };
    const result = applyCommand(state, command, actor, at, options);
    state = result.state;
    return result;
  };
  const order = run("order.submit", orderData()).record!;
  if (receive) run("order.receive", { signature }, order.id, director);
  const machines = ["RS1", "RS2"].map(
    (name) => run("machine.save", { name }).record!,
  );
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const group = (overrides: OpData = {}): OpCommand => ({
    key: `group-${++sequence}`,
    action: "batch.startGroup",
    data: {
      machineIds: machines.map((machine) => machine.id),
      machineAllocations: machines.map((machine) => ({ machineId: machine.id, plannedPairs: 12 })),
      shiftId: shift.id,
      products: [{ orderId: order.id }],
      signature,
      ...overrides,
    },
  });
  return {
    run,
    group,
    order,
    machines,
    shift,
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
  };
}
function expectUnchanged<T>(state: T, before: T) {
  expect(state).toEqual(before);
}

describe("atomic production commands", () => {
  it("starts two independent batches for one order and one shift with one atomic retryable command", () => {
    const f = fixture();
    const before = structuredClone(f.state);
    const command = f.group();
    const result = applyCommand(f.state, command, director, at, options);
    expectUnchanged(f.state, before);
    expect(result.records).toHaveLength(2);
    expect(new Set(result.records!.map((record) => record.id)).size).toBe(2);
    expect(result.records!.map((record) => record.data.machineId)).toEqual(
      f.machines.map((machine) => machine.id),
    );
    for (const batch of result.records!)
      expect(batch).toMatchObject({
        kind: "batch",
        status: "running",
        data: {
          orderId: f.order.id,
          orderNumber: f.order.reference,
          orderDate: f.order.createdAt,
          shiftId: f.shift.id,
          firstPairs: 0,
          secondPairs: 0,
          startedAt: at.toISOString(),
        },
      });
    expect(result.state.movements).toEqual([]);
    const retry = applyCommand(
      result.state,
      command,
      director,
      new Date(at.getTime() + 1000),
      options,
    );
    expect(retry.idempotent).toBe(true);
    expect(retry.records).toEqual(result.records);
    expect(retry.state).toEqual(result.state);
    expect(() =>
      applyCommand(
        result.state,
        {
          ...command,
          data: { ...command.data, machineIds: [f.machines[0].id] },
        },
        director,
        at,
        options,
      ),
    ).toThrow("مفتاح");
  });
  it("supports a full-length root key and keeps internal child keys inaccessible to public callers", () => {
    const f = fixture();
    const command = { ...f.group(), key: "k".repeat(128) };
    const result = applyCommand(f.state, command, director, at, options);
    expect(result.records).toHaveLength(2);
    expect(
      applyCommand(result.state, command, director, at, options).idempotent,
    ).toBe(true);
    const child = result.state.events.find((event) =>
      event.key.includes("#production-"),
    )!;
    expect(() =>
      applyCommand(
        result.state,
        child.snapshot._command,
        director,
        at,
        options,
      ),
    ).toThrow("مفتاح");
  });
  it("rolls back the entire pure state if any selected machine or order is invalid", () => {
    const f = fixture();
    const before = structuredClone(f.state);
    expect(() =>
      applyCommand(
        f.state,
        f.group({ machineIds: [f.machines[0].id, "missing-machine"] }),
        director,
        at,
        options,
      ),
    ).toThrow();
    expectUnchanged(f.state, before);
    expect(() =>
      applyCommand(
        f.state,
        f.group({
          products: [{ orderId: f.order.id }, { orderId: "missing-order" }],
        }),
        director,
        at,
        options,
      ),
    ).toThrow();
    expectUnchanged(f.state, before);
  });
  it("enforces each machine capacity before exposing any partial group result", () => {
    const f = fixture();
    for (let i = 0; i < 5; i++) {
      const order = f.run("order.submit", orderData(`منتج سعة ${i}`)).record!;
      f.run("order.receive", { signature }, order.id, director);
      f.run(
        "batch.start",
        {
          machineId: f.machines[1].id,
          shiftId: f.shift.id,
          orderId: order.id,
          signature,
        },
        undefined,
        director,
      );
    }
    const before = structuredClone(f.state);
    expect(() =>
      applyCommand(f.state, f.group(), director, at, options),
    ).toThrow("خمسة");
    expectUnchanged(f.state, before);
  });
  it("rejects duplicates, missing signatures, non-production staff, unreceived and blocked roots", () => {
    const f = fixture();
    expect(() =>
      applyCommand(
        f.state,
        f.group({ machineIds: [f.machines[0].id, f.machines[0].id] }),
        director,
        at,
        options,
      ),
    ).toThrow("تكرر");
    expect(() =>
      applyCommand(
        f.state,
        f.group({
          products: [{ orderId: f.order.id }, { orderId: f.order.id }],
        }),
        director,
        at,
        options,
      ),
    ).toThrow("تكرر");
    expect(() =>
      applyCommand(f.state, f.group({ signature: "" }), director, at, options),
    ).toThrow("توقيع");
    expect(() =>
      applyCommand(f.state, f.group(), sales, at, options),
    ).toThrow();
    const unreceived = fixture(false);
    expect(() =>
      applyCommand(unreceived.state, unreceived.group(), director, at, options),
    ).toThrow("استلام");
    f.run("record.disable", { reason: "إيقاف اختبار", signature }, f.order.id);
    expect(() =>
      applyCommand(f.state, f.group(), director, at, options),
    ).toThrow();
  });
  it("finishes quantities, computes gross yarn and transfers to one chosen Rosso worker together", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const batch = started.records![0];
    const command = {
      key: "finish-and-send",
      action: "batch.finishAndSend",
      id: batch.id,
      version: batch.version,
      data: finishData(),
    };
    const before = structuredClone(started.state);
    const result = applyCommand(started.state, command, director, at, options);
    expectUnchanged(started.state, before);
    expect(result.record).toMatchObject({
      status: "sent",
      assigneeId: 3,
      data: {
        firstPairs: 11,
        secondPairs: 1,
        needles: 2,
        yarnUsedGrams: 125,
        wasteGrams: 5,
        wastePercentage: 4,
        receiverId: 3,
        endedAt: at.toISOString(),
        sentAt: at.toISOString(),
      },
    });
    expect(result.records).toHaveLength(2);
    expect(result.records![1]).toMatchObject({
      kind: "stage",
      status: "pending",
      assigneeId: 3,
      data: {
        batchId: batch.id,
        stage: "rosso",
        orderId: f.order.id,
        orderNumber: f.order.reference,
        name: f.order.data.name,
        size: "M",
        color: "أبيض",
        colorNumber: "0012",
        firstPairs: 11,
        secondPairs: 1,
      },
    });
    const events = result.state.events.filter(
      (event) => event.recordId === batch.id,
    );
    expect(events.map((event) => event.action)).toContain("batch.finish");
    expect(events.map((event) => event.action)).toContain("batch.send");
    expect(
      events.find((event) => event.action === "batch.finish")?.snapshot
        .yarnUsedGrams,
    ).toBe(125);
    expect(result.state.movements).toEqual([]);
    const retry = applyCommand(result.state, command, director, at, options);
    expect(retry.idempotent).toBe(true);
    expect(retry.records).toEqual(result.records);
    expect(retry.state).toEqual(result.state);
  });
  it("transfers actual quantities with unknown yarn usage when component weights are zero", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const batch = started.records![0];
    const result = applyCommand(
      started.state,
      {
        key: "finish-without-weights",
        action: "batch.finishAndSend",
        id: batch.id,
        version: batch.version,
        data: {
          ...finishData(),
          components: [
            { name: "قطن ممشط", grams: 0 },
            { name: "نايلون", grams: 0 },
          ],
        },
      },
      director,
      at,
      options,
    );
    expect(result.record).toMatchObject({
      status: "sent",
      data: {
        firstPairs: 11,
        secondPairs: 1,
        yarnUsedGrams: null,
        wastePercentage: null,
        wasteGrams: 5,
      },
    });
    expect(
      result.records?.find((record) => record.kind === "stage"),
    ).toMatchObject({
      assigneeId: rosso.id,
      data: { firstPairs: 11, secondPairs: 1 },
    });
    expect(result.state.movements).toEqual([]);
  });
  it("rejects invalid or inactive receivers, bad quantities and missing signature without a half-finish or profile update", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const batch = started.records![0];
    const before = structuredClone(started.state);
    for (const patch of [
      { receiverId: 99 },
      { receiverId: sales.id },
      { signature: "" },
      { firstPairs: 25 },
      { needles: -1 },
      { wasteGrams: -1 },
    ]) {
      expect(() =>
        applyCommand(
          started.state,
          {
            key: `invalid-${JSON.stringify(patch).length}`,
            action: "batch.finishAndSend",
            id: batch.id,
            version: batch.version,
            data: { ...finishData(), ...patch },
          },
          director,
          at,
          options,
        ),
      ).toThrow();
      expectUnchanged(started.state, before);
    }
    expect(() =>
      applyCommand(
        started.state,
        {
          key: "inactive-receiver",
          action: "batch.finishAndSend",
          id: batch.id,
          version: batch.version,
          data: finishData(),
        },
        director,
        at,
        {
          ...options,
          staff: [
            ...staff.filter((person) => person.id !== 3),
            { ...rosso, isActive: 0 },
          ],
        },
      ),
    ).toThrow();
    expectUnchanged(started.state, before);
  });
  it("aggregates actual quantities across machines and requires explicit current technical version review", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const [first, second] = started.records!;
    const done = applyCommand(
      started.state,
      {
        key: "first-machine",
        action: "batch.finishAndSend",
        id: first.id,
        version: first.version,
        data: finishData(),
      },
      director,
      at,
      options,
    );
    expect(() =>
      applyCommand(
        done.state,
        {
          key: "stale-tech",
          action: "batch.finishAndSend",
          id: second.id,
          version: second.version,
          data: finishData(),
        },
        director,
        at,
        options,
      ),
    ).toThrow("إصدار");
    const master = done.state.records.find(
      (record) => record.id === first.data.productId,
    )!;
    expect(() =>
      applyCommand(
        done.state,
        {
          key: "too-many",
          action: "batch.finishAndSend",
          id: second.id,
          version: second.version,
          data: {
            ...finishData(13, 0),
            reviewedTechnicalProductVersion: master.version,
          },
        },
        director,
        at,
        options,
      ),
    ).toThrow("يتجاوز");
    const complete = applyCommand(
      done.state,
      {
        key: "second-machine",
        action: "batch.finishAndSend",
        id: second.id,
        version: second.version,
        data: {
          ...finishData(10, 2, 10),
          reviewedTechnicalProductVersion: master.version,
        },
      },
      director,
      at,
      options,
    );
    expect(
      complete.state.records
        .filter((record) => record.kind === "batch")
        .reduce(
          (sum, record) =>
            sum + record.data.firstPairs + record.data.secondPairs,
          0,
        ),
    ).toBe(24);
    expect(
      complete.state.records.filter((record) => record.kind === "stage"),
    ).toHaveLength(2);
    expect(
      complete.state.records.find((record) => record.id === f.order.id)?.data
        .pairs,
    ).toBe(24);
    expect(complete.state.movements).toEqual([]);
  });
  it("allows the selected Rosso worker to receive each real stage without creating stock", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const batch = started.records![0];
    const done = applyCommand(
      started.state,
      {
        key: "handoff-receive",
        action: "batch.finishAndSend",
        id: batch.id,
        version: batch.version,
        data: finishData(),
      },
      director,
      at,
      options,
    );
    const stage = done.records!.find((record) => record.kind === "stage")!;
    const received = applyCommand(
      done.state,
      {
        key: "rosso-receive",
        action: "stage.receive",
        id: stage.id,
        version: stage.version,
        data: { signature },
      },
      rosso,
      at,
      options,
    );
    expect(received.record).toMatchObject({
      status: "received",
      assigneeId: rosso.id,
      data: { receivedAt: at.toISOString(), firstPairs: 11, secondPairs: 1 },
    });
    expect(received.state.movements).toEqual([]);
  });
  it("preserves the separate legacy finished/edit/send route", () => {
    const f = fixture();
    const started = applyCommand(f.state, f.group(), director, at, options);
    const batch = started.records![0];
    // This case deliberately represents a pre-allocation persisted batch.
    const historical = started.state.records.find((row) => row.id === batch.id)!;
    delete historical.data.plannedPairs;
    delete historical.data.productionAllocationVersion;
    const finished = applyCommand(
      started.state,
      {
        key: "legacy-finish",
        action: "batch.finish",
        id: batch.id,
        version: batch.version,
        data: { ...finishData(), yarnUsedGrams: 500 },
      },
      director,
      at,
      options,
    );
    expect(finished.record?.status).toBe("finished");
    expect(finished.record?.data.yarnUsedGrams).toBe(500);
    const sent = applyCommand(
      finished.state,
      {
        key: "legacy-send",
        action: "batch.send",
        id: batch.id,
        version: finished.record!.version,
        data: { receiverId: 3, signature },
      },
      director,
      at,
      options,
    );
    expect(sent.record?.status).toBe("sent");
  });
  it("syncs only missing approved references without reordering old ids or recreating blocked names", () => {
    const f = fixture();
    f.run("machine.save", { name: "NS2" });
    const blocked = f.state.records.find(
      (record) => record.kind === "machine" && record.data.name === "NS2",
    )!;
    f.run("record.disable", { reason: "مرجع محجوب", signature }, blocked.id);
    const originals = structuredClone(
      f.state.records.filter((record) => record.kind === "machine"),
    );
    const command = {
      key: "sync-approved",
      action: "machine.syncApproved",
      data: {},
    };
    expect(() => applyCommand(f.state, command, sales, at, options)).toThrow();
    const result = applyCommand(f.state, command, director, at, options);
    const machines = result.state.records.filter(
      (record) => record.kind === "machine",
    );
    expect(machines).toHaveLength(28);
    expect(sortMachines(machines).map((record) => record.data.name)).toEqual(
      APPROVED_MACHINE_NAMES,
    );
    for (const record of originals)
      expect(machines.find((current) => current.id === record.id)).toEqual(
        record,
      );
    const same = applyCommand(
      result.state,
      { ...command, key: "sync-approved-again" },
      director,
      at,
      options,
    );
    expect(same.state.records).toEqual(result.state.records);
    expect(
      applyCommand(same.state, command, director, at, options).idempotent,
    ).toBe(true);
  });
});

describe("automatic production yarn denominator", () => {
  it("includes both grades once and adds only actual waste", () => {
    expect(
      calculateProductionYarnUsage(11, 1, [{ grams: 8 }, { grams: 2 }], 5),
    ).toEqual({
      pairWeightGrams: 10,
      productWeightGrams: 120,
      yarnUsedGrams: 125,
      wastePercent: 4,
    });
  });
  it.each([
    { components: [] },
    { components: [{ grams: 0 }] },
    { components: [{ grams: NaN }] },
  ])(
    "does not invent yarn consumption without valid positive component weight: %j",
    ({ components }) => {
      expect(
        calculateProductionYarnUsage(12, 0, components, 5).wastePercent,
      ).toBeNull();
    },
  );
});
