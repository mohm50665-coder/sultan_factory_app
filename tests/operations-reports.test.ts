import { describe, expect, it } from "vitest";
import { applyCommand, visibleState } from "../shared/operations-engine";
import {
  EMPTY_OP_STATE,
  type OpData,
  type OpEvent,
  type OpMovement,
  type OpRecord,
  type OpState,
  type RecordKind,
} from "../shared/operations-model";
import {
  buildOperationsReport,
  calculateGoalProgress,
  operationsBusinessDate,
  operationsPeriod,
  renderOperationsReportHtml,
} from "../shared/operations-reports";

function record(
  kind: RecordKind,
  id: string,
  data: OpData = {},
  overrides: Partial<OpRecord> = {},
): OpRecord {
  return {
    kind,
    id,
    data,
    reference: `مرجع-${id}`,
    status: "active",
    ownerId: 1,
    assigneeId: null,
    version: 1,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-12-15T08:00:00Z",
    ...overrides,
  };
}
function event(
  r: OpRecord,
  id: string,
  action: string,
  at: string,
  snapshot: OpData = {},
  actorId = 1,
  version = 1,
): OpEvent {
  return {
    id,
    key: id,
    action,
    at,
    snapshot,
    actorId,
    actorName: `موظف ${actorId}`,
    recordId: r.id,
    recordKind: r.kind,
    version,
    signature: "data:image/png;base64,YQ==",
  };
}
function movement(
  id: string,
  at: string,
  pairs: number,
  type: OpMovement["type"],
  recordId = "stock",
): OpMovement {
  return {
    id,
    key: id,
    at,
    pairs,
    type,
    recordId,
    batchId: "b29",
    barcode: "barcode",
    name: "رياضي",
    size: "42",
    color: "أبيض",
    grade: "first",
    actorId: 1,
  };
}
function machines(): OpState {
  return {
    revision: 1,
    events: [],
    movements: [],
    records: [
      record("machine", "m1", { name: "ماكينة ١" }),
      record("machine", "m2", { name: "ماكينة ٢" }),
      record("shift", "s1", { name: "صباحية" }),
      record("shift", "s2", { name: "مسائية" }),
      record(
        "batch",
        "b29",
        {
          machineId: "m1",
          shiftId: "s1",
          name: "رياضي",
          size: "42",
          color: "أبيض",
          firstPairs: 25,
          secondPairs: 4,
          endedAt: "2026-12-15T08:00:00Z",
        },
        { status: "finished" },
      ),
    ],
  };
}
const day = "2026-12-15";
const signature = "data:image/png;base64,YQ==";
function correctionFixture(
  kind: "invoice" | "return" | "collection",
  originalDay = "2026-12-10",
) {
  const state = EMPTY_OP_STATE();
  const identity = {
    barcode: "barcode",
    name: "رياضي",
    size: "42",
    color: "أبيض",
    grade: "first",
  };
  const original = record(
    kind,
    "original",
    {
      ...identity,
      customer: { name: "عميل", phone: "0500000000" },
      invoiceNumber: "original-invoice",
      invoiceDate: originalDay,
      amount: 100,
      pairs: kind === "invoice" ? 5 : 2,
      ...(kind === "invoice"
        ? {
            saleId: "sale",
            salespersonId: 1,
            lines: [{ ...identity, index: 0, pairs: 5 }],
          }
        : {}),
      ...(kind === "collection"
        ? {
            savedAt: `${originalDay}T08:00:00Z`,
            method: "receipt",
            attachments: ["/api/op-files/receipt.pdf"],
          }
        : {}),
    },
    {
      status:
        kind === "invoice"
          ? "issued"
          : kind === "return"
            ? "received"
            : "collected",
      createdAt: `${originalDay}T08:00:00Z`,
    },
  );
  state.records.push(original);
  state.movements.push(
    movement("opening", "2026-12-01T08:00:00Z", 20, "in", "opening-stock"),
  );
  const action =
    kind === "invoice"
      ? "sales.deliver"
      : kind === "return"
        ? "return.receive"
        : "collection.save";
  state.events.push(
    event(
      original,
      "original-event",
      action,
      `${originalDay}T08:00:00Z`,
      original.data,
    ),
  );
  if (kind === "invoice") {
    state.records.push(
      record(
        "sales_order",
        "sale",
        {
          customer: original.data.customer,
          lines: [{ ...identity, pairs: 5, deliveredPairs: 5 }],
          invoicedAmount: 100,
          shortages: [],
        },
        { status: "delivered" },
      ),
    );
    const m = movement(
      "original-sale",
      `${originalDay}T08:00:00Z`,
      5,
      "sale",
      original.id,
    );
    m.invoiceId = original.id;
    m.salesOrderId = "sale";
    m.salesLineIndex = 0;
    state.movements.push(m);
  } else if (kind === "return") {
    state.movements.push(
      movement(
        "original-return",
        `${originalDay}T08:00:00Z`,
        2,
        "return",
        original.id,
      ),
    );
  }
  return { state, original };
}
function correctFixture(
  kind: "invoice" | "return" | "collection",
  originalDay = "2026-12-10",
  replacement?: OpData,
) {
  const { state, original } = correctionFixture(kind, originalDay);
  const before = structuredClone(state);
  const result = applyCommand(
    state,
    {
      action: "record.correct",
      key: `correct-${kind}`,
      id: original.id,
      version: original.version,
      data: {
        reason: "تصحيح موثق للاختبار المعزول",
        signature,
        ...(replacement ? { mode: "replace", replacement } : {}),
      },
    },
    { id: 9, name: "أدمن التصحيح", role: "admin", isActive: 1 },
    new Date(`${day}T08:00:00Z`),
  );
  return { ...result, input: state, before, original };
}

