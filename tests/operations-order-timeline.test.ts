import { describe, expect, it } from "vitest";
import { visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpEvent,
  type OpMovement,
  type OpRecord,
  type RecordKind,
} from "../shared/operations-model";
import {
  buildProductionOrderTimeline,
  currentProductionOrderReceipt,
  orderTimelineProductValues,
} from "../shared/operations-order-timeline";
import {
  buildOperationsReport,
  renderOperationsReportHtml,
} from "../shared/operations-reports";

const createdAt = "2026-11-01T07:00:00.000Z";
const orderIdentity = {
  orderId: "o",
  orderNumber: "PO-001",
  orderDate: createdAt,
  orderKind: "sample",
};
function record(
  kind: RecordKind,
  id: string,
  data: OpData = {},
  overrides: Partial<OpRecord> = {},
): OpRecord {
  return {
    kind,
    id,
    reference: id === "o" ? "PO-001" : `REF-${id}`,
    status: "sent",
    ownerId: 1,
    assigneeId: 2,
    version: 1,
    createdAt,
    updatedAt: createdAt,
    data,
    ...overrides,
  };
}
function event(
  r: OpRecord,
  id: string,
  action: string,
  at: string,
  snapshot: OpData = r.data,
  version = 1,
): OpEvent {
  return {
    id,
    key: id,
    recordId: r.id,
    recordKind: r.kind,
    action,
    at,
    actorId: 2,
    actorName: `منفذ ${id}`,
    version,
    snapshot,
    signature: "signed",
  };
}
function movement(
  stage: OpRecord,
  id: string,
  key: string,
  at: string,
  pairs: number,
  grade: OpMovement["grade"] = "first",
): OpMovement {
  return {
    id,
    key,
    at,
    recordId: stage.id,
    batchId: stage.data.batchId,
    actorId: 2,
    name: "جوارب",
    size: "M",
    color: "أبيض",
    grade,
    pairs,
    type: "in",
    barcode: stage.data.batchId,
    ...orderIdentity,
  };
}
function basic() {
  const state = EMPTY_OP_STATE();
  const order = record("production_order", "o", {
    orderKind: "sample",
    pairs: 36,
    name: "جوارب",
    sendCount: 2,
  });
  state.records.push(order);
  return { state, order };
}

