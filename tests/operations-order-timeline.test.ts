import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { operationDepartment, visibleState } from "../shared/operations-engine";
import * as modelModule from "../shared/operations-model";
import * as timelineModule from "../shared/operations-order-timeline";
import * as trackingModule from "../shared/operations-order-tracking";
import * as inputModule from "../shared/operations-order-input";
import * as compositionModule from "../shared/operations-order-composition";
import * as orderMediaHelpers from "../shared/operations-order-media";
import * as productionDetailReport from "../shared/operations-production-detail-report";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpEvent,
  type OpMovement,
  type OpRecord,
  type OpSnapshot,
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

describe("order return and filing event snapshots", () => {
  it("keeps two returns and resolutions independent from current data and newer signatures", () => {
    const { state, order } = basic();
    order.updatedAt = "2030-01-01T00:00:00Z";
    order.data = {
      ...order.data,
      returnReason: "سبب حالي لا يستخدم",
      returnNotes: "ملاحظات حالية",
      resolutionNotes: "معالجة حالية",
    };
    for (const count of [1, 2]) {
      const at = `2026-12-${10 + count}T08:00:00Z`;
      state.events.push({
        ...event(
          order,
          `return-${count}`,
          "order.return",
          at,
          {
            name: "جوارب محفوظة",
            size: "FREE SIZE",
            color: "أبيض",
            colorNumber: "001A",
            pairs: 29,
            yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
            returnReason: `سبب ${count}`,
            returnNotes: `ملاحظات ${count}`,
            returnedAt: "1999-01-01",
            returnedSendCount: count,
            returnCount: count,
            returnedTo: 1,
          },
          count * 2,
        ),
        signature: `return-signature-${count}`,
      });
      state.events.push({
        ...event(
          order,
          `resolve-${count}`,
          "order.send",
          `2026-12-${10 + count}T09:00:00Z`,
          {
            resolutionNotes: `معالجة ${count}`,
            resolvedAt: `2026-12-${10 + count}T09:00:00Z`,
            resolvedBy: 1,
            sendCount: count + 1,
            returnReason: `سبب ${count}`,
            returnNotes: `ملاحظات ${count}`,
          },
          count * 2 + 1,
        ),
        actorId: 1,
        actorName: "المنشئ",
        signature: `send-signature-${count}`,
      });
    }
    const before = structuredClone(state);
    const entries = buildProductionOrderTimeline(state);
    expect(entries.map((e) => e.action)).toEqual([
      "order.return",
      "order.send",
      "order.return",
      "order.send",
    ]);
    expect(
      entries
        .filter((e) => e.action === "order.return")
        .map((e) => e.decisionValues),
    ).toMatchObject([
      {
        "سبب الإعادة": "سبب 1",
        "ملاحظات الإعادة": "ملاحظات 1",
        "وقت الإعادة": "2026-12-11T08:00:00Z",
        "رقم الإرسال المعاد": 1,
        "عدد الإعادات": 1,
      },
      {
        "سبب الإعادة": "سبب 2",
        "ملاحظات الإعادة": "ملاحظات 2",
        "وقت الإعادة": "2026-12-12T08:00:00Z",
        "رقم الإرسال المعاد": 2,
        "عدد الإعادات": 2,
      },
    ]);
    expect(entries.map((e) => e.signature)).toEqual([
      "return-signature-1",
      "send-signature-1",
      "return-signature-2",
      "send-signature-2",
    ]);
    expect(entries[1].decisionValues).toMatchObject({
      "بيان المعالجة": "معالجة 1",
      "مسؤول المعالجة": 1,
      "سبب الإعادة": null,
    });
    expect(entries[0].productValues).toMatchObject({
      المنتج: "جوارب محفوظة",
      المقاس: "FREE SIZE",
      "رقم اللون": "001A",
      "المواصفات الفنية": "قطن ممشط 100%",
    });
    expect(entries[0].requestedPairs).toBe(29);
    expect(JSON.stringify(entries)).not.toContain("حالية");
    expect(state).toEqual(before);
  });

  it("does not carry receipt or return notes into a different action", () => {
    const { state, order } = basic();
    const data = {
      receiptNotes: "استلام اختياري",
      returnReason: "سبب قديم",
      returnNotes: "إعادة قديمة",
    };
    state.events.push(
      event(order, "receive", "order.receive", "2026-12-12T08:00:00Z", data),
    );
    state.events.push(
      event(order, "send", "order.send", "2026-12-12T09:00:00Z", data),
    );
    const entries = buildProductionOrderTimeline(state);
    expect(entries[0].decisionValues).toMatchObject({
      "ملاحظات الاستلام": "استلام اختياري",
      "سبب الإعادة": null,
    });
    expect(entries[1].decisionValues["ملاحظات الاستلام"]).toBeNull();
  });

  it.each(["order.return", "order.file"])(
    "%s invalidates a historical receipt even if current receipt fields remain",
    (action) => {
      const { state, order } = basic();
      order.data.receivedAt = "2026-12-12T08:00:00Z";
      state.events.push(
        event(order, "receive", "order.receive", order.data.receivedAt),
      );
      expect(currentProductionOrderReceipt(state, order)?.eventId).toBe(
        "receive",
      );
      state.events.push(
        event(order, "decision", action, "2026-12-12T09:00:00Z", {}, 2),
      );
      expect(currentProductionOrderReceipt(state, order)).toBeNull();
      expect(buildProductionOrderTimeline(state).map((e) => e.eventId)).toEqual(
        ["receive", "decision"],
      );
      order.status = action === "order.return" ? "returned" : "filed";
      state.events.pop();
      expect(currentProductionOrderReceipt(state, order)).toBeNull();
    },
  );

  it("a filed order is a decision, never completed production or a stock movement", () => {
    const { state, order } = basic();
    order.status = "filed";
    order.data.filingReason = "سبب حالي مختلف";
    state.events.push(
      event(order, "file", "order.file", "2026-12-12T10:00:00Z", {
        filingReason: "تعذرت المعالجة",
        filedAt: "1999-01-01",
        pairs: 29,
      }),
    );
    const entry = buildProductionOrderTimeline(state)[0];
    expect(entry.actionLabel).toBe("حفظ أمر الإنتاج دون تنفيذ");
    expect(entry.decisionValues).toMatchObject({
      "سبب الحفظ دون تنفيذ": "تعذرت المعالجة",
      "وقت الحفظ دون تنفيذ": "2026-12-12T10:00:00Z",
      "مسؤول الحفظ دون تنفيذ": "منفذ file",
    });
    expect(entry.storedPairs).toBeNull();
    expect(entry.firstPairs).toBeNull();
    expect(entry.movementIds).toEqual([]);
    expect(
      buildOperationsReport(state, "2026-12-12", "2026-12-12").metrics,
    ).toMatchObject({ productionPairs: 0, stockInPairs: 0 });
  });
});