describe("تقرير العمليات — أرقام فعلية بلا اتصال بقاعدة البيانات", () => {
  it("يعرض 29 زوجًا كدرزنين و5 أزواج وجميع المكائن بما فيها الخاملة دون منتج وهمي", () => {
    const report = buildOperationsReport(machines(), day, day);
    expect(report.sections).toHaveLength(8);
    expect(report.allMachines).toHaveLength(2);
    expect(report.allMachines[0]).toMatchObject({
      machineId: "m1",
      pairs: 29,
      dozens: 2,
      remainderPairs: 5,
      status: "عملت",
      firstPairs: 25,
      secondPairs: 4,
    });
    expect(report.allMachines[1]).toMatchObject({
      machineId: "m2",
      pairs: 0,
      dozens: 0,
      remainderPairs: 0,
      status: "لم تعمل",
      name: "",
      size: "",
      color: "",
    });
    expect(report.metrics).toMatchObject({
      productionPairs: 29,
      workedMachines: 1,
      idleMachines: 1,
      wastePercent: null,
    });
  });
  it("يجمع دفعات نفس المنتج والمقاس واللون والوردية ويفصل المنتجات والورديات", () => {
    const state = machines();
    state.records.push(
      record("batch", "b5", {
        ...state.records.at(-1)!.data,
        firstPairs: 5,
        secondPairs: 0,
      }),
      record("batch", "b6", {
        ...state.records.at(-1)!.data,
        shiftId: "s2",
        firstPairs: 6,
        secondPairs: 0,
      }),
      record("batch", "b7", {
        ...state.records.at(-1)!.data,
        color: "أسود",
        firstPairs: 7,
        secondPairs: 0,
      }),
    );
    const rows = buildOperationsReport(state, day, day).allMachines.filter(
      (m) => m.machineId === "m1",
    );
    expect(rows).toHaveLength(3);
    expect(
      rows.find((r) => r.shiftId === "s1" && r.color === "أبيض")?.pairs,
    ).toBe(34);
    expect(rows.find((r) => r.shiftId === "s2")?.pairs).toBe(6);
    expect(rows.find((r) => r.color === "أسود")?.pairs).toBe(7);
  });
  it("يدعم خمسة منتجات في snapshot دون تكرار إجمالي الهدر", () => {
    const state = machines();
    state.records.at(-1)!.data = {
      ...state.records.at(-1)!.data,
      products: Array.from({ length: 5 }, (_, i) => ({
        name: `منتج ${i}`,
        size: "42",
        color: "أبيض",
        firstPairs: i + 1,
        secondPairs: 0,
      })),
      wasteGrams: 8,
      yarnUsedGrams: 100,
    };
    const report = buildOperationsReport(state, day, day);
    expect(report.allMachines.filter((m) => m.machineId === "m1")).toHaveLength(
      5,
    );
    expect(report.metrics.productionPairs).toBe(15);
    expect(report.metrics.wasteGrams).toBe(8);
    expect(report.metrics.wastePercent).toBe(8);
  });
  it("فلاتر الماكينة والوردية والحالة تغير جميع الأرقام المرتبطة ولا تنسب التجاري للماكينة", () => {
    const state = machines();
    state.records.push(
      record(
        "invoice",
        "i",
        { amount: 999, invoiceDate: day },
        { status: "issued" },
      ),
    );
    const only = buildOperationsReport(state, day, day, {
      machineId: "m1",
      shiftId: "s1",
      machineStatus: "worked",
    });
    expect(only.allMachines).toHaveLength(1);
    expect(only.metrics.productionPairs).toBe(29);
    expect(only.metrics.invoiceAmount).toBe(0);
    const idle = buildOperationsReport(state, day, day, {
      machineStatus: "idle",
    });
    expect(idle.allMachines.map((m) => m.machineId)).toEqual(["m2"]);
    expect(idle.metrics.productionPairs).toBe(0);
    const night = buildOperationsReport(state, day, day, { shiftId: "s2" });
    expect(night.allMachines).toHaveLength(2);
    expect(
      night.allMachines.every((m) => m.status === "لم تعمل" && m.name === ""),
    ).toBe(true);
    expect(
      buildOperationsReport(state, day, day, { machineId: "missing" })
        .allMachines,
    ).toEqual([]);
  });
  it("يختار إنتاج الإنهاء بتوقيت الرياض ويستبعد الإنشاء والبداية وخارج حدود اليوم", () => {
    const state = machines();
    state.records.at(-1)!.data.endedAt = "2026-12-14T21:00:00Z";
    state.records.push(
      record("batch", "before", {
        ...state.records.at(-1)!.data,
        endedAt: "2026-12-14T20:59:59Z",
        firstPairs: 100,
      }),
      record("batch", "after", {
        ...state.records.at(-1)!.data,
        endedAt: "2026-12-15T21:00:00Z",
        firstPairs: 100,
      }),
      record(
        "batch",
        "running",
        {
          machineId: "m2",
          shiftId: "s1",
          firstPairs: 100,
          startedAt: "2026-12-15T04:00:00Z",
        },
        { createdAt: "2026-12-15T04:00:00Z", status: "running" },
      ),
    );
    expect(buildOperationsReport(state, day, day).metrics.productionPairs).toBe(
      29,
    );
    expect(operationsBusinessDate("2026-12-14T21:00:00Z")).toBe(day);
    expect(operationsBusinessDate("2026-12-15T21:00:00Z")).toBe("2026-12-16");
  });
  it("المكائن خارج الإنتاج الفترة لا تزال صفرًا حتى لو لها إنتاج مستقبلي", () => {
    const state = machines();
    state.records.at(-1)!.data.endedAt = "2026-12-16T08:00:00Z";
    expect(
      buildOperationsReport(state, day, day).allMachines.every(
        (m) => m.pairs === 0 && m.name === "",
      ),
    ).toBe(true);
  });
  it.each(["daily", "weekly", "monthly", "custom"] as const)(
    "فترة %s حسابية وطباعة متطابقة دون صف خارجها",
    (period) => {
      const now = new Date("2026-12-15T08:00:00Z");
      const range = operationsPeriod(period, now, {
        from: "2026-12-10",
        to: "2026-12-12",
      });
      const state = machines();
      state.records.at(-1)!.data.endedAt = `${range.from}T08:00:00Z`;
      state.records.push(
        record("batch", "outside", {
          ...state.records.at(-1)!.data,
          name: "خارج الفترة",
          endedAt: "2026-11-30T08:00:00Z",
          firstPairs: 100,
        }),
      );
      const report = buildOperationsReport(state, range.from, range.to);
      const html = renderOperationsReportHtml(report);
      expect(report.metrics.productionPairs).toBe(29);
      expect(html).toContain(range.from);
      expect(html).toContain(range.to);
      expect(html).toContain("مرجع-b29");
      expect(html).not.toContain("خارج الفترة");
      expect(html).toContain("ماكينة ٢");
      if (period === "daily") expect(range).toEqual({ from: day, to: day });
      if (period === "weekly")
        expect(range).toEqual({ from: "2026-12-09", to: day });
      if (period === "monthly")
        expect(range).toEqual({ from: "2026-12-01", to: day });
    },
  );
  it("يفصل مبلغ فاتورة بتاريخها وحركة بيع بتاريخ at والتحصيل بتاريخ الحفظ لا التحديث", () => {
    const state = machines();
    state.records.push(
      record(
        "invoice",
        "i-in",
        { invoiceDate: day, amount: 100 },
        { status: "issued", createdAt: "2026-12-16T08:00:00Z" },
      ),
      record(
        "invoice",
        "i-out",
        { invoiceDate: "2026-12-14", amount: 900 },
        { status: "issued", createdAt: "2026-12-15T08:00:00Z" },
      ),
      record(
        "invoice",
        "i-draft",
        { invoiceDate: day, amount: 900 },
        { status: "draft" },
      ),
      record(
        "collection",
        "c-in",
        { amount: 40 },
        { status: "collected", createdAt: "2026-12-14T21:00:00Z" },
      ),
      record(
        "collection",
        "c-out",
        { amount: 800 },
        {
          status: "collected",
          createdAt: "2026-12-14T08:00:00Z",
          updatedAt: "2026-12-15T08:00:00Z",
        },
      ),
    );
    state.movements.push(
      movement("sale", "2026-12-16T08:00:00Z", 8, "sale", "i-in"),
    );
    const report = buildOperationsReport(state, day, day);
    expect(report.metrics).toMatchObject({
      invoiceAmount: 100,
      soldPairs: 0,
      collectionAmount: 40,
    });
    expect(
      report.sections.find((s) => s.id === "commercial")?.rows.map((r) => r.id),
    ).toEqual(["i-in", "c-in"]);
  });
  it("المرتجع يُخصم فقط بعد الاستلام النهائي وبتاريخ فاتورته لا إنشائه أو حركة الاستلام", () => {
    const state = machines();
    state.records.push(
      record(
        "invoice",
        "i",
        { invoiceDate: day, amount: 100 },
        { status: "issued" },
      ),
      record(
        "return",
        "r",
        { invoiceDate: day, amount: 20, pairs: 3 },
        { status: "received", createdAt: "2026-12-01T08:00:00Z" },
      ),
      record(
        "return",
        "rejected",
        { invoiceDate: day, amount: 50 },
        { status: "rejected" },
      ),
      record(
        "return",
        "sent",
        { invoiceDate: day, amount: 50 },
        { status: "sent" },
      ),
      record(
        "return",
        "old",
        { invoiceDate: "2026-12-14", amount: 50 },
        { status: "received" },
      ),
    );
    state.movements.push(
      movement("return-m", "2026-12-16T08:00:00Z", 3, "return", "r"),
    );
    const report = buildOperationsReport(state, day, day);
    expect(report.metrics.returnAmount).toBe(20);
    expect(report.metrics.netSalesAmount).toBe(80);
    expect(report.metrics.returnedPairs).toBe(0);
  });
  it("المخزون افتتاحي وختامي من دفتر الحركات لا الرصيد الحاضر أو حركة مستقبلية", () => {
    const state = machines();
    state.movements.push(
      movement("open-in", "2026-12-01T08:00:00Z", 100, "in"),
      movement("open-sale", "2026-12-14T08:00:00Z", 20, "sale"),
      movement("in", "2026-12-14T21:00:00Z", 10, "in"),
      movement("sale", "2026-12-15T08:00:00Z", 15, "sale"),
      movement("return", "2026-12-15T20:59:59Z", 2, "return"),
      movement("future", "2026-12-15T21:00:00Z", 1000, "in"),
    );
    const report = buildOperationsReport(state, day, day);
    expect(report.metrics).toMatchObject({
      openingStockPairs: 80,
      closingStockPairs: 77,
      stockInPairs: 10,
      soldPairs: 15,
      returnedPairs: 2,
    });
    expect(
      report.metricCards
        .find((m) => m.id === "closingStockPairs")!
        .sources.map((s) => s.movementId),
    ).not.toContain("future");
  });
  it("مصدر التحويل للمخزون يحمل توقيع وإصدار ومنفذ الحدث المنشئ لا آخر حدث للسجل", () => {
    const state = machines();
    const storage = record("stage", "storage", {
      batchId: "b29",
      stage: "storage",
    });
    state.records.push(storage);
    const transfer = movement(
      "transfer",
      `${day}T08:00:00Z`,
      29,
      "in",
      storage.id,
    );
    transfer.key = "transfer-command#movement-1";
    transfer.actorId = 9;
    state.movements.push(transfer);
    const effect = event(
      storage,
      "transfer-event",
      "stock.transfer",
      transfer.at,
      {},
      9,
      4,
    );
    effect.key = "transfer-command";
    state.events.push(
      event(storage, "receive", "stage.receive", transfer.at, {}, 9, 3),
      effect,
      event(
        storage,
        "later-transfer",
        "stock.transfer",
        `${day}T09:00:00Z`,
        {},
        9,
        5,
      ),
      event(storage, "reprint", "label.print", `${day}T10:00:00Z`, {}, 9, 6),
    );
    const report = buildOperationsReport(state, day, day);
    const ref = report.metricCards.find((m) => m.id === "closingStockPairs")!
      .sources[0];
    expect(ref).toMatchObject({
      recordId: storage.id,
      movementId: transfer.id,
      eventId: effect.id,
      signature: effect.signature,
      version: 4,
      actorId: 9,
      date: day,
    });
    expect(renderOperationsReportHtml(report, "stock")).toContain(
      "حدث transfer-event",
    );
  });
  it("أحداث حركة البيع والمرتجع تُطابق الأمر والوقت ولا تستعير توقيع إجراء آخر", () => {
    const state = EMPTY_OP_STATE();
    const sale = record("sales_order", "sale");
    const returned = record("return", "return", {}, { status: "received" });
    state.records.push(sale, returned);
    const saleMove = movement(
      "sale-move",
      `${day}T08:00:00Z`,
      5,
      "sale",
      sale.id,
    );
    saleMove.key = "sale-command#movement-1";
    const returnMove = movement(
      "return-move",
      `${day}T09:00:00Z`,
      2,
      "return",
      returned.id,
    );
    returnMove.key = "return-command#movement-2";
    const saleEvent = event(
      sale,
      "sale-effect",
      "sales.deliver",
      saleMove.at,
      {},
      1,
      7,
    );
    saleEvent.key = "sale-command";
    const returnEvent = event(
      returned,
      "return-effect",
      "return.receive",
      returnMove.at,
      {},
      1,
      8,
    );
    returnEvent.key = "return-command";
    state.movements.push(saleMove, returnMove);
    state.events.push(
      event(sale, "different-command", "sales.deliver", saleMove.at, {}, 1, 6),
      saleEvent,
      returnEvent,
    );
    const refs = buildOperationsReport(state, day, day).sections.find(
      (s) => s.id === "stock",
    )!.rows[0].sources;
    expect(refs.map((s) => s.eventId)).toEqual([
      "sale-effect",
      "return-effect",
    ]);
    expect(refs.map((s) => s.version)).toEqual([7, 8]);
    state.events = [event(sale, "wrong-action", "sales.approve", saleMove.at)];
    const unmatched = buildOperationsReport(state, day, day).metricCards.find(
      (m) => m.id === "closingStockPairs",
    )!.sources;
    expect(unmatched.every((s) => !s.eventId && !s.signature)).toBe(true);
    state.events = [event(sale, "wrong-key", "sales.deliver", saleMove.at)];
    const wrongKey = buildOperationsReport(state, day, day).metricCards.find(
      (m) => m.id === "closingStockPairs",
    )!.sources;
    expect(wrongKey.every((s) => !s.eventId && !s.signature)).toBe(true);
  });
  it("صلاحية رؤية المخزون للمبيعات لا تكشف السجل أو التوقيع أو المسؤول المحجوب", () => {
    const state = EMPTY_OP_STATE();
    const storage = record("stage", "private-storage", {
      stage: "storage",
      secret: "تفاصيل خاصة",
    });
    state.records.push(storage);
    state.movements.push(
      movement("redacted-move", `${day}T08:00:00Z`, 29, "in", storage.id),
    );
    state.events.push(
      event(storage, "private-event", "stock.transfer", `${day}T08:00:00Z`),
    );
    const authorized = visibleState(state, {
      id: 4,
      name: "مندوب",
      role: "user",
      department: "sales",
      isActive: 1,
    });
    expect(authorized.records).toEqual([]);
    expect(authorized.events).toEqual([]);
    const report = buildOperationsReport(authorized, day, day);
    expect(report.metrics.closingStockPairs).toBe(29);
    const ref = report.metricCards.find((m) => m.id === "closingStockPairs")!
      .sources[0];
    expect(ref).toMatchObject({
      recordId: "",
      actorId: 0,
      movementId: "redacted-move",
      kind: "movement",
    });
    expect(ref.signature).toBeUndefined();
    expect(ref.eventId).toBeUndefined();
    expect(ref.version).toBeUndefined();
    const html = renderOperationsReportHtml(report);
    expect(html).not.toContain("private-storage");
    expect(html).not.toContain("private-event");
    expect(html).not.toContain("تفاصيل خاصة");
  });
  it("الخيوط صرف واستلام جزئيان من فروق الصور التراكمية وليس الرصيد الحالي", () => {
    const state = machines();
    const yarn = record("yarn_request", "y", {
      lines: [{ name: "قطن", grams: 100, issuedGrams: 100 }],
      receivedGrams: 100,
    });
    state.records.push(yarn);
    const data = (issuedGrams: number) => ({
      lines: [
        { name: "قطن", number: "1", color: "أبيض", grams: 100, issuedGrams },
      ],
    });
    state.events.push(
      event(
        yarn,
        "issue-before",
        "yarn.issue",
        "2026-12-14T08:00:00Z",
        data(20),
      ),
      event(
        yarn,
        "receive-before",
        "yarn.receive",
        "2026-12-14T09:00:00Z",
        data(20),
      ),
      event(yarn, "issue-1", "yarn.issue", "2026-12-15T08:00:00Z", data(50)),
      event(
        yarn,
        "receive-1",
        "yarn.receive",
        "2026-12-15T09:00:00Z",
        data(50),
      ),
      event(yarn, "issue-2", "yarn.issue", "2026-12-15T10:00:00Z", data(70)),
      event(
        yarn,
        "receive-2",
        "yarn.receive",
        "2026-12-15T11:00:00Z",
        data(70),
      ),
      event(yarn, "future", "yarn.issue", "2026-12-16T08:00:00Z", data(100)),
    );
    const report = buildOperationsReport(state, day, day);
    expect(report.metrics).toMatchObject({
      yarnIssuedGrams: 50,
      yarnReceivedGrams: 50,
      yarnDeficitGrams: 30,
    });
    expect(report.sections.find((s) => s.id === "yarn")?.rows).toHaveLength(4);
    expect(report.signedDocuments.map((s) => s.eventId)).toEqual([
      "issue-1",
      "receive-1",
      "issue-2",
      "receive-2",
    ]);
  });
  it("المراحل تعتمد الاستلام والتسليم الفعلي وصور كل حدث لا قيمة المستند النهائي", () => {
    const state = machines();
    const stage = record("stage", "st", {
      batchId: "b29",
      stage: "rosso",
      firstPairs: 100,
      deliveredFirstPairs: 100,
      damagedPairs: 10,
    });
    state.records.push(stage);
    state.events.push(
      event(stage, "receive", "stage.receive", "2026-12-14T20:59:59Z", {
        stage: "rosso",
        receivedAt: "2026-12-14T21:00:00Z",
        firstPairs: 29,
        secondPairs: 0,
        remainingFirstPairs: 29,
      }),
      event(stage, "deliver-1", "stage.deliver", "2026-12-15T08:00:00Z", {
        stage: "rosso",
        deliveredAt: "2026-12-15T08:00:00Z",
        deliveredFirstPairs: 10,
        deliveredSecondPairs: 0,
        damagedPairs: 1,
        convertedPairs: 2,
        remainingFirstPairs: 16,
        remainingSecondPairs: 2,
      }),
      event(stage, "deliver-2", "stage.deliver", "2026-12-15T09:00:00Z", {
        stage: "rosso",
        deliveredAt: "2026-12-15T09:00:00Z",
        deliveredFirstPairs: 15,
        deliveredSecondPairs: 2,
        damagedPairs: 3,
        convertedPairs: 2,
        remainingFirstPairs: 9,
        remainingSecondPairs: 0,
      }),
      event(stage, "future", "stage.deliver", "2026-12-16T08:00:00Z", {
        deliveredFirstPairs: 100,
        damagedPairs: 10,
      }),
    );
    const report = buildOperationsReport(state, day, day);
    expect(report.metrics).toMatchObject({
      stageReceivedPairs: 29,
      stageDeliveredPairs: 17,
      damagedPairs: 3,
      convertedPairs: 2,
    });
    expect(report.sections.find((s) => s.id === "stages")?.rows).toHaveLength(
      3,
    );
    expect(
      report.metricCards
        .find((m) => m.id === "stageDeliveredPairs")
        ?.sources.map((s) => s.eventId),
    ).toEqual(["receive", "deliver-1", "deliver-2"]);
  });
  it("فروق تسليم ما قبل الفترة لا تضاف مرة أخرى داخلها", () => {
    const state = machines();
    const stage = record("stage", "st", { batchId: "b29", stage: "rosso" });
    state.records.push(stage);
    state.events.push(
      event(stage, "before", "stage.deliver", "2026-12-14T08:00:00Z", {
        deliveredFirstPairs: 10,
        damagedPairs: 2,
      }),
      event(stage, "in", "stage.deliver", "2026-12-15T08:00:00Z", {
        deliveredFirstPairs: 15,
        damagedPairs: 3,
      }),
    );
    expect(buildOperationsReport(state, day, day).metrics).toMatchObject({
      stageDeliveredPairs: 5,
      damagedPairs: 1,
    });
  });
  it("الصفر ليس خطأ تحميل، المقام المفقود null، والفترة غير الصالحة خطأ واضح", () => {
    const report = buildOperationsReport(EMPTY_OP_STATE(), day, day);
    expect(report.allMachines).toEqual([]);
    expect(report.sections.every((s) => !s.rows.length)).toBe(true);
    expect(report.metrics.productionPairs).toBe(0);
    expect(report.metrics.wastePercent).toBeNull();
    expect(() => buildOperationsReport(machines(), "2026-12-16", day)).toThrow(
      /فترة صحيحة/,
    );
    expect(() =>
      buildOperationsReport(machines(), "2026-02-30", day),
    ).toThrow();
    expect(operationsBusinessDate("bad")).toBeNull();
    expect(operationsBusinessDate("2026-02-30")).toBeNull();
  });
  it("محرك التقرير لا يعدل حالة الإدخال", () => {
    const state = machines();
    const before = structuredClone(state);
    buildOperationsReport(state, day, day, { machineId: "m1" });
    expect(state).toEqual(before);
  });
  it("تقرير الأهداف لا يسرب متحققًا قبل تاريخ من ولا يختلق مستهدفًا نسبيًا", () => {
    const state = machines();
    const b = state.records.at(-1)!;
    b.data.planId = "goal";
    state.records.push(
      record("goal", "goal", {
        goalType: "production",
        target: 100,
        startDate: "2026-12-01",
        endDate: day,
        assigneeId: 1,
      }),
      record("batch", "old", {
        ...b.data,
        endedAt: "2026-12-10T08:00:00Z",
        firstPairs: 100,
      }),
    );
    const report = buildOperationsReport(state, day, day);
    const goal = report.sections
      .find((s) => s.id === "plansQuality")!
      .rows.find((r) => r.id === "goal")!;
    expect(goal.values["المتحقق بفترة التقرير"]).toBe(29);
    expect(goal.values["المستهدف الأصلي"]).toBe(100);
    expect(goal.values["النسبة %"]).toBeNull();
    expect(goal.sources.map((s) => s.recordId)).not.toContain("old");
    expect(renderOperationsReportHtml(report)).not.toContain("مرجع-old");
  });
  it("مؤشر مبلغ الفاتورة يحافظ على مرجع الحدث الموقع رغم اختلاف تاريخ الإنشاء عن تاريخ الفاتورة", () => {
    const state = machines();
    const invoice = record(
      "invoice",
      "invoice",
      { invoiceDate: day, amount: 75 },
      { status: "issued" },
    );
    state.records.push(invoice);
    state.events.push(
      event(
        invoice,
        "invoice-event",
        "sales.deliver",
        "2026-12-16T08:00:00Z",
        invoice.data,
        9,
        1,
      ),
    );
    const report = buildOperationsReport(state, day, day);
    const ref = report.metricCards.find((m) => m.id === "netSalesAmount")!
      .sources[0];
    expect(ref).toMatchObject({
      date: day,
      eventId: "invoice-event",
      actorId: 9,
      version: 1,
    });
    expect(ref.signature).toBeTruthy();
    expect(report.metrics.invoiceAmount).toBe(75);
  });
  it("طباعة حقيقية تشمل جميع صفوف المكائن والمرشحات والإجماليات وتمنع حقن HTML", () => {
    const state = machines();
    state.records[0].data.name = '<script>alert("x")</script>';
    state.records.push(
      ...Array.from({ length: 40 }, (_, i) =>
        record("machine", `idle-${i}`, { name: `ماكينة خالية ${i}` }),
      ),
    );
    const report = buildOperationsReport(state, day, day);
    const html = renderOperationsReportHtml(report);
    expect(report.allMachines).toHaveLength(42);
    expect(html).toContain("ماكينة خالية 39");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("الماكينة:");
    expect(html).toContain("الوردية:");
    expect(html).toContain("المجموع (زوج): 29");
    const filtered = buildOperationsReport(machines(), day, day, {
      machineId: "m1",
      shiftId: "s1",
      machineStatus: "worked",
    });
    const printed = renderOperationsReportHtml(filtered, "machines");
    expect(printed).toContain("صباحية");
    expect(printed).not.toContain("ماكينة ٢");
    expect(printed).toContain("مرجع-b29");
  });
});

