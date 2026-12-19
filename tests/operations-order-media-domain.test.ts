import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpCommand,
  type OpData,
  type OpRecord,
} from "../shared/operations-model";
import {
  createOrderMediaSnapshot,
  imageReference,
  orderMediaForRecord,
} from "../shared/operations-order-media";

const admin: OpActor = {
  id: 1,
  name: "اختبار أصل الأمر",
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
  name: "عامل اختبار",
  role: "user",
  department: "rosso",
  isActive: 1,
};
const reviewer: OpActor = { id: 4, name: "مراجع تسويق", role: "manager", department: "sales", isActive: 1 };
const options = { staff: [admin, director, rosso, reviewer], productionReceiverId: 2 };
const at = new Date("2026-12-20T07:00:00.000Z");
const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const original = {
  key: "private/operations/1/original.png",
  name: "الأصل.png",
  mime: "image/png",
  size: 8,
};
const secondOriginal = {
  key: "private/operations/1/second.webp",
  name: "ثاني.webp",
  mime: "image/webp",
  size: 12,
};
const execution = {
  key: "private/operations/2/execution.jpg",
  mime: "image/jpeg",
};
const document = {
  key: "private/operations/1/design.pdf",
  name: "design.pdf",
  mime: "application/pdf",
};
const forged = {
  version: 1,
  orderId: "unrelated",
  reference: "FORGED",
  orderVersion: 99,
  sendCount: 99,
  image: execution,
  document: null,
};
const orderData = (type = "رياضي"): OpData => ({
  name: "جورب أصل الأمر",
  size: "M",
  color: "أبيض",
  colorNumber: "001",
  type,
  source: "warehouse",
  pairs: 24,
  yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
  customer: { name: "عميل اختبار", phone: "0500000000" },
  dueAt: "2026-12-23T12:00:00.000Z",
  signature,
  attachments: [document, original, secondOriginal],
  orderMediaSnapshot: forged,
});
function fixture(type = "رياضي") {
  let state = EMPTY_OP_STATE(),
    index = 0;
  const current = (record: OpRecord) =>
    state.records.find((row) => row.id === record.id)!;
  const run = (
    action: string,
    data: OpData = {},
    record?: OpRecord,
    actor = admin,
  ) => {
    const command: OpCommand = {
      key: `order-media-${++index}`,
      action,
      data,
      ...(record ? { id: record.id, version: current(record).version } : {}),
    };
    const result = applyCommand(state, command, actor, at, options);
    state = result.state;
    return { ...result, command };
  };
  let order = run("order.submit", orderData(type)).record!;
  order = run("order.approve", { signature }, order, reviewer).record!;
  run("order.receive", { signature }, order, director);
  const machine = run("machine.save", { name: "RS1" }).record!;
  const shift = run("shift.save", { name: "صباحية" }).record!;
  const start = () =>
    run(
      "batch.start",
      {
        orderId: order.id,
        machineId: machine.id,
        shiftId: shift.id,
        signature,
        orderMediaSnapshot: forged,
        productionEntryVersion: 3,
      },
      undefined,
      director,
    ).record!;
  return {
    order,
    machine,
    shift,
    current,
    run,
    start,
    get state() {
      return state;
    },
    set state(next) {
      state = next;
    },
  };
}
const finish = {
  firstPairs: 24,
  secondPairs: 0,
  needlesUsed: 1,
  wasteGrams: 0,
  components: [{ name: "قطن ممشط", grams: 8, unitPricePerKg: 1 }],
  manufacturingCostPerPair: 0,
  receiverId: 3,
  signature,
  image: execution,
  orderMediaSnapshot: forged,
};