describe("immutable production order timeline", () => {
  it("reads saved costing without recomputing missing values or restoring an unavailable profile", () => {
    const values = orderTimelineProductValues({
      productSnapshot: {
        name: "منتج محفوظ",
        technicalProfile: { pairWeightGrams: 90 },
      },
      technicalProfile: undefined,
      pairWeightGrams: 4,
      components: [{ name: "قطن", grams: 4, unitPricePerKg: 12 }],
      costing: {
        manufacturingCostPerPair: null,
        yarnCostPerPair: 0.048,
        totalCostPerPair: null,
        currency: "SAR",
      },
    });
    expect(values).toMatchObject({
      "وزن الزوج (جم)": 4,
      "تكلفة التصنيع للزوج (ر.س)": null,
      "تكلفة الخيوط للزوج (ر.س)": 0.048,
      "التكلفة الإجمالية للزوج (ر.س)": null,
      العملة: "SAR",
    });
  });

  it("keeps machine/shift report filters on actual linked batch events", () => {
    const { state } = basic();
    state.records.push(record("machine", "m1"), record("machine", "m2"));
    for (const [index, machineId] of ["m1", "m2"].entries()) {
      const batch = record("batch", `batch-${index}`, {
        ...orderIdentity,
        machineId,
        shiftId: "shift",
        firstPairs: 12,
        secondPairs: 0,
      });
      const stage = record("stage", `stage-${index}`, {
        ...orderIdentity,
        batchId: batch.id,
        stage: "rosso",
      });
      state.records.push(batch, stage);
      state.events.push(
        event(batch, `finish-${index}`, "batch.finish", "2026-12-12T08:00:00Z"),
      );
      state.events.push(
        event(
          stage,
          `receive-${index}`,
          "stage.receive",
          "2026-12-12T09:00:00Z",
        ),
      );
    }
    const report = buildOperationsReport(state, "2026-12-12", "2026-12-12", {
      machineId: "m1",
      shiftId: "shift",
    });
    expect(
      report.sections
        .find((section) => section.id === "orderTimeline")!
        .rows.map((row) => row.id),
    ).toEqual(["finish-0", "receive-0"]);
  });

  it("keeps all sends and earlier receipts with the exact event actor/time and original identity", () => {
    const { state, order } = basic();
    const steps = [
      ["submit", "order.submit", "2026-12-10T07:12:14.001Z", { sendCount: 1 }],
      [
        "receive-1",
        "order.receive",
        "2026-12-10T08:02:00.777Z",
        { sendCount: 1, receivedVersion: 1, receivedSendCount: 1 },
      ],
      ["resend", "order.send", "2026-12-11T09:04:20.123Z", { sendCount: 2 }],
      [
        "receive-2",
        "order.receive",
        "2026-12-11T10:05:00.009Z",
        { sendCount: 2, receivedVersion: 3, receivedSendCount: 2 },
      ],
    ] as const;
    steps.forEach(([id, action, at, data], i) =>
      state.events.push(
        event(order, id, action, at, { ...order.data, ...data }, i + 1),
      ),
    );
    order.data.receivedAt = steps[3][2];
    order.data.receivedBy = 2;
    order.data.receivedSendCount = 2;
    order.data.receivedVersion = 3;
    const before = structuredClone(state);
    const timeline = buildProductionOrderTimeline(state, { orderId: order.id });
    expect(
      timeline.map((entry) => [entry.action, entry.at, entry.actorName]),
    ).toEqual(steps.map(([id, action, at]) => [action, at, `منفذ ${id}`]));
    expect(timeline.map((entry) => entry.sendCount)).toEqual([1, 1, 2, 2]);
    expect(
      timeline.every((entry) => entry.order?.orderDate === createdAt),
    ).toBe(true);
    expect(currentProductionOrderReceipt(state, order)?.eventId).toBe(
      "receive-2",
    );
    expect(state).toEqual(before);
  });

  it("invalidates current receipt on resend/edit without erasing historical receive events", () => {
    const { state, order } = basic();
    const receivedAt = "2026-12-10T07:00:00Z";
    order.data = {
      ...order.data,
      sendCount: 1,
      receivedAt,
      receivedBy: 2,
      receivedSendCount: 1,
    };
    state.events.push(
      event(order, "received", "order.receive", receivedAt, { ...order.data }),
    );
    expect(currentProductionOrderReceipt(state, order)?.eventId).toBe(
      "received",
    );
    state.events.push(
      event(
        order,
        "edit",
        "order.save",
        "2026-12-10T08:00:00Z",
        { ...order.data },
        2,
      ),
    );
    expect(currentProductionOrderReceipt(state, order)).toBeNull();
    expect(
      buildProductionOrderTimeline(state).map((entry) => entry.action),
    ).toEqual(["order.receive"]);
    state.events.pop();
    order.data.sendCount = 2;
    expect(currentProductionOrderReceipt(state, order)).toBeNull();
  });

  it("does not confuse stock-progress version updates with a new dispatch", () => {
    const { state, order } = basic();
    order.version = 9;
    order.data = {
      ...order.data,
      receivedAt: "2026-12-10T08:00:00Z",
      receivedBy: 2,
      receivedSendCount: 2,
      receivedVersion: 3,
    };
    state.events.push(
      event(
        order,
        "receive",
        "order.receive",
        order.data.receivedAt,
        { ...order.data },
        4,
      ),
    );
    state.events.push(
      event(
        order,
        "progress",
        "stock.transfer",
        "2026-12-11T08:00:00Z",
        { ...order.data, storedPairs: 12 },
        9,
      ),
    );
    expect(currentProductionOrderReceipt(state, order)?.eventId).toBe(
      "receive",
    );
    expect(buildProductionOrderTimeline(state)).toHaveLength(1);
  });

  it("tracks two batches independently and does not count the pending next stage as delivery", () => {
    const { state, order } = basic();
    for (const [i, quantity] of [24, 12].entries()) {
      const batch = record("batch", `b${i}`, {
        ...orderIdentity,
        firstPairs: quantity,
        secondPairs: 0,
      });
      const stage = record("stage", `s${i}`, {
        ...batch.data,
        batchId: batch.id,
        stage: "rosso",
      });
      const next = record("stage", `next${i}`, {
        ...stage.data,
        stage: "qalb",
      });
      state.records.push(batch, stage, next);
      const at = `2026-12-12T0${i + 7}:00:00.123Z`;
      state.events.push(
        event(batch, `start${i}`, "batch.start", at, {
          ...batch.data,
          startedAt: "2000-01-01",
        }),
      );
      state.events.push(
        event(
          batch,
          `finish${i}`,
          "batch.finish",
          at,
          { ...batch.data, endedAt: "2000-01-02" },
          2,
        ),
      );
      state.events.push(
        event(batch, `send${i}`, "batch.send", at, batch.data, 3),
      );
      state.events.push(event(stage, `receipt${i}`, "stage.receive", at));
      state.events.push(
        event(
          stage,
          `delivery${i}`,
          "stage.deliver",
          at,
          {
            ...stage.data,
            deliveredFirstPairs: quantity,
            deliveredSecondPairs: 0,
            _status: "delivered",
          },
          2,
        ),
      );
      state.events.push(
        event(next, `next-event${i}`, "stage.deliver", at, {
          ...next.data,
          deliveredFirstPairs: 0,
          deliveredSecondPairs: 0,
          _status: "pending",
        }),
      );
    }
    const entries = buildProductionOrderTimeline(state, { orderId: order.id });
    expect(entries).toHaveLength(10);
    expect(new Set(entries.map((entry) => entry.batchId))).toEqual(
      new Set(["b0", "b1"]),
    );
    expect(
      entries
        .filter((entry) => entry.action === "batch.finish")
        .map((entry) => entry.firstPairs),
    ).toEqual([24, 12]);
    expect(
      entries
        .filter((entry) => entry.action === "stage.deliver")
        .map((entry) => [entry.stageLabel, entry.firstPairs]),
    ).toEqual([
      ["الروسو", 24],
      ["الروسو", 12],
    ]);
    expect(entries.every((entry) => entry.at.startsWith("2026-12-12"))).toBe(
      true,
    );
  });

  it("reports partial stage deliveries as deltas even when the earlier delivery is outside report period", () => {
    const { state } = basic();
    const stage = record("stage", "s", {
      ...orderIdentity,
      stage: "qalb",
      batchId: "b",
      firstPairs: 24,
      secondPairs: 12,
    });
    state.records.push(stage);
    state.events.push(
      event(
        stage,
        "d1",
        "stage.deliver",
        "2026-12-10T08:00:00Z",
        { ...stage.data, deliveredFirstPairs: 12, deliveredSecondPairs: 3 },
        2,
      ),
    );
    state.events.push(
      event(
        stage,
        "d2",
        "stage.deliver",
        "2026-12-11T08:00:00Z",
        { ...stage.data, deliveredFirstPairs: 24, deliveredSecondPairs: 12 },
        3,
      ),
    );
    expect(
      buildProductionOrderTimeline(state).map((entry) => [
        entry.firstPairs,
        entry.secondPairs,
      ]),
    ).toEqual([
      [12, 3],
      [12, 9],
    ]);
    const rows = buildOperationsReport(
      state,
      "2026-12-11",
      "2026-12-11",
    ).sections.find((s) => s.id === "orderTimeline")!.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].values).toMatchObject({
      "أول (زوج)": 12,
      "ثانٍ (زوج)": 9,
      المرحلة: "القلب",
    });
  });

  it("deduplicates stock completion/order/label snapshots and preserves each partial transfer", () => {
    const { state, order } = basic();
    const batch = record("batch", "b", { ...orderIdentity });
    const storage = record("stage", "storage", {
      ...orderIdentity,
      batchId: batch.id,
      stage: "storage",
    });
    const label = record("label", "label", { stageId: storage.id });
    state.records.push(batch, storage, label);
    for (const [i, transferredFirst] of [12, 24].entries()) {
      const at = `2026-12-12T0${i + 7}:00:00.111Z`;
      const key = `transfer${i}`;
      state.events.push(
        event(
          storage,
          key,
          "stock.transfer",
          at,
          {
            ...storage.data,
            transferredFirstPairs: transferredFirst,
            transferredSecondPairs: i * 3,
          },
          i + 2,
        ),
      );
      state.events.push({
        ...event(order, `complete${i}`, "stock.transfer", at, {
          ...order.data,
          storedPairs: transferredFirst + i * 3,
        }),
        key: `${key}#o`,
      });
      state.events.push({
        ...event(label, `label${i}`, "stock.transfer", at),
        key: `${key}#label`,
      });
      state.movements.push(
        movement(storage, `move${i}`, `${key}#movement-${i + 1}`, at, 12),
      );
      if (i === 1)
        state.movements.push(
          movement(storage, "second", `${key}#movement-3`, at, 3, "second"),
        );
    }
    // A duplicated representation of a movement/event must not inflate quantities.
    state.movements.push({ ...state.movements[0] });
    state.events.push({ ...state.events[0] });
    const entries = buildProductionOrderTimeline(state);
    expect(entries).toHaveLength(2);
    expect(
      entries.map((entry) => [
        entry.firstPairs,
        entry.secondPairs,
        entry.storedPairs,
      ]),
    ).toEqual([
      [12, 0, 12],
      [12, 3, 15],
    ]);
    expect(entries.map((entry) => entry.movementIds)).toEqual([
      ["move0"],
      ["move1", "second"],
    ]);
    expect(
      entries.every(
        (entry) =>
          entry.recordId === storage.id && entry.stageLabel === "التخزين",
      ),
    ).toBe(true);
  });

  it("uses actual stock transfer snapshot deltas if the movement metadata is unavailable, not current balance", () => {
    const { state } = basic();
    const storage = record("stage", "s", {
      ...orderIdentity,
      stage: "storage",
      batchId: "b",
      transferredFirstPairs: 99,
    });
    state.records.push(storage);
    state.events.push(
      event(
        storage,
        "t1",
        "stock.transfer",
        "2026-12-10T08:00:00Z",
        {
          ...storage.data,
          transferredFirstPairs: 6,
          transferredSecondPairs: 0,
        },
        2,
      ),
    );
    state.events.push(
      event(
        storage,
        "t2",
        "stock.transfer",
        "2026-12-11T08:00:00Z",
        {
          ...storage.data,
          transferredFirstPairs: 12,
          transferredSecondPairs: 3,
        },
        3,
      ),
    );
    expect(
      buildProductionOrderTimeline(state).map((entry) => entry.storedPairs),
    ).toEqual([6, 9]);
  });

  it("filters by exact event business date in Riyadh, never by order creation or snapshot times", () => {
    const { state, order } = basic();
    order.createdAt = "2026-12-12T00:00:00Z";
    state.events.push(
      event(order, "prior", "order.submit", "2026-12-11T20:59:59.999Z", {
        ...order.data,
        sentAt: "2026-12-12T08:00:00Z",
      }),
    );
    state.events.push(
      event(
        order,
        "in",
        "order.receive",
        "2026-12-11T21:00:00.000Z",
        { ...order.data, receivedAt: "1999-01-01" },
        2,
      ),
    );
    state.events.push(
      event(
        order,
        "after",
        "order.send",
        "2026-12-12T21:00:00.000Z",
        { ...order.data },
        3,
      ),
    );
    const report = buildOperationsReport(state, "2026-12-12", "2026-12-12");
    const section = report.sections.find((s) => s.id === "orderTimeline")!;
    expect(section.rows.map((row) => row.id)).toEqual(["in"]);
    expect(section.rows[0].values).toMatchObject({
      "وقت الإجراء الفعلي": "2026-12-11T21:00:00.000Z",
      "التاريخ الفعلي": "2026-12-12",
      المسؤول: "منفذ in",
    });
    for (const id of [undefined, "orders", "production", "orderTimeline"]) {
      const html = renderOperationsReportHtml(report, id);
      expect(html).toContain("تتبع أوامر الإنتاج");
      expect(html).toContain("2026-12-11T21:00:00.000Z");
      expect(html).not.toContain("منفذ prior");
      expect(html).not.toContain("منفذ after");
    }
  });

  it("uses saved product/version/profile, preserves null cost, and never looks up a live catalogue", () => {
    const data = {
      name: "اسم متغير",
      productId: "p",
      productVersion: 2,
      productSnapshot: {
        name: "اسم محفوظ",
        size: "M",
        color: "أبيض",
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
      },
      technicalProfile: {
        components: [{ name: "قطن", grams: 4.5, unitPricePerKg: null }],
        pairWeightGrams: 4.5,
        manufacturingCostPerPair: 0,
        yarnCostPerPair: null,
        totalCostPerPair: null,
        currency: "SAR",
      },
    };
    const values = orderTimelineProductValues(data);
    expect(values).toMatchObject({
      المنتج: "اسم محفوظ",
      "معرّف المنتج": "p",
      "إصدار المنتج": 2,
      "المواصفات الفنية": "قطن ممشط 100%",
      "وزن الزوج (جم)": 4.5,
      "تكلفة التصنيع للزوج (ر.س)": 0,
      "تكلفة الخيوط للزوج (ر.س)": null,
      "التكلفة الإجمالية للزوج (ر.س)": null,
      العملة: "SAR",
    });
    expect(values["مكونات الزوج المحفوظة"]).toContain("سعر غير مسجل");
    const { state, order } = basic();
    state.records.push(
      record("product", "p", {
        name: "كتالوج مخفي",
        technicalProfile: { totalCostPerPair: 999 },
      }),
    );
    state.events.push(
      event(order, "send", "order.submit", "2026-12-12T08:00:00Z", data),
    );
    expect(buildProductionOrderTimeline(state)[0].productValues).toEqual(
      values,
    );
    expect(JSON.stringify(buildProductionOrderTimeline(state))).not.toContain(
      "كتالوج مخفي",
    );
    expect(orderTimelineProductValues({})["وزن الزوج (جم)"]).toBeNull();
  });

  it("respects visibleState stage-only access and excludes absent records, hidden movements and private customer", () => {
    const { state, order } = basic();
    order.data.customer = { name: "عميل سري", phone: "0500000000" };
    const batch = record("batch", "b", { ...orderIdentity });
    const stage = record(
      "stage",
      "s",
      {
        ...orderIdentity,
        stage: "rosso",
        batchId: "b",
        firstPairs: 12,
        secondPairs: 0,
      },
      { ownerId: 10, assigneeId: 10 },
    );
    const hidden = record(
      "stage",
      "hidden",
      { ...orderIdentity, stage: "storage", batchId: "b" },
      { ownerId: 99, assigneeId: 99 },
    );
    state.records.push(batch, stage, hidden);
    state.events.push(
      event(order, "private-order", "order.receive", "2026-12-12T08:00:00Z"),
    );
    state.events.push(
      event(stage, "allowed", "stage.receive", "2026-12-12T08:00:00Z"),
    );
    state.events.push(
      event(hidden, "hidden-stock", "stock.transfer", "2026-12-12T08:00:00Z"),
    );
    state.movements.push(
      movement(
        hidden,
        "hidden-move",
        "hidden-stock#movement-1",
        "2026-12-12T08:00:00Z",
        12,
      ),
    );
    const visible = visibleState(state, {
      id: 10,
      name: "عامل",
      role: "user",
      department: "rosso",
      isActive: 1,
    });
    // Defence-in-depth: even an event/movement accidentally supplied without its authorized record is ignored.
    visible.events.push(state.events[0], state.events[2]);
    visible.movements.push({
      ...state.movements[0],
      recordId: "",
      batchId: null,
      actorId: 0,
    });
    const timeline = buildProductionOrderTimeline(visible);
    expect(timeline.map((entry) => entry.eventId)).toEqual(["allowed"]);
    expect(timeline[0]).toMatchObject({
      order: orderIdentity,
      stageLabel: "الروسو",
      batchReference: null,
    });
    const serialized = JSON.stringify(timeline);
    expect(serialized).not.toContain("عميل سري");
    expect(serialized).not.toContain("0500000000");
    expect(serialized).not.toContain("hidden-move");
    const html = renderOperationsReportHtml(
      buildOperationsReport(visible, "2026-12-12", "2026-12-12"),
      "orderTimeline",
    );
    expect(html).toContain("PO-001");
    expect(html).not.toContain("عميل سري");
  });

  it("creates no synthetic receipt/start/end/stock event from status or creation date", () => {
    const { state, order } = basic();
    order.status = "completed";
    order.data = {
      ...order.data,
      receivedAt: "2026-12-12T08:00:00Z",
      receivedBy: 2,
      receivedSendCount: 2,
      storedPairs: 36,
    };
    state.records.push(
      record("batch", "b", {
        ...orderIdentity,
        startedAt: createdAt,
        endedAt: createdAt,
        firstPairs: 36,
      }),
    );
    expect(buildProductionOrderTimeline(state)).toEqual([]);
    expect(currentProductionOrderReceipt(state, order)).toBeNull();
    expect(
      buildOperationsReport(state, "2026-12-12", "2026-12-12").sections.find(
        (s) => s.id === "orderTimeline",
      )!.rows,
    ).toEqual([]);
  });
});
