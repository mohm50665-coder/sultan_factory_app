import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import { sharedExecutionImageForRecord } from "../shared/operations-order-media";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";

const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const managerSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 18 L18 2"/></svg>')}`;
const at = new Date("2026-12-20T07:00:00Z");
const admin: OpActor = {
  id: 1,
  name: "أدمن اختبار",
  role: "admin",
  isActive: 1,
};
const director: OpActor = {
  id: 2,
  name: "مدير اختبار",
  role: "manager",
  department: "production",
  isActive: 1,
};
const rosso: OpActor = {
  id: 3,
  name: "روسو اختبار",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const reviewer: OpActor = {
  id: 4,
  name: "مدير تسويق مستقل",
  role: "manager",
  department: "marketing",
  isActive: 1,
};
const options = { staff: [admin, director, rosso, reviewer], productionReceiverId: 2 };
const original = {
  key: "private/operations/1/original.png",
  mime: "image/png",
};
const execution = {
  key: "private/operations/2/execution.jpg",
  mime: "image/jpeg",
  name: "actual.jpg",
  size: 80,
};
const nextImage = { key: "private/operations/2/next.webp", mime: "image/webp" };
const finish: OpData = {
  productionEntryVersion: 3,
  firstPairs: 11,
  secondPairs: 1,
  needles: 0,
  wasteGrams: 5,
  components: [{ name: "قطن ممشط", grams: 8 }],
  manufacturingCostPerPair: 0,
  signature,
  receiverId: 3,
};
function fixture() {
  let state = EMPTY_OP_STATE(),
    seq = 0;
  const current = (record: OpRecord) =>
    state.records.find((row) => row.id === record.id)!;
  const run = (
    action: string,
    data: OpData,
    record?: OpRecord,
    actor = admin,
  ) => {
    const command = {
      key: `shared-actual-${++seq}`,
      action,
      data,
      ...(record ? { id: record.id, version: current(record).version } : {}),
    };
    const result = applyCommand(state, command, actor, at, options);
    state = result.state;
    return { ...result, command };
  };
  const createOrder = () => {
    const order = run("order.submit", {
      name: "جورب صورة مشتركة",
      size: "M",
      color: "أبيض",
      type: "رياضي",
      source: "warehouse",
      pairs: 24,
      yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
      customer: { name: "عميل", phone: "0500000000" },
      dueAt: "2026-12-23T12:00:00Z",
      signature,
      attachments: [original],
    }).record!;
    run("order.approve", { signature: managerSignature }, order, reviewer);
    run("order.receive", { signature }, order, director);
    return order;
  };
  const order = createOrder();
  const machines = ["RS1", "RS2"].map(
    (name) => run("machine.save", { name }).record!,
  );
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const start = (selected = order) =>
    run(
      "batch.startGroup",
      {
        machineIds: machines.map((row) => row.id),
        machineAllocations: machines.map((row) => ({
          machineId: row.id,
          plannedPairs: 12,
        })),
        shiftId: shift.id,
        products: [{ orderId: selected.id }],
        productionEntryVersion: 3,
        signature,
      },
      undefined,
      director,
    ).records!;
  const data = (batch: OpRecord, patch: OpData = {}) => ({
    ...finish,
    reviewedTechnicalProductVersion: state.records.find(
      (row) => row.id === batch.data.productId,
    )!.version,
    ...patch,
  });
  const done = (
    batch: OpRecord,
    patch: OpData = {},
    action = "batch.finishAndSend",
  ) => run(action, data(batch, patch), batch, director);
  return {
    run,
    current,
    order,
    createOrder,
    start,
    data,
    done,
    get state() {
      return state;
    },
  };
}
function completedSource(patch: OpData = {}): OpRecord {
  return {
    id: "source",
    kind: "batch",
    reference: "B-SOURCE",
    version: 2,
    status: "sent",
    ownerId: 2,
    assigneeId: 3,
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
    data: {
      orderId: "order-a",
      productionEntryVersion: 3,
      firstPairs: 11,
      secondPairs: 1,
      endedAt: at.toISOString(),
      signature,
      image: execution.key,
      attachments: [execution],
      ...patch,
    },
  };
}
const target = (): OpRecord => ({
  ...completedSource(),
  id: "target",
  status: "running",
  data: { orderId: "order-a" },
});

describe("shared actual execution image: pure selection", () => {
  it("selects persisted signed v3 actuals with metadata deterministically without mutating history", () => {
    const source = completedSource(),
      receiving = target();
    const later = { ...completedSource(), id: "z-later", reference: "LATER" };
    const records = [later, receiving, source];
    const before = structuredClone(records);
    expect(sharedExecutionImageForRecord(records, receiving)).toEqual({
      file: execution,
      sourceBatchId: source.id,
      sourceBatchReference: source.reference,
    });
    expect(
      sharedExecutionImageForRecord([...records].reverse(), receiving)
        ?.sourceBatchId,
    ).toBe(source.id);
    expect(records).toEqual(before);
    receiving.data.image = nextImage;
    expect(sharedExecutionImageForRecord(records, receiving)).toBeUndefined();
  });
  it.each([
    { orderId: "other-order" },
    { orderId: "" },
    { productionEntryVersion: 2 },
    { firstPairs: 0, secondPairs: 0 },
    { firstPairs: -1 },
    { endedAt: undefined },
    { signature: undefined },
    { signature: "not-a-signature" },
    { adminLifecycle: { state: "disabled" } },
    { adminLifecycle: { state: "deleted" } },
    { image: "https://example.invalid/actual.png" },
    { image: "private/operations/2/design.pdf" },
    { image: { ...execution, mime: "application/pdf" } },
    { orderMediaSnapshot: { orderId: "other-order" } },
    { productionOrderId: "other-order" },
  ])("rejects an ineligible source %j", (patch) => {
    expect(
      sharedExecutionImageForRecord([completedSource(patch)], target()),
    ).toBeUndefined();
  });
  it("rejects running/blocked ancestor sources, original and product references", () => {
    const source = completedSource();
    expect(
      sharedExecutionImageForRecord(
        [{ ...source, status: "running" }],
        target(),
      ),
    ).toBeUndefined();
    source.data.orderMediaSnapshot = { orderId: "order-a", image: execution };
    expect(sharedExecutionImageForRecord([source], target())).toBeUndefined();
    delete source.data.orderMediaSnapshot;
    source.data.productSnapshot = { image: execution };
    expect(sharedExecutionImageForRecord([source], target())).toBeUndefined();
    delete source.data.productSnapshot;
    const order = {
      ...source,
      id: "order-a",
      kind: "production_order" as const,
      data: { adminLifecycle: { state: "disabled" } },
    };
    expect(
      sharedExecutionImageForRecord([source, order], target()),
    ).toBeUndefined();
  });
  it("resolves a stage's own finished batch or same order without trusting conflicting stage links", () => {
    const source = completedSource();
    const stage = {
      ...target(),
      kind: "stage" as const,
      data: { batchId: source.id, orderId: "order-a" },
    };
    expect(sharedExecutionImageForRecord([source], stage)?.sourceBatchId).toBe(
      source.id,
    );
    stage.data.orderId = "other-order";
    expect(sharedExecutionImageForRecord([source], stage)).toBeUndefined();
    expect(
      sharedExecutionImageForRecord([source], {
        ...target(),
        data: { orderId: " " },
      }),
    ).toBeUndefined();
  });
});

describe("shared actual execution image: real production commands", () => {
  it("still requires first actual image and never takes the original/master as actual", () => {
    const f = fixture(),
      [first] = f.start();
    const before = structuredClone(f.state);
    for (const patch of [
      {},
      { image: original },
      { image: f.current(f.order).data.orderMediaSnapshot.image },
    ])
      expect(() => f.done(first, patch)).toThrow(/صورة/);
    expect(f.state).toEqual(before);
  });
  it.each(["batch.finish", "batch.finishAndSend"])(
    "accepts a missing second image through %s and persists stable image, provenance and unchanged history",
    (action) => {
      const f = fixture(),
        [first, second] = f.start();
      const firstDone = f.done(first, { image: execution }, "batch.finish");
      const before = structuredClone(f.state);
      const result = f.done(
        second,
        {
          executionImageSource: {
            sourceBatchId: "forged",
            sourceBatchReference: "FORGED",
          },
        },
        action,
      );
      expect(result.record!.data).toMatchObject({
        image: execution.key,
        executionImageSource: {
          sourceBatchId: first.id,
          sourceBatchReference: first.reference,
        },
        yarnUsedGrams: 101,
      });
      expect(f.current(first)).toEqual(firstDone.record);
      expect(f.current(f.order)).toEqual(
        before.records.find((row) => row.id === f.order.id),
      );
      expect(f.state.events.slice(0, before.events.length)).toEqual(
        before.events,
      );
      expect(f.current(second).data.orderMediaSnapshot).toEqual(
        f.current(first).data.orderMediaSnapshot,
      );
      for (const stage of f.state.records.filter(
        (row) => row.kind === "stage" && row.data.batchId === second.id,
      )) {
        expect(stage.data.image).toBe(execution.key);
        const worker = visibleState(f.state, rosso);
        expect(
          worker.records.some((row) =>
            JSON.stringify(row.data).includes(JSON.stringify(execution.key)),
          ),
        ).toBe(true);
      }
      const retry = applyCommand(
        f.state,
        result.command,
        director,
        at,
        options,
      );
      expect(retry.idempotent).toBe(true);
      expect(retry.state).toEqual(f.state);
    },
  );
  it("accepts UI explicit shared key with empty local attachments and ignores forged source metadata", () => {
    const f = fixture(),
      [first, second] = f.start();
    f.done(first, { image: execution });
    const result = f.done(second, {
      image: execution.key,
      attachments: [],
      executionImageSource: { sourceBatchId: "fake" },
    });
    expect(result.record!.data.image).toBe(execution.key);
    expect(result.record!.data.executionImageSource.sourceBatchId).toBe(
      first.id,
    );
    expect(result.record!.data.attachments).toEqual([]);
  });
  it("pins inherited media on finished recipients and existing stages even after the source changes", () => {
    const f = fixture(),
      [first, second] = f.start();
    f.done(first, { image: execution }, "batch.finish");
    f.done(second);
    const recipient = structuredClone(f.current(second));
    const history = structuredClone(f.state.events);
    const stages = structuredClone(
      f.state.records.filter((row) => row.kind === "stage"),
    );
    f.done(first, { image: nextImage }, "batch.finish");
    expect(f.current(second)).toEqual(recipient);
    expect(f.state.records.filter((row) => row.kind === "stage")).toEqual(
      stages,
    );
    for (const historical of history)
      expect(
        f.state.events.find((event) => event.id === historical.id),
      ).toEqual(historical);
    expect(
      sharedExecutionImageForRecord(f.state.records, f.current(second)),
    ).toBeUndefined();
  });
  it.each([
    null,
    "",
    "https://example.invalid/p.png",
    "private/operations/2/a.pdf",
    { ...execution, mime: "application/pdf" },
  ])(
    "never replaces explicitly invalid image %j with a valid sibling",
    (image) => {
      const f = fixture(),
        [first, second] = f.start();
      f.done(first, { image: execution });
      const before = structuredClone(f.state);
      expect(() => f.done(second, { image })).toThrow(/صورة/);
      expect(f.state).toEqual(before);
    },
  );
  it("does not borrow from another order even with an explicit known shared key", () => {
    const f = fixture(),
      [first] = f.start();
    f.done(first, { image: execution });
    const other = f.createOrder(),
      [second] = f.start(other);
    const before = structuredClone(f.state);
    expect(() => f.done(second)).toThrow(/صورة/);
    expect(() => f.done(second, { image: execution.key })).toThrow(
      /نفس أمر الإنتاج/,
    );
    expect(f.state).toEqual(before);
  });
  it("does not use absent/disabled source or an unprivileged source", () => {
    const f = fixture(),
      [first, second] = f.start();
    f.done(first, { image: execution });
    f.current(first).data.adminLifecycle = { state: "disabled" };
    expect(() => f.done(second)).toThrow(/صورة/);
    expect(() => f.done(second, { image: execution.key })).toThrow(
      /نفس أمر الإنتاج/,
    );
    const employee = { ...director, id: 99, role: "user" };
    f.current(second).ownerId = employee.id;
    delete f.current(first).data.adminLifecycle;
    expect(() =>
      f.run("batch.finish", f.data(second), second, employee),
    ).toThrow(/صورة/);
  });
  it.each([
    [{ firstPairs: 10 }, /حصة/],
    [{ components: [] }, /أوزان/],
    [{ components: [{ name: "نايلون", grams: 8 }] }, /قطن/],
    [{ signature: "invalid" }, /التوقيع/],
    [{ receiverId: 99 }, /روسو/],
    [{ reviewedTechnicalProductVersion: 9999 }, /المواصفات الفنية/],
    [{ needles: -1 }, /الإبر/],
    [{ wasteGrams: -1 }, /الهدر/],
  ])("retains independent finish guards %j", (patch, error) => {
    const f = fixture(),
      [first, second] = f.start();
    f.done(first, { image: execution });
    const before = structuredClone(f.state);
    expect(() => f.done(second, patch)).toThrow(error);
    expect(f.state).toEqual(before);
  });
  it("keeps order aggregate, custody and lifecycle guards independent of available image", () => {
    const f = fixture(),
      [first, second] = f.start();
    f.done(first, { image: execution });
    f.current(f.order).data.pairs = 23;
    expect(() => f.done(second)).toThrow("الإنتاج يتجاوز كمية مصدر الإنتاج");
    f.current(f.order).data.pairs = 24;
    f.current(second).data.adminLifecycle = { state: "disabled" };
    expect(() => f.done(second)).toThrow(/معطل|تعطيل/);
    delete f.current(second).data.adminLifecycle;
    const custody: OpRecord = {
      ...f.current(first),
      id: "custody",
      kind: "yarn_request",
      status: "received",
      data: { productionOrderId: f.order.id, receivedGrams: 1 },
    };
    f.state.records.push(custody);
    f.current(second).data.yarnRequestId = custody.id;
    expect(() => f.done(second)).toThrow(/المتبقي المستلم/);
  });
});
