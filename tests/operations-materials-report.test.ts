import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpActor,
  type OpData,
  type OpRecord,
  type OpState,
} from "../shared/operations-model";
import {
  buildOperationsReport,
  renderOperationsReportHtml,
} from "../shared/operations-reports";
import {
  buildMaterialsRequestHistory,
  buildProductionOrderTimeline,
  materialsDeadlineLabel,
  materialsLineValues,
  materialsWorkflowValues,
  orderSignatureHtml,
} from "../shared/operations-order-timeline";

const signature = "data:image/png;base64,c2lnbmVk";
const production: OpActor = {
  id: 2,
  name: "مدير الإنتاج الفعلي",
  role: "manager",
  department: "production",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 3,
  name: "مدير المستودعات الفعلي",
  role: "supervisor",
  department: "المستودعات",
  isActive: 1,
};
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const at = "2026-12-20T15:00:00.123Z";
const promise = "2026-12-24T12:37:00.000Z";
const yarn = {
  name: "قطن",
  number: "001",
  color: "أبيض",
  colorNumber: "000A",
  grams: 100,
};
const raws = [
  { name: "عبوة", number: "R01", quantity: 10, unit: "حبة" },
  { name: "صندوق", number: "R02", quantity: 8, unit: "كرتون" },
  { name: "لاصق", number: "R03", quantity: 6, unit: "جالون" },
  { name: "شريط", number: "R04", quantity: 4, unit: "أخرى", otherUnit: "متر" },
];
function fixture(input: OpData = {}) {
  let state = EMPTY_OP_STATE();
  state.revision = 1;
  let sequence = 0;
  const order: OpRecord = {
    id: "op-1-1",
    kind: "production_order",
    reference: "ORDER-001",
    status: "sent",
    version: 2,
    ownerId: 1,
    assigneeId: 2,
    createdAt: "2026-11-15T07:00:00.001Z",
    updatedAt: at,
    data: {
      name: "جوارب الأصل",
      size: "FREE SIZE",
      color: "أبيض",
      colorNumber: "0012",
      pairs: 29,
      type: "رياضي",
      customer: { name: "عميل لا يخص المواد", phone: "0500000000" },
      productSnapshot: {
        name: "جوارب الأصل",
        size: "FREE SIZE",
        color: "أبيض",
        colorNumber: "0012",
        image: signature,
      },
      sendCount: 1,
      receivedAt: at,
      receivedBy: 2,
      receivedSendCount: 1,
    },
  };
  state.records.push(order);
  function run(
    action: string,
    data: OpData,
    row?: OpRecord,
    actor = production,
    when = at,
  ) {
    const current = row && state.records.find((r) => r.id === row.id)!;
    const result = applyCommand(
      state,
      {
        key: `report-${++sequence}`,
        action,
        data: { notes: `${action} ملاحظات ${sequence}`, signature, ...data },
        ...(current ? { id: current.id, version: current.version } : {}),
      },
      actor,
      new Date(when),
      { staff: [admin, production, warehouse] },
    );
    state = result.state;
    return result.record!;
  }
  const request = run("yarn.submit", {
    productionOrderId: order.id,
    warehouseManagerId: 3,
    lines: [yarn],
    materials: raws,
    ...input,
  });
  return {
    order,
    request,
    run,
    get state() {
      return state;
    },
    snapshot: (serverTime = "2026-12-23T15:00:00.000Z") => ({
      ...state,
      serverTime,
    }),
    ready: () =>
      run(
        "yarn.warehouseReceive",
        {},
        request,
        warehouse,
        "2026-12-20T15:10:00.000Z",
      ),
    issue: (
      grams: number,
      quantities: number[],
      when: string,
      mode = "partial",
    ) =>
      run(
        "yarn.issue",
        {
          mode,
          lines:
            input.lines?.length === 0 ? [] : [{ index: 0, issuedGrams: grams }],
          materials: (input.materials ?? raws).map(
            (_: unknown, index: number) => ({
              index,
              issuedQuantity: quantities[index],
            }),
          ),
          ...(mode === "partial" ? { shortageDueAt: promise } : {}),
        },
        request,
        warehouse,
        when,
      ),
    receive: (when: string) =>
      run("yarn.receive", {}, request, production, when),
  };
}
const section = (state: OpState, from = "2026-12-20", to = "2026-12-23") =>
  buildOperationsReport(state, from, to).sections.find((s) => s.id === "yarn")!;