// Execute the actual owned components; only native rendering and print I/O are inert.
function productionUi(stateful = false) {
  const localRequire = createRequire(import.meta.url);
  const printHtml = vi.fn(async (_html: string) => undefined);
  const printRecords = vi.fn(async () => undefined);
  const openOperationsFile = vi.fn(
    async (_key: string) => "https://files.test/product.png?signed=1",
  );
  const hookValues: any[] = [];
  let hookIndex = 0;
  const react = {
    ...React,
    useState: (initial: unknown) => {
      if (!stateful) return [initial, () => undefined];
      const index = hookIndex++;
      if (!(index in hookValues))
        hookValues[index] = typeof initial === "function" ? initial() : initial;
      return [
        hookValues[index],
        (value: unknown) => {
          hookValues[index] = value;
        },
      ];
    },
    useRef: (initial: unknown) => {
      if (!stateful) return { current: initial };
      const index = hookIndex++;
      if (!(index in hookValues)) hookValues[index] = { current: initial };
      return hookValues[index];
    },
    useEffect: () => undefined,
  };
  const dependencies: Record<string, unknown> = {
    react,
    "react/jsx-runtime": localRequire("react/jsx-runtime"),
    "react-native": {
      Text: "Text",
      View: "View",
      Image: "Image",
      Linking: { openURL: vi.fn() },
      StyleSheet: { create: (styles: unknown) => styles },
    },
    "../../shared/operations-model": modelModule,
    "../../shared/operations-engine": { operationDepartment },
    "../../shared/operations-order-timeline": timelineModule,
    "../../shared/operations-order-tracking": trackingModule,
    "../../shared/operations-order-input": inputModule,
    "../../shared/operations-order-composition": compositionModule,
    "../../shared/operations-order-media": orderMediaHelpers,
    "../../shared/operations-production-detail-report": productionDetailReport,
    "../../lib/auth-context": {
      useAuth: () => ({ user: { id: 1, role: "admin", isActive: 1 } }),
    },
    "../../lib/operations-client": { openOperationsFile },
    "../operations-ui": {
      Button: "Button",
      Row: "Row",
      Notice: "Notice",
      printHtml,
      printRecords,
    },
  };
  const modules: Record<string, any> = {};
  function load(name: string): any {
    if (modules[name]) return modules[name];
    const exports = {};
    modules[name] = exports;
    const source = readFileSync(
      new URL(
        `../components/operations-production/${name}.tsx`,
        import.meta.url,
      ),
      "utf8",
    );
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    runInNewContext(code, {
      exports,
      require: (dependency: string) => {
        if (dependency === "./common") return load("common");
        if (dependency in dependencies) return dependencies[dependency];
        throw new Error(`Unisolated UI dependency: ${dependency}`);
      },
    });
    return exports;
  }
  function expand(node: any): any {
    if (Array.isArray(node)) return node.map(expand);
    if (!React.isValidElement(node)) return node;
    const element = node as React.ReactElement<any>;
    if (typeof element.type === "function")
      return expand((element.type as any)(element.props));
    return {
      type: element.type,
      props: element.props,
      children: expand(element.props.children),
    };
  }
  function walk(node: any, predicate: (node: any) => boolean): any[] {
    if (Array.isArray(node))
      return node.flatMap((child) => walk(child, predicate));
    if (!node || typeof node !== "object") return [];
    return [
      ...(predicate(node) ? [node] : []),
      ...walk(node.children, predicate),
    ];
  }
  function content(node: any): string {
    if (Array.isArray(node)) return node.map(content).join("");
    if (node && typeof node === "object")
      return String(node.props?.title ?? "") + content(node.children);
    return node == null ? "" : String(node);
  }
  return {
    load,
    expand,
    walk,
    content,
    printHtml,
    printRecords,
    openOperationsFile,
    renderHook: (render: () => any) => {
      hookIndex = 0;
      return render();
    },
  };
}