describe("تقارير التصحيح — أصل تاريخي ثابت ودلتا بتاريخ الخادم", () => {
  it.each(["invoice", "return", "collection"] as const)(
    "إلغاء %s في فترة لاحقة يحفظ الأصل ويعكس الأثر فقط بتاريخ التصحيح",
    (kind) => {
      const result = correctFixture(kind);
      const metric =
        kind === "invoice"
          ? "invoiceAmount"
          : kind === "return"
            ? "returnAmount"
            : "collectionAmount";
      expect(result.input).toEqual(result.before);
      expect(
        result.state.records.find((r) => r.id === result.original.id),
      ).toEqual(result.original);
      expect(result.record!.kind).toBe("correction");
      expect(result.record!.data.originalSnapshot).toEqual(result.original);
      const originalPeriod = buildOperationsReport(
        result.state,
        "2026-12-10",
        "2026-12-10",
      );
      const correctionPeriod = buildOperationsReport(result.state, day, day);
      const combined = buildOperationsReport(result.state, "2026-12-10", day);
      expect(originalPeriod.metrics[metric]).toBe(100);
      expect(correctionPeriod.metrics[metric]).toBe(-100);
      expect(combined.metrics[metric]).toBe(0);
      expect(correctionPeriod.sections).toHaveLength(8);
      const correctionRow = correctionPeriod.sections.find(
        (s) => s.id === "commercial",
      )!.rows[0];
      expect(correctionRow.values).toMatchObject({
        "المبلغ (ريال)": -100,
        "تاريخ العمل": day,
        الأصل: result.original.id,
      });
      expect(correctionRow.sources[0]).toMatchObject({
        recordId: result.record!.id,
        reference: result.record!.reference,
        date: day,
        actorId: 9,
        version: 1,
        signature,
        action: "record.correct",
      });
      expect(
        correctionPeriod.sections
          .find((s) => s.id === "plansQuality")!
          .rows.some((r) => r.values.النوع === "تصحيح موثق"),
      ).toBe(true);
      const beforeReport = structuredClone(result.state);
      buildOperationsReport(result.state, day, day);
      expect(result.state).toEqual(beforeReport);
      const expectedOpening =
        kind === "invoice" ? 15 : kind === "return" ? 22 : 20;
      expect(correctionPeriod.metrics.openingStockPairs).toBe(expectedOpening);
      expect(correctionPeriod.metrics.closingStockPairs).toBe(20);
      expect(correctionPeriod.metrics.stockInPairs).toBe(0);
      expect(correctionPeriod.metrics.soldPairs).toBe(0);
      expect(correctionPeriod.metrics.returnedPairs).toBe(0);
      expect(correctionPeriod.metrics.stockCorrectionInPairs).toBe(
        kind === "invoice" ? 5 : 0,
      );
      expect(correctionPeriod.metrics.stockCorrectionOutPairs).toBe(
        kind === "return" ? 2 : 0,
      );
      const afterCorrection = buildOperationsReport(
        result.state,
        "2026-12-16",
        "2026-12-16",
      );
      expect(afterCorrection.metrics.openingStockPairs).toBe(20);
      expect(afterCorrection.metrics.closingStockPairs).toBe(20);
      expect(afterCorrection.metrics[metric]).toBe(0);
      expect(afterCorrection.metrics.stockCorrectionInPairs).toBe(0);
      expect(afterCorrection.metrics.stockCorrectionOutPairs).toBe(0);
      const correctionMovements = correctionPeriod.metricCards
        .find((m) => m.id === "closingStockPairs")!
        .sources.filter((s) => s.recordId === result.record!.id);
      expect(
        correctionMovements.every(
          (s) =>
            s.signature === signature &&
            s.action === "record.correct" &&
            s.actorId === 9 &&
            !!s.eventId,
        ),
      ).toBe(true);
      expect(renderOperationsReportHtml(correctionPeriod)).toContain(
        "تصحيح موثق",
      );
      const filtered = buildOperationsReport(result.state, day, day, {
        machineId: "missing",
      });
      expect(filtered.metrics[metric]).toBe(0);
    },
  );
  it.each(["invoice", "return", "collection"] as const)(
    "إلغاء %s في اليوم نفسه صافي صفر دون حذف صف الأصل",
    (kind) => {
      const result = correctFixture(kind, day);
      const metric =
        kind === "invoice"
          ? "invoiceAmount"
          : kind === "return"
            ? "returnAmount"
            : "collectionAmount";
      const report = buildOperationsReport(result.state, day, day);
      expect(report.metrics[metric]).toBe(0);
      expect(report.metrics.closingStockPairs).toBe(20);
      const rows = report.sections
        .find((s) => s.id === "commercial")!
        .rows.filter((r) => r.values["المبلغ (ريال)"] != null);
      expect(rows.map((r) => r.values["المبلغ (ريال)"])).toEqual([100, -100]);
      expect(
        result.state.records.find((r) => r.id === result.original.id),
      ).toEqual(result.original);
    },
  );
  it.each(["invoice", "return", "collection"] as const)(
    "استبدال %s يعد البديل مرة واحدة ودلتا الأصل منفصلة",
    (kind) => {
      const replacement =
        kind === "invoice"
          ? {
              mode: "partial",
              invoiceNumber: "replacement-invoice",
              invoiceDate: day,
              amount: 60,
              lines: [{ index: 0, pairs: 3 }],
            }
          : kind === "return"
            ? {
                customer: { name: "عميل", phone: "0500000000" },
                name: "رياضي",
                size: "42",
                color: "أبيض",
                barcode: "barcode",
                grade: "first",
                pairs: 1,
                reason: "استبدال موثق",
                invoiceNumber: "replacement-return",
                invoiceDate: day,
                amount: 60,
                attachments: [],
              }
            : {
                customer: { name: "عميل", phone: "0500000000" },
                amount: 60,
                method: "receipt",
                attachments: ["/api/op-files/replacement.pdf"],
              };
      const result = correctFixture(kind, "2026-12-10", replacement);
      const metric =
        kind === "invoice"
          ? "invoiceAmount"
          : kind === "return"
            ? "returnAmount"
            : "collectionAmount";
      const report = buildOperationsReport(result.state, day, day);
      expect(report.metrics[metric]).toBe(-40);
      expect(
        buildOperationsReport(result.state, "2026-12-10", day).metrics[metric],
      ).toBe(60);
      expect(
        result.state.records.find((r) => r.id === result.original.id),
      ).toEqual(result.original);
      const replacementRow = report.sections
        .find((s) => s.id === "commercial")!
        .rows.find((r) => r.id === result.record!.data.replacementId)!;
      expect(replacementRow.values["المبلغ (ريال)"]).toBe(60);
      expect(replacementRow.sources[0]).toMatchObject({
        signature,
        actorId: 9,
        action: "record.correct",
      });
      expect(report.metrics.closingStockPairs).toBe(
        kind === "invoice" ? 17 : kind === "return" ? 21 : 20,
      );
    },
  );
  it("الحالة الملغاة اللاحقة لا تمحو الأصل الموثق في originalSnapshot", () => {
    const result = correctFixture("invoice");
    const original = result.state.records.find(
      (r) => r.id === result.original.id,
    )!;
    original.status = "void";
    original.data.amount = 999;
    expect(
      buildOperationsReport(result.state, "2026-12-10", "2026-12-10").metrics
        .invoiceAmount,
    ).toBe(100);
    expect(
      buildOperationsReport(result.state, "2026-12-10", day).metrics
        .invoiceAmount,
    ).toBe(0);
  });
  it("تصحيح مخزون محجوب للمندوب يحافظ على الرصيد بلا كشف سبب أو توقيع التصحيح", () => {
    const result = correctFixture("return");
    const authorized = visibleState(result.state, {
      id: 4,
      name: "مندوب",
      role: "user",
      department: "sales",
      isActive: 1,
    });
    expect(authorized.records.some((r) => r.kind === "correction")).toBe(false);
    const report = buildOperationsReport(authorized, day, day);
    expect(report.metrics.closingStockPairs).toBe(20);
    expect(report.metrics.stockCorrectionOutPairs).toBe(2);
    const ref = report.metricCards
      .find((m) => m.id === "closingStockPairs")!
      .sources.find(
        (s) => s.movementId === result.record!.data.stockMovementIds[0],
      )!;
    expect(ref).toMatchObject({ recordId: "", actorId: 0 });
    expect(ref.signature).toBeUndefined();
    expect(ref.eventId).toBeUndefined();
    const html = renderOperationsReportHtml(report);
    expect(html).not.toContain(result.record!.reference);
    expect(html).not.toContain("تصحيح موثق للاختبار المعزول");
  });
  it.each(["invoice", "return", "collection"] as const)(
    "متحقق الهدف يحتسب دلتا تصحيح %s ضمن فترته وبمسؤول الأصل",
    (kind) => {
      const result = correctFixture(kind);
      const g = record("goal", "correction-goal", {
        goalType: kind === "collection" ? "collection" : "sales",
        target: 100,
        startDate: day,
        endDate: day,
        assigneeId: 1,
      });
      const progress = calculateGoalProgress(
        g,
        result.state,
        new Date(`${day}T10:00:00Z`),
      );
      expect(progress.achieved).toBe(kind === "return" ? 100 : -100);
      expect(progress.sources[0]).toMatchObject({
        recordId: result.record!.id,
        actorId: 9,
        signature,
        date: day,
      });
      const other = { ...g, data: { ...g.data, assigneeId: 9 } };
      expect(
        calculateGoalProgress(other, result.state, new Date(`${day}T10:00:00Z`))
          .achieved,
      ).toBe(0);
    },
  );
});