function threeRounds() {
  const h = fixture();
  h.ready();
  h.issue(0, [0, 0, 0, 0], "2026-12-20T15:20:00.000Z");
  h.receive("2026-12-20T15:30:00.000Z");
  h.issue(40, [3, 2, 1, 1], "2026-12-21T08:10:00.000Z");
  h.receive("2026-12-21T08:20:00.000Z");
  h.issue(60, [7, 6, 5, 3], "2026-12-22T08:10:00.000Z", "full");
  h.receive("2026-12-22T08:20:00.000Z");
  return h;
}

describe("real reducer to materials report", () => {
  it("reports zero partial then two rounds as deltas, not cumulative reissues or purchase mirror movements", () => {
    const h = threeRounds(),
      before = structuredClone(h.state);
    const history = buildMaterialsRequestHistory(h.snapshot(), {
      requestId: h.request.id,
    });
    expect(
      history
        .filter((e) => e.action === "yarn.issue")
        .map((e) => e.lines[0].issueDelta),
    ).toEqual([0, 40, 60]);
    expect(
      history
        .filter((e) => e.action === "yarn.receive")
        .map((e) => e.lines[0].receiveDelta),
    ).toEqual([0, 40, 60]);
    expect(
      history.filter((e) => e.action === "yarn.warehouseReceive"),
    ).toHaveLength(1);
    const report = buildOperationsReport(
      h.snapshot(),
      "2026-12-20",
      "2026-12-23",
    );
    expect(report.sections).toHaveLength(9);
    expect(report.metrics).toMatchObject({
      yarnIssuedGrams: 100,
      yarnReceivedGrams: 100,
      yarnDeficitGrams: 0,
      productionPairs: 0,
      stockInPairs: 0,
      closingStockPairs: 0,
      soldPairs: 0,
      collectionAmount: 0,
      invoiceAmount: 0,
    });
    expect(section(h.snapshot()).totals).toMatchObject({
      "المصروف (جم)": 100,
      "المستلم (جم)": 100,
      "المواد الخام المصروفة (حبة)": 10,
      "المواد الخام المستلمة (حبة)": 10,
      "المواد الخام المصروفة (كرتون)": 8,
      "المواد الخام المستلمة (كرتون)": 8,
      "المواد الخام المصروفة (جالون)": 6,
      "المواد الخام المستلمة (جالون)": 6,
      "المواد الخام المصروفة (متر)": 4,
      "المواد الخام المستلمة (متر)": 4,
    });
    expect(h.state.movements).toEqual([]);
    expect(h.state).toEqual(before);
    expect(
      h.state.records.filter((r) => r.kind === "purchase_request"),
    ).toHaveLength(1);
  });

  it("filters two actual second-day events only after replaying earlier counters; date is not order creation or deadline", () => {
    const h = threeRounds();
    const report = buildOperationsReport(
      h.snapshot(),
      "2026-12-21",
      "2026-12-21",
    );
    expect(report.metrics).toMatchObject({
      yarnIssuedGrams: 40,
      yarnReceivedGrams: 40,
      yarnDeficitGrams: 60,
    });
    const requestRows = report.sections
      .find((s) => s.id === "yarn")!
      .rows.filter((r) => r.sources[0].recordId === h.request.id);
    expect(requestRows).toHaveLength(10);
    expect(
      new Set(requestRows.map((r) => r.values["وقت الإجراء الفعلي"])),
    ).toEqual(
      new Set(["2026-12-21T08:10:00.000Z", "2026-12-21T08:20:00.000Z"]),
    );
    expect(requestRows[0].values).toMatchObject({
      "رقم الطلب": h.order.reference,
      "تاريخ الطلب": "2026-11-15",
      "كمية منتج الأمر (زوج)": 29,
      "كمية منتج الأمر (درزن)": 2,
      "باقي منتج الأمر (زوج)": 5,
      "رقم اللون": "0012",
      "رقم لون الصنف": "000A",
      "المطلوب (جم)": 100,
    });
    const raw = requestRows.find((r) => r.values["الوحدة"] === "كرتون")!;
    expect(raw.values).toMatchObject({
      "الصرف الفعلي بوحدة البند": 2,
      "الاستلام الفعلي بوحدة البند": 0,
      "المطلوب (جم)": null,
      "المصروف التراكمي بوحدة البند": 2,
      "المستلم التراكمي بوحدة البند": 0,
      "الناقص عند الحدث بوحدة البند": 6,
    });
    expect(renderOperationsReportHtml(report, "yarn")).not.toContain(
      "2026-12-22T08:10",
    );
  });

  it("has each event's own notes, signature and lastResponse.mode without stale notes or invented actor/time", () => {
    const h = threeRounds();
    const entries = buildMaterialsRequestHistory(h.snapshot(), {
      requestId: h.request.id,
    });
    const issue = entries.filter((entry) => entry.action === "yarn.issue");
    expect(issue.map((entry) => entry.values["نوع رد المستودع"])).toEqual([
      "متوفر جزئي",
      "متوفر جزئي",
      "متوفر كامل",
    ]);
    expect(
      issue.map((entry) => entry.values["ملاحظات رد المستودع والإجراءات"]),
    ).toEqual([
      "yarn.issue ملاحظات 3",
      "yarn.issue ملاحظات 5",
      "yarn.issue ملاحظات 7",
    ]);
    for (const entry of entries) {
      expect(entry.signature).toBe(signature);
      expect(entry.values["ملاحظات الطلب والإجراءات"]).toBe(
        entry.action === "yarn.submit" ? "yarn.submit ملاحظات 1" : null,
      );
      expect(entry.values["ملاحظات استلام الإنتاج والإجراءات"]).toBe(
        entry.action === "yarn.receive"
          ? `yarn.receive ملاحظات ${entry.version}`
          : null,
      );
    }
    expect(issue[0].values["موعد التوفير الأساسي — 8 ساعات عمل"]).toBe(
      "2026-12-21T14:00:00.123Z",
    );
    expect(issue[0].values["موعد وعد توفير النواقص"]).toBe(promise);
  });

  it("prints all purchase snapshots once using their own prepared identity and missing units, never approval", () => {
    const h = threeRounds();
    const purchases = buildMaterialsRequestHistory(h.snapshot()).filter(
      (entry) => entry.recordKind === "purchase_request",
    );
    expect(purchases).toHaveLength(3);
    expect(purchases.map((entry) => entry.lines[0]?.requested ?? 0)).toEqual([
      100, 60, 0,
    ]);
    expect(purchases[0].values).toMatchObject({
      "مُعد نموذج النواقص": warehouse.name,
      "وقت إعداد نموذج النواقص": "2026-12-20T15:20:00.000Z",
    });
    expect(
      purchases[1].lines.find((line) => line.unit === "كرتون")?.requested,
    ).toBe(6);
    expect(
      purchases.every((entry) =>
        entry.lines.every(
          (line) => line.issueDelta === 0 && line.receiveDelta === 0,
        ),
      ),
    ).toBe(true);
    const html = renderOperationsReportHtml(
      buildOperationsReport(h.snapshot(), "2026-12-20", "2026-12-23"),
      "yarn",
    );
    expect(html).toContain("لا يمثل اعتماد مشتريات");
    expect(html).toContain(signature);
    expect(html).not.toContain("معتمد ماليًا");
  });

  it.each([
    { lines: [], materials: raws },
    { lines: [yarn], materials: [] },
    {
      lines: Array.from({ length: 7 }, () => yarn),
      materials: Array.from({ length: 8 }, () => raws[0]),
    },
  ])(
    "keeps each section valid for %j and never adds raw units to grams",
    (input) => {
      const h = fixture(input);
      h.ready();
      h.run(
        "yarn.issue",
        { mode: "full" },
        h.request,
        warehouse,
        "2026-12-21T08:00:00.000Z",
      );
      h.receive("2026-12-21T08:05:00.000Z");
      const report = buildOperationsReport(
        h.snapshot(),
        "2026-12-20",
        "2026-12-23",
      );
      expect(report.metrics.yarnIssuedGrams).toBe(100 * input.lines.length);
      expect(report.metrics.yarnReceivedGrams).toBe(100 * input.lines.length);
      expect(report.metrics.productionPairs).toBe(0);
      expect(
        buildMaterialsRequestHistory(h.snapshot(), {
          requestId: h.request.id,
        }).at(-1)!.lines,
      ).toHaveLength(input.lines.length + input.materials.length);
    },
  );

  it("preserves first-send deadline and records independent resend note rather than replaying initial note", () => {
    const h = fixture();
    h.run(
      "yarn.send",
      { notes: "تذكير مستقل" },
      h.request,
      production,
      "2026-12-21T07:00:00.000Z",
    );
    const entries = buildMaterialsRequestHistory(h.snapshot(), {
      requestId: h.request.id,
    });
    expect(entries[1].values).toMatchObject({
      "ملاحظات الطلب والإجراءات": null,
      "ملاحظات إعادة الإرسال والإجراءات": "تذكير مستقل",
      "وقت إعادة الإرسال": "2026-12-21T07:00:00.000Z",
      "موعد التوفير الأساسي — 8 ساعات عمل": "2026-12-21T14:00:00.123Z",
    });
    expect(entries[0].values["ملاحظات إعادة الإرسال والإجراءات"]).toBeNull();
  });

  it("matches linked production identity for timeline filtering and never grants hidden order/customer access", () => {
    const h = threeRounds();
    const visible = visibleState(h.state, warehouse);
    visible.records = visible.records.filter(
      (record) => record.kind !== "production_order",
    );
    const entries = buildMaterialsRequestHistory(visible, {
      orderId: h.order.id,
    });
    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries.every((entry) => entry.order?.orderNumber === h.order.reference),
    ).toBe(true);
    expect(
      buildMaterialsRequestHistory(visible, { orderId: "missing" }),
    ).toEqual([]);
    expect(JSON.stringify(entries)).not.toContain("عميل لا يخص المواد");
    const orphan = { ...visible, records: [], events: h.state.events };
    expect(buildMaterialsRequestHistory(orphan)).toEqual([]);
    expect(
      buildProductionOrderTimeline(
        { ...visible, movements: [] },
        { orderId: h.order.id },
      ).filter((entry) => entry.action.startsWith("yarn.")).length,
    ).toBeGreaterThan(0);
  });

  it("keeps disabled operational totals and ledger unchanged, deletes unexecuted rows only with full signed audit", () => {
    const h = threeRounds();
    const before = buildOperationsReport(
      h.snapshot(),
      "2026-12-20",
      "2026-12-23",
    );
    h.run(
      "record.disable",
      { reason: "تعطيل مع حفظ الآثار" },
      h.request,
      admin,
      "2026-12-23T08:00:00.000Z",
    );
    const after = buildOperationsReport(
      h.snapshot(),
      "2026-12-20",
      "2026-12-23",
    );
    expect(after.metrics).toEqual(before.metrics);
    expect(
      section(h.snapshot()).rows.some(
        (row) => row.values["الحالة الإدارية الحالية"] === "معطل",
      ),
    ).toBe(true);
    const d = fixture();
    d.run(
      "record.delete",
      { reason: "حذف غير منفذ" },
      d.request,
      admin,
      "2026-12-23T08:00:00.000Z",
    );
    const deleted = buildOperationsReport(
      d.snapshot(),
      "2026-12-20",
      "2026-12-23",
    );
    expect(deleted.sections.find((s) => s.id === "yarn")!.rows).toEqual([]);
    expect(
      deleted.signedDocuments.some(
        (source) => source.action === "record.delete",
      ),
    ).toBe(true);
    expect(d.state.movements).toEqual([]);
  });
});