function uiSnapshot(): { snapshot: OpSnapshot; order: OpRecord } {
  const { state, order } = basic();
  order.status = "filed";
  order.data = {
    ...order.data,
    name: "جوارب القرار",
    size: "FREE SIZE",
    color: "أبيض",
    colorNumber: "001A",
    pairs: 29,
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    attachments: [{ key: "private/design", name: "التصميم.pdf" }],
    customer: {
      name: "عميل متاح",
      phone: "0501111111",
      taxNumber: "محجوب قديم",
    },
    returnReason: "لا تستخدم سبب البيانات الحالي",
    signature: "لا تستخدم توقيع البيانات الحالي",
  };
  const steps = [
    [
      "return-1",
      "order.return",
      {
        returnReason: "أول سبب مسجل",
        returnNotes: "أول ملاحظات",
        returnedSendCount: 1,
      },
    ],
    [
      "send-2",
      "order.send",
      {
        resolutionNotes: "معالجة المنشئ",
        resolvedAt: "2026-12-12T09:00:00Z",
        resolvedBy: 1,
        sendCount: 2,
      },
    ],
    [
      "receipt",
      "order.receive",
      { receiptNotes: "ملاحظات الاستلام المحفوظة", receivedSendCount: 2 },
    ],
    [
      "return-2",
      "order.return",
      {
        returnReason: "ثاني سبب مسجل",
        returnNotes: "ثاني ملاحظات",
        returnedSendCount: 2,
      },
    ],
    ["file", "order.file", { filingReason: "حفظ لأن المعالجة تعذرت" }],
  ] as const;
  steps.forEach(([id, action, decision], index) => {
    const e = event(
      order,
      id,
      action,
      `2026-12-12T${String(index + 8).padStart(2, "0")}:00:00Z`,
      { ...order.data, ...decision },
      index + 1,
    );
    e.actorName =
      action === "order.return" || action === "order.receive"
        ? "المدير المعيّن"
        : "منشئ الأمر";
    e.signature = `data:image/png;base64,${Buffer.from(id).toString("base64")}`;
    state.events.push(e);
  });
  return {
    order,
    snapshot: {
      ...state,
      staff: [],
      permissions: ["orders"],
      serverTime: "2026-12-12T12:00:00Z",
    },
  };
}

