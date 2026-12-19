import { describe, expect, it } from "vitest";
import {
  applyCommand,
  isSafeOperationsInlineRaster,
} from "../shared/operations-engine";
import { getYarnCustodyBalance } from "../shared/operations-yarn-custody";
import { operationsCommandSchema } from "../server/operations-router";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";

const at = new Date("2026-12-20T07:00:00.000Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const image =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrwoAAAAASUVORK5CYII=";
const admin: OpActor = {
  id: 1,
  name: "أدمن معزول",
  role: "admin",
  isActive: 1,
};
const rosso: OpActor = {
  id: 2,
  name: "روسو معزول",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const options = { staff: [admin, rosso], productionReceiverId: 1 };
const finish = (patch: OpData = {}): OpData => ({
  productionEntryVersion: 3,
  firstPairs: 11,
  secondPairs: 1,
  needles: 2,
  wasteGrams: 5,
  yarnUsedGrams: 99999,
  components: [
    { name: "قطن ممشط", grams: 8 },
    { name: "نايلون", grams: 2 },
  ],
  image,
  attachments: [],
  signature,
  receiverId: 2,
  ...patch,
});
function fixture(machineCount = 3, linked = true, v3 = true) {
  let state = EMPTY_OP_STATE(),
    seq = 0;
  const run = (action: string, data: OpData = {}, id?: string) => {
    const row = state.records.find((record) => record.id === id);
    const command: OpCommand = {
      key: `custody-${++seq}`,
      action,
      data,
      ...(id ? { id, version: row!.version } : {}),
    };
    const result = applyCommand(state, command, admin, at, options);
    state = result.state;
    return { ...result, command };
  };
  const order = run("order.submit", {
    name: "جورب عهدة",
    size: "M",
    color: "أبيض",
    type: "رياضي",
    orderKind: "product",
    source: "warehouse",
    pairs: 12 * machineCount,
    yarnComposition: [
      { name: "قطن ممشط", percentage: 80 },
      { name: "نايلون", percentage: 20 },
    ],
    customer: { name: "عميل معزول", phone: "0500000000" },
    dueAt: "2026-12-23T12:00:00Z",
    signature,
    attachments: [{ key: "private/operations/1/design.pdf" }],
  }).record!;
  run("order.receive", { signature }, order.id);
  const machines = Array.from(
    { length: machineCount },
    (_, i) => run("machine.save", { name: `M${i}` }).record!,
  );
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const yarn: OpRecord = {
    id: "op-9999-1",
    kind: "yarn_request",
    reference: "CUSTODY-1",
    status: "received",
    version: 1,
    ownerId: 1,
    assigneeId: 1,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
    data: {
      productionOrderId: order.id,
      materialsWorkflowVersion: 2,
      receivedResponseCount: 1,
      receiveSignature: signature,
      receivedGrams: 99999,
      lines: [
        {
          name: "صنف مستودع مختلف",
          grams: 1000,
          issuedGrams: 900,
          receivedGrams: 200,
        },
        { name: "ثان", grams: 1000, issuedGrams: 900, receivedGrams: 100 },
      ],
      materials: [{ quantity: 999, receivedQuantity: 999, unit: "حبة" }],
    },
  };
  state.records.push(yarn);
  const groupData = {
    machineIds: machines.map((row) => row.id),
    machineAllocations: machines.map((row) => ({ machineId: row.id, plannedPairs: 12 })),
    shiftId: shift.id,
    products: [
      { orderId: order.id, ...(linked ? { yarnRequestId: yarn.id } : {}) },
    ],
    signature,
    ...(v3 ? { productionEntryVersion: 3 } : {}),
  };
  const start = () => run("batch.startGroup", groupData);
  return {
    run,
    start,
    order,
    yarn,
    machines,
    groupData,
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
    current(id: string) {
      return state.records.find((row) => row.id === id)!;
    },
    reviewed(batch: OpRecord, patch: OpData = {}) {
      return finish({
        reviewedTechnicalProductVersion: state.records.find(
          (row) => row.id === batch.data.productId,
        )!.version,
        ...patch,
      });
    },
  };
}

describe("canonical yarn custody read contract", () => {
  it("uses only v2 received yarn lines, never aggregate issued/requested or raw materials", () => {
    const f = fixture();
    const before = structuredClone(f.state);
    expect(getYarnCustodyBalance(f.state, f.yarn.id)).toEqual({
      receivedGrams: 300,
      consumedGrams: 0,
      remainingGrams: 300,
    });
    expect(f.state).toEqual(before);
    f.current(f.yarn.id).data.lines = [];
    expect(getYarnCustodyBalance(f.state, f.yarn.id).receivedGrams).toBe(0);
    f.current(f.yarn.id).data.lines = [{ issuedGrams: 999 }];
    expect(getYarnCustodyBalance(f.state, f.yarn.id).receivedGrams).toBeNull();
  });
  it("uses legacy receivedGrams only and retains unknown receipts", () => {
    const f = fixture();
    f.current(f.yarn.id).data = {
      receivedGrams: 42,
      lines: [{ receivedGrams: 999 }],
    };
    expect(getYarnCustodyBalance(f.state, f.yarn.id).receivedGrams).toBe(42);
    delete f.current(f.yarn.id).data.receivedGrams;
    expect(getYarnCustodyBalance(f.state, f.yarn.id).remainingGrams).toBeNull();
    expect(getYarnCustodyBalance(f.state, "missing").receivedGrams).toBeNull();
  });
  it("counts sent, disabled and deleted executed batches canonically without counting events or running allocations twice", () => {
    const f = fixture();
    const batches = f.start().records!;
    f.run("batch.finishAndSend", f.reviewed(batches[0]), batches[0].id);
    f.run("batch.finishAndSend", f.reviewed(batches[1]), batches[1].id);
    f.current(batches[0].id).data.adminLifecycle = { state: "disabled" };
    f.current(batches[1].id).data.adminLifecycle = { state: "deleted" };
    expect(getYarnCustodyBalance(f.state, f.yarn.id)).toEqual({
      receivedGrams: 300,
      consumedGrams: 250,
      remainingGrams: 50,
    });
    expect(
      getYarnCustodyBalance(f.state, f.yarn.id, batches[0].id).consumedGrams,
    ).toBe(125);
    f.current(batches[0].id).data.yarnUsedGrams = 88888;
    expect(getYarnCustodyBalance(f.state, f.yarn.id).consumedGrams).toBe(250);
  });
  it("returns null for any unknown historical effect and preserves a real historical deficit", () => {
    const f = fixture();
    const [batch] = f.start().records!;
    Object.assign(f.current(batch.id), { status: "sent" });
    Object.assign(f.current(batch.id).data, {
      ...finish({ components: [], yarnUsedGrams: null }),
      endedAt: at.toISOString(),
    });
    expect(getYarnCustodyBalance(f.state, f.yarn.id)).toEqual({
      receivedGrams: 300,
      consumedGrams: null,
      remainingGrams: null,
    });
    f.current(batch.id).data.components = finish().components;
    f.current(f.yarn.id).data.lines = [{ receivedGrams: 10 }];
    expect(getYarnCustodyBalance(f.state, f.yarn.id).remainingGrams).toBe(-115);
  });
});

describe("atomic production custody and v3 entry", () => {
  it("finishes without needlesUsed or a fabricated value and deducts canonical usage once across retry/send", () => {
    const f = fixture();
    const [batch] = f.start().records!;
    expect(batch.data.productionEntryVersion).toBe(3);
    const data = f.reviewed(batch);
    expect(Object.hasOwn(data, "needlesUsed")).toBe(false);
    expect(operationsCommandSchema.safeParse({
      key: "finish-without-needles-used",
      action: "batch.finishAndSend",
      data,
    }).success).toBe(true);
    const result = f.run("batch.finishAndSend", data, batch.id);
    expect(result.record?.data).toMatchObject({
      yarnUsedGrams: 125,
      needles: 2,
      image,
      productionEntryVersion: 3,
    });
    expect(result.record?.data.needlesUsed).toBeUndefined();
    expect(Object.hasOwn(result.record!.data, "needlesUsed")).toBe(false);
    expect(f.current(f.yarn.id).data).toMatchObject({
      productionConsumedGrams: 125,
      productionRemainingGrams: 175,
    });
    const events = f.state.events.filter(
      (event) => event.action === "yarn.consume",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      recordId: f.yarn.id,
      actorId: 1,
      signature,
      at: at.toISOString(),
      snapshot: {
        batchId: batch.id,
        deltaGrams: 125,
        previousBatchConsumedGrams: 0,
        batchConsumedGrams: 125,
        receivedGrams: 300,
        consumedGrams: 125,
        remainingGrams: 175,
      },
    });
    const before = structuredClone(f.state);
    expect(
      applyCommand(f.state, result.command, admin, at, options).idempotent,
    ).toBe(true);
    expect(f.state).toEqual(before);
    expect(
      operationsCommandSchema.safeParse({
        key: "free-consume",
        action: "yarn.consume",
        data: {},
      }).success,
    ).toBe(false);
    expect(() =>
      applyCommand(
        f.state,
        { key: "free", action: "yarn.consume", data: {} },
        admin,
      ),
    ).toThrow("غير معروف");
  });
  it("preserves historical needlesUsed on omitted-field corrections and send never consumes again", () => {
    const f = fixture();
    const [batch] = f.start().records!;
    f.run("batch.finish", f.reviewed(batch, { needlesUsed: 7 }), batch.id);
    f.run("batch.finish", f.reviewed(batch, { wasteGrams: 15 }), batch.id);
    expect(f.current(batch.id).data.needlesUsed).toBe(7);
    f.run("batch.finish", f.reviewed(batch, { wasteGrams: 1, components: [
      { name: "قطن ممشط", grams: 8 }, { name: "نايلون", grams: 1.5 },
    ] }), batch.id);
    expect(f.current(batch.id).data).toMatchObject({ needlesUsed: 7, needles: 2 });
    expect(
      f.state.events
        .filter((e) => e.action === "yarn.consume")
        .map((e) => e.snapshot.deltaGrams),
    ).toEqual([125, 10, -20]);
    expect(getYarnCustodyBalance(f.state, f.yarn.id).consumedGrams).toBe(115);
    const yarn = structuredClone(f.current(f.yarn.id));
    f.run("batch.send", { receiverId: 2, signature }, batch.id);
    expect(f.current(f.yarn.id)).toEqual(yarn);
  });
  it("rejects aggregate overspend, including sent disabled history, with whole state unchanged", () => {
    const f = fixture();
    const batches = f.start().records!;
    for (const batch of batches.slice(0, 2))
      f.run("batch.finishAndSend", f.reviewed(batch), batch.id);
    f.run("record.disable", { reason: "اختبار", signature }, batches[0].id);
    const before = structuredClone(f.state);
    expect(() =>
      f.run("batch.finishAndSend", f.reviewed(batches[2]), batches[2].id),
    ).toThrow("يتجاوز المتبقي");
    expect(f.state).toEqual(before);
  });
  it("fails closed for unknown linked legacy usage, including the currently edited historical batch", () => {
    const f = fixture(2, true, false);
    const [first, second] = f.start().records!;
    Object.assign(f.current(first.id), { status: "finished" });
    Object.assign(f.current(first.id).data, {
      ...finish({
        productionEntryVersion: undefined,
        components: [],
        yarnUsedGrams: null,
      }),
      endedAt: at.toISOString(),
    });
    const before = structuredClone(f.state);
    expect(() =>
      f.run(
        "batch.finish",
        f.reviewed(second, { productionEntryVersion: undefined }),
        second.id,
      ),
    ).toThrow("غير محسوب");
    expect(() =>
      f.run(
        "batch.finish",
        f.reviewed(first, { productionEntryVersion: undefined }),
        first.id,
      ),
    ).toThrow("غير محسوب");
    expect(f.state).toEqual(before);
  });
  it("requires positive known weights for any linked finish even without v3, ignoring forged manual usage", () => {
    const f = fixture(1, true, false);
    const [batch] = f.start().records!;
    expect(() =>
      f.run(
        "batch.finish",
        finish({ productionEntryVersion: undefined, components: [] }),
        batch.id,
      ),
    ).toThrow("غير محسوب");
    f.run(
      "batch.finish",
      finish({ productionEntryVersion: undefined, yarnUsedGrams: 1 }),
      batch.id,
    );
    expect(f.current(batch.id).data.yarnUsedGrams).toBe(125);
  });
  it.each([
    { needlesUsed: -1 },
    { needlesUsed: 1.1 },
    { needlesUsed: null },
    { needlesUsed: "2" },
    { image: undefined },
    { image: "https://example.invalid/image.png" },
    { image: "data:image/svg+xml;base64,PHN2Zy8+" },
    { image: "data:image/png;base64,JVBERi0xLjQ=" },
    { components: [{ name: "قطن ممشط", grams: 10 }] },
    {
      components: [
        { name: "قطن ممشط", grams: 10 },
        { name: "نايلون", grams: 0 },
      ],
    },
  ])(
    "enforces v3 requirements even when finish flag is omitted: %j",
    (patch) => {
      const f = fixture(1);
      const [batch] = f.start().records!;
      const before = structuredClone(f.state);
      expect(() =>
        f.run(
          "batch.finishAndSend",
          f.reviewed(batch, { productionEntryVersion: undefined, ...patch }),
          batch.id,
        ),
      ).toThrow();
      expect(f.state).toEqual(before);
    },
  );
  it.each([-1, 1.1, null, "2", NaN, Infinity, 2_147_483_648])(
    "rejects explicitly invalid legacy needlesUsed at the API boundary: %j",
    (needlesUsed) => {
      for (const action of ["batch.finish", "batch.finishAndSend"])
        for (const productionEntryVersion of [3, undefined])
          expect(operationsCommandSchema.safeParse({
            key: "invalid-needles-used",
            action,
            data: { productionEntryVersion, needlesUsed },
          }).success).toBe(false);
    },
  );
  it("permits zero extra historical component and independent zero needlesUsed without synthesizing damaged needles", () => {
    const f = fixture(1);
    const [batch] = f.start().records!;
    f.run(
      "batch.finish",
      f.reviewed(batch, {
        needlesUsed: 0,
        needles: undefined,
        components: [...finish().components, { name: "مطاط قديم", grams: 0 }],
      }),
      batch.id,
    );
    expect(f.current(batch.id).data.needlesUsed).toBe(0);
    expect(f.current(batch.id).data.needles).toBeUndefined();
  });
  it("keeps direct v3 production without a fake custody deduction and legacy manual finish compatibility", () => {
    for (const v3 of [true, false]) {
      const f = fixture(1, false, v3);
      const [batch] = f.start().records!;
      if (!v3) {
        // Only genuine pre-allocation history uses the manual legacy branch.
        delete f.current(batch.id).data.plannedPairs;
        delete f.current(batch.id).data.productionAllocationVersion;
      }
      f.run(
        "batch.finish",
        finish({
          productionEntryVersion: v3 ? 3 : undefined,
          yarnUsedGrams: 777,
        }),
        batch.id,
      );
      expect(f.current(batch.id).data.yarnUsedGrams).toBe(v3 ? 125 : 777);
      expect(
        f.state.events.filter((event) => event.action === "yarn.consume"),
      ).toEqual([]);
      expect(f.current(f.yarn.id).data.productionConsumedGrams).toBeUndefined();
    }
  });
  it("retains order quota and nonempty unique registered machine guards", () => {
    const f = fixture(3);
    for (const machineIds of [
      [],
      [f.machines[0].id, f.machines[0].id],
      [f.machines[0].id, "missing"],
    ])
      expect(() =>
        f.run("batch.startGroup", { ...f.groupData, machineIds }),
      ).toThrow();
    const [batch] = f.start().records!;
    expect(() =>
      f.run("batch.finish", f.reviewed(batch, { firstPairs: 2001 }), batch.id),
    ).toThrow();
  });
  it.each([3, 28, 101])(
    "starts all %i selected registered machines atomically without a commercial cap",
    (count) => {
      const f = fixture(count, false);
      const result = f.start();
      expect(result.records).toHaveLength(count);
      expect(
        result.records!.every(
          (batch) => batch.data.productionEntryVersion === 3,
        ),
      ).toBe(true);
      expect(
        new Set(result.records!.map((batch) => batch.data.machineId)).size,
      ).toBe(count);
    },
  );
  it("validates inline byte signatures, not MIME claims", () => {
    expect(isSafeOperationsInlineRaster(image)).toBe(true);
    expect(
      isSafeOperationsInlineRaster("data:image/png;base64,JVBERi0xLjQ="),
    ).toBe(false);
  });
  it("rejects explicit null image rather than validating an inherited image then erasing it", () => {
    const f = fixture(1);
    const [batch] = f.start().records!;
    f.current(batch.id).data.image = image;
    const before = structuredClone(f.state);
    expect(() =>
      f.run("batch.finish", f.reviewed(batch, { image: null }), batch.id),
    ).toThrow();
    expect(f.state).toEqual(before);
  });
});