describe("safe legacy and incomplete material snapshots", () => {
  it("does not fabricate received v2 quantities or leak raw commands/customer from snapshots", () => {
    const h = fixture();
    h.ready();
    h.issue(40, [3, 2, 1, 1], "2026-12-21T08:10:00.000Z");
    h.receive("2026-12-21T08:20:00.000Z");
    const event = h.state.events.find(
      (e) => e.recordId === h.request.id && e.action === "yarn.receive",
    )!;
    delete event.snapshot.lines[0].receivedGrams;
    event.snapshot._command = { secret: "private-command" };
    event.snapshot._adminLifecycleBefore = { secret: "private-before" };
    event.snapshot.customer = { name: "private-customer" };
    const entry = buildMaterialsRequestHistory(h.snapshot(), {
      requestId: h.request.id,
    }).at(-1)!;
    expect(entry.lines[0]).toMatchObject({ received: null, receiveDelta: 0 });
    const html = renderOperationsReportHtml(
      buildOperationsReport(h.snapshot(), "2026-12-20", "2026-12-23"),
    );
    for (const secret of [
      "private-command",
      "private-before",
      "private-customer",
      "_command",
      "_adminLifecycleBefore",
    ])
      expect(html).not.toContain(secret);
  });

  it("deduplicates repeated event IDs and preserves legacy ACK fallback independently of v2", () => {
    const h = threeRounds();
    const expected = buildOperationsReport(
      h.snapshot(),
      "2026-12-20",
      "2026-12-23",
    ).metrics;
    h.state.events.push(...h.state.events.map((event) => ({ ...event })));
    expect(
      buildOperationsReport(h.snapshot(), "2026-12-20", "2026-12-23").metrics,
    ).toEqual(expected);
    const record: OpRecord = {
      ...h.request,
      id: "legacy",
      data: { lines: [{ ...yarn, issuedGrams: 70 }] },
    };
    const state: OpState = {
      revision: 1,
      records: [record],
      movements: [],
      events: [20, 50, 70].flatMap((issued, index) =>
        ["issue", "receive"].map((action) => ({
          id: `old-${index}-${action}`,
          key: `old-${index}-${action}`,
          recordId: record.id,
          recordKind: record.kind,
          action: `yarn.${action}`,
          at: `2026-12-${20 + index}T${action === "issue" ? "08" : "09"}:00:00Z`,
          actorId: 3,
          actorName: "مسؤول قديم",
          version: index * 2 + (action === "issue" ? 1 : 2),
          snapshot: { lines: [{ ...yarn, issuedGrams: issued }] },
          signature,
        })),
      ),
    };
    expect(
      buildOperationsReport(state, "2026-12-21", "2026-12-22").metrics,
    ).toMatchObject({
      yarnIssuedGrams: 50,
      yarnReceivedGrams: 50,
      yarnDeficitGrams: 30,
    });
  });

  it("old purchase uses actual preparation/creation, not update, with unknown preparer when absent", () => {
    const h = fixture();
    const old: OpRecord = {
      ...h.request,
      id: "old-purchase",
      kind: "purchase_request",
      createdAt: "2026-12-20T09:00:00Z",
      updatedAt: "2026-12-21T10:00:00Z",
      data: {
        lines: [{ ...yarn, missingGrams: 15 }],
        materials: [{ ...raws[1], missingQuantity: 3 }],
      },
    };
    const state = { ...EMPTY_OP_STATE(), records: [old] };
    expect(section(state, "2026-12-21", "2026-12-21").rows).toEqual([]);
    const rows = section(state, "2026-12-20", "2026-12-20").rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].values["المسؤول"]).toBe("المُعد غير مسجل");
    expect(rows[0].values["وقت إعداد نموذج النواقص"]).toBeNull();
  });

  it("deadline state refers only to snapshot server time and safe signatures never execute SVG, URLs or HTML", () => {
    expect(materialsDeadlineLabel(promise)).toContain("دون وقت الخادم");
    expect(materialsDeadlineLabel(promise, "2026-12-25T00:00:00Z")).toContain(
      "متأخر حسب لقطة الخادم",
    );
    expect(materialsDeadlineLabel(promise, "2026-12-20T00:00:00Z")).toContain(
      "ضمن الموعد حسب لقطة الخادم",
    );
    expect(materialsDeadlineLabel("invalid")).toBeNull();
    for (const unsafe of [
      "https://evil.example/sign.png",
      '<img onerror="bad">',
      "data:image/svg+xml;base64,PHN2Zz4=",
    ])
      expect(orderSignatureHtml(unsafe)).toBe("موثق");
    expect(orderSignatureHtml(signature)).toContain("<img");
    expect(
      materialsLineValues(
        { ...raws[3], receivedQuantity: 0, issuedQuantity: 0 },
        "materials",
      ),
    ).toMatchObject({
      الوحدة: "متر",
      "المطلوب بوحدة البند": 4,
      "المصروف التراكمي بوحدة البند": 0,
    });
    expect(
      materialsWorkflowValues(
        { warehouseNotes: "رد", receiptNotes: "استلام" },
        "yarn.issue",
      )["ملاحظات استلام الإنتاج والإجراءات"],
    ).toBeNull();
  });
});