describe("owned order details and print", () => {
  it("shows filed separately with every return, receipt, resolution, product and event signature", () => {
    const ui = productionUi();
    const { order, snapshot } = uiSnapshot();
    const tree = ui.expand(
      ui.load("order-details").OrderDetails({ record: order, snapshot }),
    );
    const output = ui.content(tree);
    for (const value of [
      "محفوظ دون تنفيذ",
      "أول سبب مسجل",
      "ثاني سبب مسجل",
      "أول ملاحظات",
      "ثاني ملاحظات",
      "المدير المعيّن",
      "معالجة المنشئ",
      "ملاحظات الاستلام المحفوظة",
      "حفظ لأن المعالجة تعذرت",
      "FREE SIZE",
      "001A",
      "29",
      "قطن ممشط 100%",
      "التصميم.pdf",
    ])
      expect(output).toContain(value);
    expect(output).not.toContain("منتهي");
    expect(output).not.toContain("لا تستخدم سبب البيانات الحالي");
    expect(output).not.toContain("محجوب قديم");
    expect(
      ui.walk(tree, (n) => n.type === "Image").map((n) => n.props.source.uri),
    ).toEqual(snapshot.events.map((e) => e.signature));
  });

  it("prints actual detail/history with independent signatures and escaped notes without hidden customer fields", async () => {
    const ui = productionUi();
    const { order, snapshot } = uiSnapshot();
    snapshot.events[0].snapshot.returnNotes = '<script>alert("x")</script>';
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: order, snapshot }),
    );
    const buttons = ui.walk(tree, (n) => n.type === "Button");
    buttons.find((n) => n.props.title === "طباعة التفاصيل").props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    buttons
      .find((n) => n.props.title === "طباعة سجل الإجراءات")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledTimes(2));
    for (const [html] of ui.printHtml.mock.calls) {
      expect(html).toContain("أول سبب مسجل");
      expect(html).toContain("ثاني سبب مسجل");
      expect(html).toContain("معالجة المنشئ");
      expect(html).toContain("حفظ لأن المعالجة تعذرت");
      expect(html).toContain("ملاحظات الاستلام المحفوظة");
      expect(html).toContain("&lt;script&gt;");
      expect(html).not.toContain("<script>");
      expect(html).not.toContain("محجوب قديم");
      expect(html).not.toContain("لا تستخدم سبب البيانات الحالي");
      expect(html).not.toContain("لا تستخدم توقيع البيانات الحالي");
      for (const e of snapshot.events)
        expect(html).toContain(`src="${e.signature}"`);
    }
    expect(ui.printHtml.mock.calls[0][0]).toContain("محفوظ دون تنفيذ");
    expect(ui.printHtml.mock.calls[0][0]).toContain("التصميم.pdf");
    expect(ui.printRecords).not.toHaveBeenCalled();
  });

  it("restricts directors to server-supported roles and departments rather than free position names", () => {
    const ui = productionUi();
    const { snapshot } = uiSnapshot();
    snapshot.staff = [
      { id: 1, name: "أدمن", role: "admin", department: "sales" },
      {
        id: 2,
        name: "مدير الإنتاج",
        role: "manager",
        department: "production",
      },
      { id: 3, name: "مشرف عربي", role: "supervisor", department: "الإنتاج" },
      {
        id: 4,
        name: "وظيفة غير مخولة",
        role: "user",
        department: "production",
        position: "مدير الإنتاج",
      },
      {
        id: 5,
        name: "دور غير مدعوم",
        role: "production_manager",
        department: "production",
      },
      {
        id: 6,
        name: "مدير قسم آخر",
        role: "manager",
        department: "sales",
        position: "مدير الإنتاج",
      },
    ];
    expect(
      Array.from(
        ui.load("common").directorStaff(snapshot),
        (person: any) => person.id,
      ),
    ).toEqual([1, 2, 3]);
  });
});