describe("الأهداف — لا قيمة متحققة يدوية", () => {
  const now = new Date("2026-12-15T12:00:00Z");
  const goal = (type = "production", data: OpData = {}) =>
    record("goal", "g", {
      goalType: type,
      target: 100,
      startDate: "2026-12-01",
      endDate: "2026-12-15",
      assigneeId: 1,
      ...data,
    });
  it("الإنتاج يحتاج رابط خطة ومطابقة المسؤول والمنتج والفترة ويستخدم endedAt", () => {
    const state = machines();
    const g = goal("production", {
      name: "رياضي",
      size: "42",
      color: "أبيض",
      achieved: 999,
    });
    const b = state.records.at(-1)!;
    b.data.planId = "g";
    state.records.push(
      record("batch", "unlinked", {
        ...b.data,
        planId: "other",
        firstPairs: 100,
      }),
      record(
        "batch",
        "wrong-owner",
        { ...b.data, firstPairs: 100 },
        { ownerId: 2 },
      ),
      record("batch", "wrong-product", {
        ...b.data,
        color: "أسود",
        firstPairs: 100,
      }),
      record("batch", "outside", {
        ...b.data,
        endedAt: "2026-12-16T00:00:00Z",
        firstPairs: 100,
      }),
    );
    const p = calculateGoalProgress(g, state, now);
    expect(p).toMatchObject({
      achieved: 29,
      target: 100,
      remaining: 71,
      percent: 29,
      unit: "زوج",
    });
    expect(p.sourceIds).toEqual(["b29"]);
  });
  it("رابط الخطة من أمر الإنتاج مقبول والمنفذ عند الإنهاء مصدر المسؤول", () => {
    const state = machines();
    const b = state.records.at(-1)!;
    b.data.orderId = "o";
    state.records.push(record("production_order", "o", { planId: "g" }));
    state.events.push(
      event(b, "finish", "batch.finish", b.data.endedAt, { ...b.data }, 2),
    );
    expect(
      calculateGoalProgress(goal("production", { assigneeId: 2 }), state, now)
        .achieved,
    ).toBe(29);
    expect(calculateGoalProgress(goal(), state, now).achieved).toBe(0);
  });
  it("التصنيع الخاص لا يضيف إنتاج نوع آخر", () => {
    const state = machines();
    const b = state.records.at(-1)!;
    b.data.planId = "g";
    b.data.type = "تصنيع خاص";
    expect(calculateGoalProgress(goal("custom"), state, now).achieved).toBe(29);
    b.data.type = "رياضي";
    expect(calculateGoalProgress(goal("custom"), state, now).achieved).toBe(0);
  });
  it("المبيعات مبلغ الفواتير الصادرة للمسؤول ناقص المرتجعات المستلمة وربط فاتورة اختياري", () => {
    const state = EMPTY_OP_STATE();
    state.records.push(
      record("sales_order", "so", {}, { ownerId: 1 }),
      record(
        "invoice",
        "i",
        { saleId: "so", salespersonId: 1, invoiceDate: day, amount: 150 },
        { status: "issued", ownerId: 9 },
      ),
      record(
        "invoice",
        "other",
        { salespersonId: 2, invoiceDate: day, amount: 1000 },
        { status: "issued" },
      ),
      record(
        "invoice",
        "draft",
        { invoiceDate: day, amount: 1000 },
        { status: "draft" },
      ),
      record(
        "return",
        "linked",
        { invoiceId: "i", invoiceDate: day, amount: 20 },
        { status: "received", ownerId: 9 },
      ),
      record(
        "return",
        "optional",
        { invoiceDate: day, amount: 10 },
        { status: "received", ownerId: 1 },
      ),
      record(
        "return",
        "rejected",
        { invoiceDate: day, amount: 500 },
        { status: "rejected" },
      ),
    );
    const p = calculateGoalProgress(goal("sales"), state, now);
    expect(p).toMatchObject({
      achieved: 120,
      remaining: 0,
      percent: 120,
      unit: "ريال",
    });
    expect(p.sourceIds).toEqual(["i", "linked", "optional"]);
  });
  it("التحصيل مستقل بالفترة والمسؤول وليس مبلغ طلب العميل أو الفاتورة", () => {
    const state = EMPTY_OP_STATE();
    state.records.push(
      record(
        "collection",
        "c",
        { amount: 35, savedAt: "2026-12-15T08:00:00Z" },
        { status: "collected", createdAt: "2026-11-01T00:00:00Z" },
      ),
      record(
        "collection",
        "other",
        { amount: 1000, savedAt: "2026-12-15T08:00:00Z" },
        { ownerId: 2, status: "collected" },
      ),
      record(
        "invoice",
        "i",
        { amount: 1000, invoiceDate: day },
        { status: "issued" },
      ),
    );
    expect(calculateGoalProgress(goal("collection"), state, now)).toMatchObject(
      { achieved: 35, remaining: 65, percent: 35 },
    );
  });
  it("بداية مستقبلية أو مستهدف صفر لا ينتجان نسبة مختلقة", () => {
    expect(
      calculateGoalProgress(goal("production", { target: 0 }), machines(), now)
        .percent,
    ).toBeNull();
    expect(
      calculateGoalProgress(
        goal("production", { startDate: "2026-12-16", endDate: "2026-12-30" }),
        machines(),
        now,
      ),
    ).toMatchObject({ achieved: 0, status: "notStarted" });
    expect(
      calculateGoalProgress(
        goal("production", { startDate: "invalid" }),
        machines(),
        now,
      ),
    ).toMatchObject({ achieved: 0, percent: null, status: "invalid" });
  });
});