describe("material fixed-point reporting", () => {
  it("keeps 0.1 + 0.2 exact and never merges custom raw gm into thread totals", () => {
    const h = fixture({
      lines: [{ ...yarn, grams: 0.3 }],
      materials: [{ ...raws[0], quantity: 0.3, unit: "أخرى", otherUnit: "جم" }],
    });
    h.ready();
    h.issue(0.1, [0.1], "2026-12-21T08:00:00.000Z");
    h.receive("2026-12-21T08:05:00.000Z");
    h.issue(0.2, [0.2], "2026-12-22T08:00:00.000Z", "full");
    h.receive("2026-12-22T08:05:00.000Z");
    const history = buildMaterialsRequestHistory(h.snapshot(), {
      requestId: h.request.id,
    });
    expect(
      history
        .filter((entry) => entry.action === "yarn.issue")
        .map((entry) => entry.lines[0].issueDelta),
    ).toEqual([0.1, 0.2]);
    expect(
      history
        .filter((entry) => entry.action === "yarn.receive")
        .map((entry) => entry.lines[0].receiveDelta),
    ).toEqual([0.1, 0.2]);
    const report = buildOperationsReport(
      h.snapshot(),
      "2026-12-20",
      "2026-12-23",
    );
    expect(report.metrics).toMatchObject({
      yarnIssuedGrams: 0.3,
      yarnReceivedGrams: 0.3,
      yarnDeficitGrams: 0,
    });
    expect(report.sections.find((s) => s.id === "yarn")!.totals).toMatchObject({
      "المصروف (جم)": 0.3,
      "المستلم (جم)": 0.3,
      "المواد الخام المصروفة (جم)": 0.3,
      "المواد الخام المستلمة (جم)": 0.3,
    });
    expect(
      section(h.snapshot(), "2026-12-22", "2026-12-22").rows.find(
        (row) =>
          row.sources[0].recordId === h.request.id &&
          row.values["رمز الإجراء"] === "yarn.issue",
      )!.values["الصرف الفعلي بوحدة البند"],
    ).toBe(0.2);
  });
});