describe("administrative order history and print", () => {
  function lifecycleFixture() {
    const { snapshot, order } = uiSnapshot();
    snapshot.events = [];
    order.status = "completed";
    order.data.adminLifecycle = {
      state: "active",
      reason: "سبب حالي منفصل",
      at: "2026-12-19T12:00:00Z",
      by: 9,
      byName: "أدمن حالي",
      signature: "current-only",
    };
    for (const [index, action] of [
      "record.disable",
      "record.restore",
      "record.disable",
      "record.restore",
    ].entries()) {
      const reason = `سبب إداري ${index + 1}`;
      const notes = `ملاحظات إدارية ${index + 1}`;
      const e = event(
        order,
        `admin-${index}`,
        action,
        `2026-12-${15 + index}T08:00:00Z`,
        {
          name: "منتج محفوظ",
          pairs: 29,
          firstPairs: 29,
          storedPairs: 29,
          customer: { name: "لا تعرض عميل الصورة الخام" },
          adminLifecycle: {
            state: action === "record.disable" ? "disabled" : "active",
            reason,
            notes,
            at: "1999-01-01",
            by: 1000,
            byName: "لا تستخدم مسؤول الصورة",
          },
          _adminLifecycleBefore: {
            data: { customer: { name: "عميل أصل محجوب" } },
          },
          _command: { id: order.id, action, data: { reason, notes } },
        },
        index + 1,
      );
      e.actorId = 9 + index;
      e.actorName = `أدمن الحدث ${index + 1}`;
      e.signature = `data:image/png;base64,${Buffer.from(e.id).toString("base64")}`;
      snapshot.events.push(e);
    }
    return { snapshot, order };
  }

  it("keeps each restore reason, notes, actor, time and signature without borrowing current data or production quantities", () => {
    const { snapshot, order } = lifecycleFixture();
    const entries = buildProductionOrderTimeline(snapshot, {
      orderId: order.id,
    });
    expect(entries).toHaveLength(4);
    expect(
      entries.map((entry) => entry.decisionValues["سبب الإجراء الإداري"]),
    ).toEqual(["سبب إداري 1", "سبب إداري 2", "سبب إداري 3", "سبب إداري 4"]);
    expect(
      entries.map((entry) => entry.decisionValues["ملاحظات الإجراء الإداري"]),
    ).toEqual([
      "ملاحظات إدارية 1",
      "ملاحظات إدارية 2",
      "ملاحظات إدارية 3",
      "ملاحظات إدارية 4",
    ]);
    for (const [index, entry] of entries.entries()) {
      expect(entry).toMatchObject({
        requestedPairs: null,
        firstPairs: null,
        secondPairs: null,
        storedPairs: null,
        movementIds: [],
        actorName: `أدمن الحدث ${index + 1}`,
      });
      expect(entry.decisionValues["وقت الإجراء الإداري"]).toBe(
        snapshot.events[index].at,
      );
      expect(entry.signature).toBe(snapshot.events[index].signature);
    }
    const serialized = JSON.stringify(entries);
    for (const secret of [
      "سبب حالي منفصل",
      "عميل أصل محجوب",
      "لا تعرض عميل الصورة الخام",
      "لا تستخدم مسؤول الصورة",
    ])
      expect(serialized).not.toContain(secret);
    const period = buildOperationsReport(snapshot, "2026-12-16", "2026-12-16");
    expect(period.signedDocuments).toHaveLength(1);
    expect(period.signedDocuments[0]).toMatchObject({
      action: "record.restore",
      reason: "سبب إداري 2",
      notes: "ملاحظات إدارية 2",
      actorName: "أدمن الحدث 2",
    });
    expect(
      period.sections.find((section) => section.id === "orders")!.rows,
    ).toEqual([]);
    const html = renderOperationsReportHtml(period);
    expect(html).toContain("إعادة تفعيل السجل");
    expect(html).toContain("سبب إداري 2");
    expect(html).not.toContain("سبب إداري 1");
    expect(html).not.toContain("سبب إداري 3");
  });

  it("renders current lifecycle separately and prints every immutable administrative signature with escaped event notes", async () => {
    const ui = productionUi();
    const { snapshot, order } = lifecycleFixture();
    snapshot.events[1].snapshot._command.data.notes =
      "<script>ملاحظة آمنة</script>";
    const details = ui.expand(
      ui.load("order-details").OrderDetails({ record: order, snapshot }),
    );
    const output = ui.content(details);
    expect(output).toContain("أعيد تفعيله");
    for (const value of [
      "سبب إداري 1",
      "سبب إداري 2",
      "سبب إداري 3",
      "سبب إداري 4",
      "أدمن الحدث 2",
      "ملاحظات إدارية 4",
    ])
      expect(output).toContain(value);
    expect(output).not.toContain("عميل أصل محجوب");
    expect(output).not.toContain("لا تعرض عميل الصورة الخام");
    expect(
      ui
        .walk(details, (n) => n.type === "Image")
        .map((n) => n.props.source.uri),
    ).toEqual(snapshot.events.map((e) => e.signature));
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: order, snapshot }),
    );
    ui.walk(tree, (n) => n.type === "Button")
      .find((n) => n.props.title === "طباعة التفاصيل")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledOnce());
    const html = ui.printHtml.mock.calls[0][0];
    expect(html).toContain("أعيد تفعيله");
    expect(html).toContain("&lt;script&gt;ملاحظة آمنة&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("عميل أصل محجوب");
    expect(html).not.toContain("لا تعرض عميل الصورة الخام");
    for (const e of snapshot.events)
      expect(html).toContain(`src="${e.signature}"`);
  });

  it("does not resurrect an absent record through an administrative original snapshot", () => {
    const { snapshot } = lifecycleFixture();
    snapshot.records = [];
    expect(buildProductionOrderTimeline(snapshot)).toEqual([]);
    const report = buildOperationsReport(snapshot, "2026-12-15", "2026-12-19");
    expect(report.signedDocuments).toEqual([]);
    expect(renderOperationsReportHtml(report)).not.toContain("عميل أصل محجوب");
  });
});