describe("order original media: pure domain", () => {
  it("selects the first own raster and actual PDF independently; never consults the product or execution image", () => {
    const f = fixture();
    expect(f.order.data.orderMediaSnapshot).toEqual({
      version: 1,
      orderId: f.order.id,
      reference: f.order.reference,
      orderVersion: f.order.version,
      sendCount: 1,
      image: original,
      document,
    });
    const input = {
      ...f.order,
      data: {
        ...f.order.data,
        attachments: [document],
        image: execution,
        productSnapshot: { image: original },
        orderMediaSnapshot: forged,
      },
    };
    expect(createOrderMediaSnapshot(input)).toMatchObject({
      image: null,
      document,
    });
  });
  it.each([
    "https://example.invalid/image.png",
    "/api/op-files/image.png",
    "private/operations/1/../a.png",
    "private/operations/1/a.svg",
    "private/operations/1/a.pdf",
    "data:image/svg+xml,<svg/>",
    { ...original, mime: "application/pdf" },
    { key: "private/operations/1/a.pdf", mime: "image/png" },
  ])(
    "does not treat unsafe or non-raster references as an image: %j",
    (input) => {
      expect(imageReference(input)).toBeUndefined();
    },
  );
  it("accepts a private raster key and resolves optional safe metadata from attachments", () => {
    expect(imageReference(original.key, [original])).toEqual(original);
    expect(imageReference(original.key)).toEqual({ key: original.key });
  });
  it("refreshes the server-owned snapshot after an actual edit/resend, ignoring client snapshots", () => {
    const f = fixture();
    const submitted = f.run(
      "order.submit",
      {
        ...orderData(),
        attachments: [secondOriginal],
        orderMediaSnapshot: forged,
      },
      f.order,
    ).record!;
    const updated = f.run("order.approve", { signature }, submitted, reviewer).record!;
    expect(updated.data.orderMediaSnapshot).toMatchObject({
      orderId: f.order.id,
      orderVersion: updated.version,
      sendCount: 2,
      image: secondOriginal,
      document: null,
    });
    const pending = f.run(
      "order.send",
      { signature, orderMediaSnapshot: forged },
      updated,
    ).record!;
    const resent = f.run("order.approve", { signature }, pending, reviewer).record!;
    expect(resent.data.orderMediaSnapshot).toMatchObject({
      orderVersion: resent.version,
      sendCount: 3,
      image: secondOriginal,
    });
  });
  it("copies only selected original references on group start and retains independent execution media on atomic finish/send", () => {
    const f = fixture();
    const group = f.run(
      "batch.startGroup",
      {
        machineIds: [f.machine.id],
        shiftId: f.shift.id,
        products: [{ orderId: f.order.id, orderMediaSnapshot: forged }],
        productionEntryVersion: 3,
        signature,
      },
      undefined,
      director,
    );
    const batch = group.records![0];
    expect(batch.data.image).toBeUndefined();
    expect(batch.data.orderMediaSnapshot).toEqual(
      f.order.data.orderMediaSnapshot,
    );
    expect(batch.data.attachments ?? []).toEqual([]);
    const done = f.run("batch.finishAndSend", finish, batch, director);
    for (const record of done.records!) {
      expect(record.data.orderMediaSnapshot).toEqual(
        f.order.data.orderMediaSnapshot,
      );
      expect(record.data.image).toEqual(execution);
      expect(record.data.customer).toBeUndefined();
    }
    const retry = applyCommand(f.state, done.command, director, at, options);
    expect(retry.idempotent).toBe(true);
    expect(retry.state).toEqual(f.state);
  });
  it.each(["رياضي", "مانع انزلاق"])(
    "preserves both images through all %s stages, split deliveries and actual storage",
    (type) => {
      const f = fixture(type);
      const done = f.run("batch.finishAndSend", finish, f.start(), director);
      let stage = done.records!.find((row) => row.kind === "stage")!;
      f.run(
        "stage.receive",
        { signature, orderMediaSnapshot: forged },
        stage,
        rosso,
      );
      const before = new Set(f.state.records.map((row) => row.id));
      f.run(
        "stage.deliver",
        {
          firstPairs: 12,
          secondPairs: 0,
          receiverId: 1,
          signature,
          orderMediaSnapshot: forged,
        },
        stage,
        rosso,
      );
      expect(f.current(stage).status).toBe("partial");
      const next = f.state.records.find(
        (row) => row.kind === "stage" && !before.has(row.id),
      )!;
      f.run(
        "stage.deliver",
        { firstPairs: 12, secondPairs: 0, receiverId: 1, signature },
        stage,
        rosso,
      );
      for (const row of f.state.records.filter((row) => row.kind === "stage")) {
        expect(row.data.orderMediaSnapshot).toEqual(
          f.order.data.orderMediaSnapshot,
        );
        expect(row.data.image).toEqual(execution);
      }
      stage = next;
      const visited = ["rosso", "qalb"];
      // Follow one 12-pair branch to storage, keeping the other branch pending.
      while (stage.data.stage !== "storage") {
        f.run("stage.receive", { signature }, stage);
        const before = new Set(f.state.records.map((row) => row.id));
        f.run(
          "stage.deliver",
          {
            firstPairs: 12,
            secondPairs: 0,
            receiverId: 1,
            signature,
            orderMediaSnapshot: forged,
          },
          stage,
        );
        stage = f.state.records.find(
          (row) => row.kind === "stage" && !before.has(row.id),
        )!;
        expect(stage.data.orderMediaSnapshot).toEqual(
          f.order.data.orderMediaSnapshot,
        );
        expect(stage.data.image).toEqual(execution);
        visited.push(stage.data.stage);
      }
      expect(visited).toEqual(
        type === "مانع انزلاق"
          ? [
              "rosso",
              "qalb",
              "antislip",
              "kawiya",
              "inspection",
              "packing",
              "storage",
            ]
          : ["rosso", "qalb", "kawiya", "inspection", "packing", "storage"],
      );
      f.run("stage.receive", { signature }, stage);
      const label = f.run(
        "label.create",
        { packPairs: 12, count: 1, grade: "first", price: 10 },
        stage,
      ).record!;
      const transfer = f.run(
        "stock.transfer",
        { signature, labelsAttached: true, labelIds: [label.id] },
        stage,
      );
      expect(f.current(stage).data.orderMediaSnapshot).toEqual(
        f.order.data.orderMediaSnapshot,
      );
      expect(f.current(stage).data.image).toEqual(execution);
      expect(f.state.movements).toHaveLength(1);
      expect(
        applyCommand(f.state, transfer.command, admin, at, options).state,
      ).toEqual(f.state);
    },
  );
  it("treats a saved null image as authoritative and never fills it from execution/master/latest order", () => {
    const f = fixture();
    const batch = f.start();
    batch.data.orderMediaSnapshot.image = null;
    batch.data.image = execution;
    expect(orderMediaForRecord(f.state.records, batch)?.image).toBeNull();
    const stage = {
      ...batch,
      id: "history-stage",
      kind: "stage" as const,
      data: { batchId: batch.id, orderId: f.order.id, image: execution },
    };
    expect(orderMediaForRecord([batch, f.order], stage)?.image).toBeNull();
  });
  it("copies an authoritative source-stage null snapshot on partial delivery instead of the batch/latest order image", () => {
    const f = fixture();
    const done = f.run("batch.finishAndSend", finish, f.start(), director);
    const stage = done.records!.find((row) => row.kind === "stage")!;
    const source = f.state.records.find((row) => row.id === stage.id)!;
    source.data.orderMediaSnapshot.image = null;
    const originalState = structuredClone(f.state);
    f.run("stage.receive", { signature }, stage, rosso);
    f.run(
      "stage.deliver",
      {
        firstPairs: 12,
        secondPairs: 0,
        receiverId: 1,
        signature,
        orderMediaSnapshot: forged,
      },
      stage,
      rosso,
    );
    const next = f.state.records.find(
      (row) => row.kind === "stage" && row.data.sourceId === stage.id,
    )!;
    expect(next.data.orderMediaSnapshot.image).toBeNull();
    expect(next.data.image).toEqual(execution);
    expect(f.current(done.record!).data.orderMediaSnapshot.image).toEqual(
      original,
    );
    expect(
      originalState.records.find((row) => row.id === stage.id)!.data
        .orderMediaSnapshot.image,
    ).toBeNull();
  });
  it("resolves history only from provided linked order/batch, without migrating records or creating effects", () => {
    const f = fixture();
    const batch = f.start();
    delete batch.data.orderMediaSnapshot;
    batch.data.image = execution;
    const before = structuredClone([batch, f.order]);
    expect(orderMediaForRecord([batch, f.order], batch)?.image).toEqual(
      original,
    );
    expect([batch, f.order]).toEqual(before);
    expect(orderMediaForRecord([], batch)).toBeUndefined();
    const other = { ...f.order, id: "unrelated-order" };
    expect(orderMediaForRecord([other], batch)).toBeUndefined();
    const noOrder = {
      ...batch,
      data: { ...batch.data, orderMediaSnapshot: undefined },
    };
    expect(orderMediaForRecord([f.order], noOrder)).toBeUndefined();
    const safe = visibleState(f.state, rosso);
    expect(safe.records.some((row) => row.id === f.order.id)).toBe(false);
    expect(f.state.movements).toEqual([]);
  });
  it("does not half-finish or replace an original on invalid handoff", () => {
    const f = fixture();
    const batch = f.start();
    const before = structuredClone(f.state);
    expect(() =>
      f.run(
        "batch.finishAndSend",
        { ...finish, receiverId: 99 },
        batch,
        director,
      ),
    ).toThrow();
    expect(f.state).toEqual(before);
  });
});