describe("immutable yarn.consume reporting contract", () => {
  function consumptionFixture() {
    const state = EMPTY_OP_STATE();
    const record: OpRecord = {
      id: "custody",
      kind: "yarn_request",
      reference: "YARN-001",
      status: "received",
      version: 9,
      ownerId: 2,
      assigneeId: 2,
      createdAt: "2026-12-01T08:00:00Z",
      updatedAt: "2030-01-01T08:00:00Z",
      data: {
        productionConsumedGrams: 999,
        productionRemainingGrams: -999,
        lines: [{ receivedGrams: 9999 }],
      },
    };
    const identity = {
      productionOrderId: "order",
      orderNumber: "PO-001",
      orderDate: "2026-11-01T08:00:00Z",
      name: "منتج العهدة",
      size: "M",
      color: "أزرق",
      colorNumber: "001",
      pairs: 24,
    };
    state.records.push(record);
    const add = (id: string, action: string, day: number, data: OpData) =>
      state.events.push({
        id,
        key: id,
        recordId: record.id,
        recordKind: record.kind,
        action,
        at: `2026-12-${day}T08:00:00Z`,
        actorId: 2,
        actorName: `مدير ${id}`,
        version: state.events.length + 1,
        signature,
        snapshot: {
          ...identity,
          materialsWorkflowVersion: 2,
          lines: [
            { name: "قطن", grams: 500, issuedGrams: 500, receivedGrams: 500 },
          ],
          materials: [
            {
              name: "مادة جم",
              quantity: 10000,
              unit: "أخرى",
              otherUnit: "جم",
              issuedQuantity: 10000,
              receivedQuantity: 10000,
            },
          ],
          receiptNotes: "لا تعرض استلامًا قديمًا بدل الخصم",
          customer: { name: "عميل سري لا يخص التقرير" },
          ...data,
        },
      });
    add("received", "yarn.receive", 20, {});
    add("used-before", "yarn.consume", 20, {
      batchId: "batch-1",
      previousBatchConsumedGrams: 0,
      batchConsumedGrams: 125,
      deltaGrams: 125,
      receivedGrams: 500,
      consumedGrams: 125,
      remainingGrams: 375,
    });
    add("used-now", "yarn.consume", 21, {
      batchId: "batch-2",
      previousBatchConsumedGrams: 0,
      batchConsumedGrams: 130,
      deltaGrams: 130,
      receivedGrams: 500,
      consumedGrams: 255,
      remainingGrams: 245,
    });
    add("edited", "yarn.consume", 21, {
      batchId: "batch-2",
      previousBatchConsumedGrams: 130,
      batchConsumedGrams: 110,
      deltaGrams: -20,
      receivedGrams: 500,
      consumedGrams: 235,
      remainingGrams: 265,
    });
    add("future", "yarn.consume", 22, {
      batchId: "batch-3",
      deltaGrams: 40,
      receivedGrams: 500,
      consumedGrams: 275,
      remainingGrams: 225,
    });
    return state;
  }

  it("has one gram-only row per event, keeps signed edits and opening balance; does not reissue, ACK or count production", () => {
    const state = consumptionFixture(),
      before = structuredClone(state);
    state.events.push({ ...state.events[2] });
    const history = buildMaterialsRequestHistory(state);
    const consume = history.filter((entry) => entry.action === "yarn.consume");
    expect(consume).toHaveLength(4);
    expect(consume.every((entry) => entry.lines.length === 0)).toBe(true);
    expect(consume[2].values).toMatchObject({
      "دلتا خصم العهدة (جم)": -20,
      "المتبقي من العهدة (جم)": 265,
      "ملاحظات استلام الإنتاج والإجراءات": null,
    });
    const report = buildOperationsReport(state, "2026-12-21", "2026-12-21");
    const yarn = report.sections.find((section) => section.id === "yarn")!;
    expect(yarn.rows).toHaveLength(2);
    expect(yarn.rows.map((row) => row.values["دلتا خصم العهدة (جم)"])).toEqual([
      130, -20,
    ]);
    expect(yarn.rows[0].values).toMatchObject({
      "رصيد العهدة قبل الفترة (جم)": 375,
      "المستهلك قبل الفترة (جم)": 125,
      المنتج: "منتج العهدة",
      المقاس: "M",
      "اسم اللون": "أزرق",
      الوحدة: "جم",
    });
    expect(yarn.totals).toMatchObject({
      "دلتا خصم العهدة خلال الفترة (جم)": 110,
      "رصيد العهد قبل الفترة (جم)": 375,
      "رصيد العهد حتى نهاية الفترة (جم)": 265,
      "المصروف (جم)": 0,
      "المستلم (جم)": 0,
    });
    expect(report.metrics).toMatchObject({
      productionPairs: 0,
      yarnUsedGrams: 0,
      yarnIssuedGrams: 0,
      yarnReceivedGrams: 0,
      stockInPairs: 0,
      invoiceAmount: 0,
    });
    const html = renderOperationsReportHtml(report, "yarn");
    for (const text of [
      "دلتا خصم العهدة",
      "-20",
      "265",
      "مدير edited",
      signature,
    ])
      expect(html).toContain(text);
    for (const secret of [
      "مدير future",
      "9999",
      "10000",
      "عميل سري",
      "لا تعرض استلامًا قديمًا",
    ])
      expect(html).not.toContain(secret);
    expect(
      buildProductionOrderTimeline(state)
        .filter((entry) => entry.action === "yarn.consume")
        .map((entry) => entry.batchId),
    ).toEqual(["batch-1", "batch-2", "batch-2", "batch-3"]);
    expect(state.records).toEqual(before.records);
    expect(state.movements).toEqual([]);
  });

  it("does not fabricate a historical zero consumption, infer it from current cache or use updatedAt", () => {
    const state = consumptionFixture();
    state.events = state.events.slice(0, 1);
    const report = buildOperationsReport(state, "2026-12-20", "2026-12-20");
    expect(
      report.sections.find((section) => section.id === "yarn")!.totals[
        "رصيد العهد حتى نهاية الفترة (جم)"
      ],
    ).toBeNull();
    expect(
      buildOperationsReport(state, "2030-01-01", "2030-01-01").sections.find(
        (section) => section.id === "yarn",
      )!.rows,
    ).toEqual([]);
    state.records = [];
    expect(buildMaterialsRequestHistory(state)).toEqual([]);
  });

  it("keeps unknown fields unknown and a historical negative remaining balance unclamped", () => {
    const state = consumptionFixture();
    state.events = [state.events[1]];
    delete state.events[0].snapshot.deltaGrams;
    state.events[0].snapshot.remainingGrams = -4;
    const entries = buildMaterialsRequestHistory(state);
    expect(entries[0].values["دلتا خصم العهدة (جم)"]).toBeNull();
    expect(entries[0].values["المتبقي من العهدة (جم)"]).toBe(-4);
    expect(
      buildOperationsReport(state, "2026-12-20", "2026-12-20").sections.find(
        (section) => section.id === "yarn",
      )!.totals["رصيد العهد حتى نهاية الفترة (جم)"],
    ).toBe(-4);
  });
});