describe("materials actual common printing", () => {
  function printableRequest(
    kind: "yarn_request" | "purchase_request" = "yarn_request",
  ) {
    const current = record(
      kind,
      "materials-print",
      {
        ...orderIdentity,
        materialsWorkflowVersion: 2,
        name: "منتج أمر المواد",
        size: "FREE SIZE",
        color: "أبيض",
        colorNumber: "001A",
        pairs: 29,
        productSnapshot: {
          name: "منتج أمر المواد",
          size: "FREE SIZE",
          color: "أبيض",
          colorNumber: "001A",
          image: "private/operations/product.png",
        },
        lines: [
          {
            name: "قطن",
            number: "001",
            color: "أزرق",
            colorNumber: "000B",
            grams: 100,
            issuedGrams: 40,
            receivedGrams: 40,
            missingGrams: 60,
          },
        ],
        materials: [
          {
            name: "عبوة",
            number: "002",
            quantity: 8,
            unit: "أخرى",
            otherUnit: "لفة",
            issuedQuantity: 3,
            receivedQuantity: 3,
            missingQuantity: 5,
          },
        ],
        requestNotes: "طلب المواد الحالي",
        warehouseNotes: "رد حالي لا يعرض بدل الأول",
        receiptNotes: "استلام حالي",
        supplyDeadlineAt: "2026-12-21T14:00:00.000Z",
        shortageDueAt: "2026-12-23T10:30:00.000Z",
        preparedBy: 3,
        preparedByName: "المُعد الحقيقي",
        preparedAt: "2026-12-21T08:00:00.000Z",
        signature: "data:image/png;base64,Y3VycmVudA==",
        customer: { name: "عميل محجوب في المواد", phone: "هاتف محجوب" },
        _command: { secret: "سر الأمر" },
        _adminLifecycleBefore: { secret: "سر الأصل الإداري" },
        arbitrarySecret: "حقل حر محجوب",
      },
      { status: "pending" },
    );
    const snapshot: OpSnapshot = {
      ...EMPTY_OP_STATE(),
      records: [current],
      staff: [],
      permissions: ["production"],
      serverTime: "2026-12-22T08:00:00.000Z",
    };
    if (kind === "yarn_request") {
      for (const [index, action] of [
        "yarn.submit",
        "yarn.warehouseReceive",
        "yarn.issue",
        "yarn.receive",
      ].entries()) {
        const data: OpData = {
          ...structuredClone(current.data),
          requestNotes: "طلب أول مستقل",
          warehouseReceiptNotes: "استلام مستودع مستقل",
          warehouseNotes: "رد أول <script>آمن</script>",
          receiptNotes: "استلام إنتاج أول",
          responseCount: 1,
          receivedResponseCount: action === "yarn.receive" ? 1 : 0,
          lastResponse: { mode: "partial" },
        };
        if (["yarn.submit", "yarn.warehouseReceive"].includes(action)) {
          data.lines[0].issuedGrams = 0;
          data.lines[0].receivedGrams = 0;
          data.materials[0].issuedQuantity = 0;
          data.materials[0].receivedQuantity = 0;
        } else if (action === "yarn.issue") {
          data.lines[0].receivedGrams = 0;
          data.materials[0].receivedQuantity = 0;
        }
        snapshot.events.push({
          ...event(
            current,
            `materials-${index}`,
            action,
            `2026-12-21T${String(8 + index).padStart(2, "0")}:00:00.000Z`,
            data,
            index + 1,
          ),
          signature: `data:image/png;base64,${Buffer.from(action).toString("base64")}`,
        });
      }
    }
    return { current, snapshot };
  }

  it("prints every actual event with its own notes, units, product image and raster signature", async () => {
    const ui = productionUi(),
      { current, snapshot } = printableRequest();
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: current, snapshot }),
    );
    ui.walk(tree, (n) => n.type === "Button")
      .find((n) => n.props.title === "طباعة سجل الإجراءات")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledOnce());
    const html = ui.printHtml.mock.calls[0][0];
    for (const value of [
      "PO-001",
      createdAt,
      "منتج أمر المواد",
      "FREE SIZE",
      "001A",
      "000B",
      "29",
      "لفة",
      "طلب أول مستقل",
      "استلام مستودع مستقل",
      "استلام إنتاج أول",
      "رد أول &lt;script&gt;آمن&lt;/script&gt;",
      "صرف الجولة 40",
      "المستلم التراكمي 40",
      "data:image/png;base64,",
    ])
      expect(html).toContain(value);
    for (const secret of [
      "رد حالي لا يعرض",
      "عميل محجوب",
      "هاتف محجوب",
      "سر الأمر",
      "سر الأصل الإداري",
      "حقل حر محجوب",
      "_command",
      "<script>",
    ])
      expect(html).not.toContain(secret);
    for (const e of snapshot.events)
      expect(html).toContain(`src="${e.signature}"`);
    expect(ui.openOperationsFile).toHaveBeenCalledOnce();
    expect(ui.openOperationsFile).toHaveBeenCalledWith(
      "private/operations/product.png",
    );
    expect(html).toContain('src="https://files.test/product.png?signed=1"');
    expect(ui.printRecords).not.toHaveBeenCalled();
  });

  it("prints purchase shortage amounts, actual preparer/time and signature without claiming approval", async () => {
    const ui = productionUi(),
      { current, snapshot } = printableRequest("purchase_request");
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: current, snapshot }),
    );
    ui.walk(tree, (n) => n.type === "Button")
      .find((n) => n.props.title === "طباعة التفاصيل")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledOnce());
    const html = ui.printHtml.mock.calls[0][0];
    expect(html).toContain("نموذج نواقص قيد المتابعة — ليس اعتماد مشتريات");
    expect(html).toContain("المُعد الحقيقي");
    expect(html).toContain("2026-12-21T08:00:00.000Z");
    expect(html).toContain("المطلوب بوحدة البند: 60");
    expect(html).toContain("المطلوب بوحدة البند: 5");
    expect(html).toContain(`src="${current.data.signature}"`);
    expect(html).not.toContain("معتمد ماليًا");
    expect(html).not.toContain("عميل محجوب");
  });

  it("preserves old no-event safe line quantities, color number and signature without fabricated actions", async () => {
    const ui = productionUi(),
      { current, snapshot } = printableRequest();
    snapshot.events = [];
    delete current.data.materialsWorkflowVersion;
    current.data.lines.push({
      name: "قديم إضافي",
      number: "09",
      color: "أخضر",
      colorNumber: "0009",
      grams: 300,
      issuedGrams: 10,
    });
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: current, snapshot }),
    );
    ui.walk(tree, (n) => n.type === "Button")
      .find((n) => n.props.title === "طباعة التفاصيل")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledOnce());
    const html = ui.printHtml.mock.calls[0][0];
    expect(html).toContain("قديم إضافي");
    expect(html).toContain("0009");
    expect(html).toContain("المطلوب بوحدة البند: 300");
    expect(html).toContain(`src="${current.data.signature}"`);
    expect(html).not.toContain("مواد-حدث-مصطنع");
    expect(html).not.toContain("حقل حر محجوب");
  });
});

describe("owned common execution print and idempotent confirmation", () => {
  it("prints the saved execution photo from data.image rather than the catalogue and preserves needles/signatures", async () => {
    const ui = productionUi(),
      { snapshot } = uiSnapshot();
    const batch = record("batch", "execution", {
      ...orderIdentity,
      name: "تنفيذ فعلي",
      size: "M",
      color: "أبيض",
      colorNumber: "001",
      firstPairs: 13,
      secondPairs: 1,
      needles: 2,
      needlesUsed: 9,
      image: "private/operations/execution.png",
      productSnapshot: { image: "private/operations/catalogue.png" },
      customer: { name: "لا تطبع عميل التنفيذ" },
      _command: { secret: "لا تطبع الأمر الداخلي" },
    });
    snapshot.records = [batch];
    snapshot.events = [
      event(batch, "execution-finish", "batch.finish", "2026-12-19T08:00:00Z"),
    ];
    snapshot.events[0].signature = "data:image/png;base64,c2ln";
    const tree = ui.expand(
      ui.load("common").RecordPrint({ record: batch, snapshot }),
    );
    ui.walk(tree, (n) => n.type === "Button")
      .find((n) => n.props.title === "طباعة التفاصيل")
      .props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledOnce());
    const html = ui.printHtml.mock.calls[0][0];
    expect(html).toContain("عدد الإبر المستخدمة في الإنتاج");
    expect(html).toContain("إبر تالفة أثناء الإنتاج");
    expect(html).toContain("تنفيذ فعلي");
    expect(html).toContain('src="https://files.test/product.png?signed=1"');
    expect(html).toContain('src="data:image/png;base64,c2ln"');
    expect(ui.openOperationsFile).toHaveBeenCalledOnce();
    expect(ui.openOperationsFile).toHaveBeenCalledWith(
      "private/operations/execution.png",
    );
    for (const secret of [
      "catalogue.png",
      "لا تطبع عميل التنفيذ",
      "لا تطبع الأمر الداخلي",
      "_command",
    ])
      expect(html).not.toContain(secret);
  });

  it.each([
    "https://evil.test/photo.png",
    "private/operations/photo.pdf",
    "data:image/svg+xml;base64,PHN2Zz4=",
  ])("rejects free URLs and non-raster images: %s", async (image) => {
    const ui = productionUi();
    expect(
      await ui.load("common").resolveExecutionPrintImage(image),
    ).toBeUndefined();
    expect(ui.openOperationsFile).not.toHaveBeenCalled();
  });

  it("announces a replay only after panel validation and resets it for the next action", async () => {
    const ui = productionUi(true),
      run = vi.fn(async () => ({ idempotent: true, record: { id: "saved" } }));
    const common = ui.load("common");
    const render = () => ui.renderHook(() => common.useAction(run, false));
    let action = render();
    expect(
      await action.perform(async () => {
        const result = await action.issue("batch.finish", {});
        expect(result.record.id).toBe("saved");
        expect(ui.content(ui.expand(render().notices))).not.toContain(
          "تم تنفيذه مسبقًا",
        );
      }, "نجاح عادي"),
    ).toBe(true);
    action = render();
    expect(
      ui
        .walk(ui.expand(action.notices), (n) => n.type === "Notice")
        .map((n) => n.props.text),
    ).toEqual(["تم تنفيذه مسبقًا؛ لم تتكرر الحركة أو خصم العهدة."]);
    expect(
      await action.perform(async () => {
        await action.issue("batch.finish", {});
        throw new Error("تعذر تأكيد النتيجة");
      }),
    ).toBe(false);
    action = render();
    const rejected = ui.expand(action.notices);
    expect(
      ui.walk(rejected, (n) => n.type === "Notice").map((n) => n.props.text),
    ).toEqual([expect.stringContaining("تعذر تأكيد النتيجة")]);
    run.mockResolvedValueOnce({ idempotent: false, record: { id: "new" } });
    expect(
      await action.perform(async () => {
        await action.issue("batch.finish", {});
      }, "تأكيد جديد"),
    ).toBe(true);
    action = render();
    expect(
      ui
        .walk(ui.expand(action.notices), (n) => n.type === "Notice")
        .map((n) => n.props.text),
    ).toEqual(["تأكيد جديد"]);
  });
});
