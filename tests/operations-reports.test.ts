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
  // Ledger fixtures reference a real batch; no fabricated finish time or production quantity.
  state.records.push(record("batch", "b29", identity, { status: "sent" }));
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
    expect(report.sections).toHaveLength(9);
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

describe("تقارير هوية طلب الإنتاج — عرض مستقل عن تاريخ الإجراء", () => {
  const copiedIdentity = {
    orderId: "private-order",
    orderNumber: "طلب-٢٠٢٦-١٢٣",
    orderDate: "2026-11-30T21:00:00Z",
    orderKind: "sample",
  };

  it("يعرض المرجع والإنشاء الأصليين وحالة منتهي للأمر فقط ولا يستبدلهما ببيانات النسخ أو التحديث", () => {
    const state = machines();
    const order = record(
      "production_order",
      "private-order",
      {
        ...copiedIdentity,
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        orderNumber: "رقم مزور",
        orderDate: `${day}T10:00:00Z`,
        pairs: 29,
        name: "رياضي",
        storedPairs: 29,
        remainingPairs: 0,
        completedAt: `${day}T09:00:00Z`,
        completedBy: 8,
      },
      {
        reference: copiedIdentity.orderNumber,
        createdAt: copiedIdentity.orderDate,
        status: "completed",
      },
    );
    state.records.push(
      order,
      record(
        "sales_order",
        "sale-completed",
        {},
        {
          status: "completed",
          createdAt: `${day}T08:00:00Z`,
        },
      ),
    );
    state.records.at(4)!.data = {
      ...state.records.at(4)!.data,
      ...copiedIdentity,
      orderNumber: "نسخة غير أصلية",
      orderDate: `${day}T09:00:00Z`,
    };
    state.events.push(
      event(
        order,
        "order-resend",
        "order.send",
        `${day}T08:00:00Z`,
        order.data,
      ),
    );
    const report = buildOperationsReport(state, day, day);
    const orderRow = report.sections.find((s) => s.id === "orders")!.rows[0];
    expect(orderRow.values).toMatchObject({
      "رقم الطلب": copiedIdentity.orderNumber,
      "تاريخ الطلب": "2026-12-01",
      التاريخ: day,
      الحالة: "منتهي",
      "المخزن (زوج)": 29,
      "المتبقي للتخزين (زوج)": 0,
      "تاريخ الإكمال": day,
      "وقت الإكمال": `${day}T09:00:00Z`,
      "مسؤول الإكمال": 8,
    });
    expect(
      report.sections.find((s) => s.id === "production")!.rows[0].values,
    ).toMatchObject({
      "رقم الطلب": copiedIdentity.orderNumber,
      "تاريخ الطلب": "2026-12-01",
      "أمر الإنتاج": copiedIdentity.orderNumber,
      "تاريخ الإنهاء": day,
    });
    expect(
      report.sections.find((s) => s.id === "commercial")!.rows[0].values.الحالة,
    ).toBe("completed");
    expect(renderOperationsReportHtml(report, "orders")).toContain("منتهي");
    expect(renderOperationsReportHtml(report, "orders")).not.toContain(
      "رقم مزور",
    );
  });

  it("التخزين الجزئي لا يظهر الأمر منتهيًا وغياب حقول الإكمال لا يولد قيمًا وهمية", () => {
    const state = EMPTY_OP_STATE();
    const partial = record(
      "production_order",
      "partial-order",
      {
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        pairs: 12,
        storedPairs: 6,
        remainingPairs: 6,
      },
      { status: "sent", createdAt: `${day}T08:00:00Z` },
    );
    const legacy = record(
      "production_order",
      "legacy-order",
      { pairs: 12, yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] },
      {
        status: "sent",
        createdAt: `${day}T08:00:00Z`,
      },
    );
    state.records.push(partial, legacy);
    const rows = buildOperationsReport(state, day, day).sections.find(
      (s) => s.id === "orders",
    )!.rows;
    expect(rows[0].values).toMatchObject({
      الحالة: "مرسل — بانتظار الاستلام والموافقة",
      "المخزن (زوج)": 6,
      "المتبقي للتخزين (زوج)": 6,
      "وقت الإكمال": null,
    });
    expect(rows[1].values).toMatchObject({
      "المخزن (زوج)": null,
      "المتبقي للتخزين (زوج)": null,
      "وقت الإكمال": null,
      "مسؤول الإكمال": null,
    });
  });

  it("طلب شراء النواقص يعرض الهوية المنسوخة بتاريخ إنشائه دون قراءة أمره الخاص", () => {
    const state = EMPTY_OP_STATE();
    state.records.push(
      record(
        "purchase_request",
        "purchase",
        {
          ...copiedIdentity,
          lines: [
            { name: "قطن", number: "1", color: "أبيض", missingGrams: 10 },
          ],
        },
        { createdAt: `${day}T08:00:00Z` },
      ),
    );
    const report = buildOperationsReport(state, day, day);
    expect(
      report.sections.find((s) => s.id === "yarn")!.rows[0].values,
    ).toMatchObject({
      "رقم الطلب": copiedIdentity.orderNumber,
      "تاريخ الطلب": "2026-12-01",
      التاريخ: day,
      "المطلوب (جم)": 10,
    });
  });

  it.each(["daily", "weekly", "monthly", "custom"] as const)(
    "فترة %s تختار الإجراء لا تاريخ الطلب حتى لو أنشئ خارج الفترة",
    (period) => {
      const range = operationsPeriod(period, new Date(`${day}T08:00:00Z`), {
        from: "2026-12-10",
        to: "2026-12-12",
      });
      const state = machines();
      const batch = state.records.at(-1)!;
      batch.data = {
        ...batch.data,
        ...copiedIdentity,
        endedAt: `${range.from}T08:00:00Z`,
      };
      state.records.push(
        record("batch", "outside-action", {
          ...batch.data,
          orderDate: `${range.from}T08:00:00Z`,
          endedAt: "2026-11-30T08:00:00Z",
          firstPairs: 100,
        }),
      );
      const report = buildOperationsReport(state, range.from, range.to);
      expect(report.metrics.productionPairs).toBe(29);
      expect(
        report.sections.find((s) => s.id === "production")!.rows,
      ).toHaveLength(1);
      expect(
        report.sections.find((s) => s.id === "production")!.rows[0].values[
          "تاريخ الطلب"
        ],
      ).toBe("2026-12-01");
      const html = renderOperationsReportHtml(report, "production");
      expect(html).toContain(copiedIdentity.orderNumber);
      expect(html).toContain("2026-12-01");
      expect(html).not.toContain("مرجع-outside-action");
    },
  );

  it.each(["batch", "stage", "label", "yarn_request"] as const)(
    "يعرض هوية %s المنسوخة مع parent محجوب دون تسريب تفاصيله أو توقيعه",
    (kind) => {
      const state = EMPTY_OP_STATE();
      const hiddenOrder = record(
        "production_order",
        copiedIdentity.orderId,
        {
          name: "اسم خاص غير مخول",
          instructions: "تعليمات خاصة غير مخولة",
          yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        },
        { status: "draft", ownerId: 9 },
      );
      const hiddenBatch = record(
        "batch",
        "private-batch",
        { orderId: hiddenOrder.id, secret: "دفعة خاصة" },
        { ownerId: 9 },
      );
      const child = record(
        kind,
        "authorized-child",
        {
          ...copiedIdentity,
          productionOrderId: hiddenOrder.id,
          batchId: hiddenBatch.id,
          stageId: "private-storage",
          stage: "storage",
          name: "منتج مخول",
          firstPairs: 6,
          endedAt: `${day}T08:00:00Z`,
          packPairs: 6,
          price: 12,
          lines: [
            {
              name: "قطن",
              number: "1",
              color: "أبيض",
              grams: 20,
              issuedGrams: 10,
            },
          ],
        },
        { ownerId: 4 },
      );
      const action =
        kind === "batch"
          ? "batch.finish"
          : kind === "stage"
            ? "stage.receive"
            : kind === "label"
              ? "label.print"
              : "yarn.issue";
      state.records.push(hiddenOrder, hiddenBatch, child);
      state.events.push(
        event(
          hiddenOrder,
          "private-order-event",
          "order.save",
          `${day}T08:00:00Z`,
          hiddenOrder.data,
          9,
        ),
        event(
          child,
          "authorized-event",
          action,
          `${day}T08:00:00Z`,
          child.data,
          4,
        ),
      );
      const authorized = visibleState(state, {
        id: 4,
        name: "عامل مخول",
        role: "user",
        department: "rosso",
        isActive: 1,
        allowedSections: ["production", "orders", "stages"],
      });
      expect(authorized.records.map((r) => r.id)).toEqual([child.id]);
      const report = buildOperationsReport(authorized, day, day);
      const sectionId =
        kind === "batch"
          ? "production"
          : kind === "yarn_request"
            ? "yarn"
            : "stages";
      const section = report.sections.find((s) => s.id === sectionId)!;
      expect(section.rows[0].values).toMatchObject({
        "رقم الطلب": copiedIdentity.orderNumber,
        "تاريخ الطلب": "2026-12-01",
        "نوع الطلب": "عينة",
      });
      const html = renderOperationsReportHtml(report);
      expect(html).toContain(copiedIdentity.orderNumber);
      expect(html).not.toContain(hiddenOrder.data.name);
      expect(html).not.toContain(hiddenOrder.data.instructions);
      expect(html).not.toContain("private-order-event");
      expect(html).not.toContain("private-batch");
    },
  );

  it("الحركة ذات المصدر المحجوب لا تستعيد الهوية التي حجبها الخادم أو المستند الخاص", () => {
    const state = EMPTY_OP_STATE();
    const hidden = record("stage", "private-storage", {
      stage: "storage",
      secret: "سر التخزين",
    });
    state.records.push(hidden);
    state.events.push(
      event(hidden, "hidden-transfer", "stock.transfer", `${day}T08:00:00Z`),
    );
    state.movements.push({
      ...movement("copied-movement", `${day}T08:00:00Z`, 6, "in", hidden.id),
      ...copiedIdentity,
    });
    const authorized = visibleState(state, {
      id: 4,
      name: "مندوب",
      role: "user",
      department: "sales",
      isActive: 1,
    });
    expect(authorized.records).toEqual([]);
    const report = buildOperationsReport(authorized, day, day);
    expect(report.metrics.stockInPairs).toBe(6);
    expect(
      report.sections.find((s) => s.id === "stock")!.rows[0].values,
    ).toMatchObject({
      "رقم الطلب": null,
      "تاريخ الطلب": null,
      "نوع الطلب": null,
    });
    expect(
      report.metricCards.find((m) => m.id === "closingStockPairs")!.sources[0],
    ).toMatchObject({
      recordId: "",
      actorId: 0,
      movementId: "copied-movement",
    });
    const html = renderOperationsReportHtml(report, "stock");
    expect(html).not.toContain(copiedIdentity.orderNumber);
    expect(html).not.toContain("hidden-transfer");
    expect(html).not.toContain(hidden.id);
    expect(html).not.toContain(hidden.data.secret);
  });

  it("حركة مخولة ذات هوية منسوخة تعرض رقم الطلب وتاريخه مع parent غير مخول", () => {
    const state = EMPTY_OP_STATE();
    const parent = record(
      "production_order",
      copiedIdentity.orderId,
      {
        secret: "طلب خاص غير مخول",
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
      },
      { status: "draft", ownerId: 9 },
    );
    const storage = record(
      "stage",
      "authorized-storage",
      { stage: "storage" },
      { ownerId: 4 },
    );
    state.records.push(parent, storage);
    state.movements.push({
      ...movement(
        "authorized-movement",
        `${day}T08:00:00Z`,
        6,
        "in",
        storage.id,
      ),
      ...copiedIdentity,
    });
    const authorized = visibleState(state, {
      id: 4,
      name: "عامل مستودع",
      role: "user",
      department: "storage",
      isActive: 1,
    });
    expect(authorized.records.map((r) => r.id)).toEqual([storage.id]);
    const report = buildOperationsReport(authorized, day, day);
    expect(
      report.sections.find((s) => s.id === "stock")!.rows[0].values,
    ).toMatchObject({
      "رقم الطلب": copiedIdentity.orderNumber,
      "تاريخ الطلب": "2026-12-01",
      "نوع الطلب": "عينة",
    });
    expect(
      report.metricCards.find((m) => m.id === "closingStockPairs")!.sources[0],
    ).toMatchObject({
      ...copiedIdentity,
      recordId: storage.id,
      movementId: "authorized-movement",
      date: day,
    });
    expect(report.metrics.stockInPairs).toBe(6);
    const html = renderOperationsReportHtml(report, "stock");
    expect(html).toContain(copiedIdentity.orderNumber);
    expect(html).not.toContain(parent.data.secret);
  });

  it("يحفظ تجميع المخزون مع هويتين ويربط كل حركة بطلبها دون مضاعفة الرصيد", () => {
    const state = EMPTY_OP_STATE();
    state.movements.push(
      {
        ...movement("first-order-in", `${day}T08:00:00Z`, 6, "in", ""),
        ...copiedIdentity,
      },
      {
        ...movement("second-order-in", `${day}T09:00:00Z`, 3, "in", ""),
        ...copiedIdentity,
        orderId: "other",
        orderNumber: "طلب آخر",
        orderDate: "2026-12-02T08:00:00Z",
        orderKind: "product",
      },
    );
    const report = buildOperationsReport(state, day, day);
    const rows = report.sections.find((s) => s.id === "stock")!.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].values).toMatchObject({
      "رقم الطلب": `${copiedIdentity.orderNumber}، طلب آخر`,
      "تاريخ الطلب": "2026-12-01، 2026-12-02",
      "ختامي (زوج)": 9,
    });
    expect(rows[0].sources.map((s) => [s.movementId, s.orderNumber])).toEqual([
      ["first-order-in", copiedIdentity.orderNumber],
      ["second-order-in", "طلب آخر"],
    ]);
    expect(report.metrics.closingStockPairs).toBe(9);
  });

  it("غياب الهوية الأصلية أو المنسوخة لا يختلق رقم طلب أو تاريخًا من updatedAt", () => {
    const state = machines();
    state.records.at(-1)!.data.orderId = "missing-order";
    const report = buildOperationsReport(state, day, day);
    const values = report.sections.find((s) => s.id === "production")!.rows[0]
      .values;
    expect(values["رقم الطلب"]).toBeNull();
    expect(values["تاريخ الطلب"]).toBeNull();
    expect(values["أمر الإنتاج"]).toBeNull();
    expect(report.metrics.productionPairs).toBe(29);
    state.records.at(-1)!.data = {
      ...state.records.at(-1)!.data,
      ...copiedIdentity,
      orderDate: "not-a-date",
    };
    expect(
      buildOperationsReport(state, day, day).sections.find(
        (s) => s.id === "production",
      )!.rows[0].values["تاريخ الطلب"],
    ).toBeNull();
  });

  it("التخزين وطباعة الملصق يعرضان هوية الطلب دون اعتبار إعادة الطباعة دخولًا أو إنتاجًا إضافيًا", () => {
    const state = EMPTY_OP_STATE();
    const storage = record("stage", "storage", {
      ...copiedIdentity,
      stage: "storage",
      remainingFirstPairs: 0,
    });
    const label = record("label", "label", {
      ...copiedIdentity,
      stageId: storage.id,
      packPairs: 6,
      labelBarcode: "LABEL-6",
      price: 10,
      grade: "first",
    });
    state.records.push(storage, label);
    const transfer = event(
      storage,
      "transfer",
      "stock.transfer",
      `${day}T08:00:00Z`,
      storage.data,
    );
    const m = {
      ...movement("warehouse-in", transfer.at, 6, "in", storage.id),
      ...copiedIdentity,
      key: `${transfer.key}#movement-1`,
    };
    state.movements.push(m);
    state.events.push(
      transfer,
      event(
        label,
        "label-create",
        "label.create",
        `${day}T07:00:00Z`,
        label.data,
      ),
      event(
        label,
        "label-print",
        "label.print",
        `${day}T09:00:00Z`,
        label.data,
      ),
      event(
        label,
        "label-reprint",
        "label.print",
        `${day}T10:00:00Z`,
        label.data,
      ),
      event(
        label,
        "outside-label-print",
        "label.print",
        "2026-12-16T08:00:00Z",
        label.data,
      ),
    );
    const report = buildOperationsReport(state, day, day);
    const rows = report.sections.find((s) => s.id === "stages")!.rows;
    expect(rows).toHaveLength(4);
    expect(
      rows.every((r) => r.values["رقم الطلب"] === copiedIdentity.orderNumber),
    ).toBe(true);
    expect(rows.find((r) => r.id === transfer.id)!.values["المخزن (زوج)"]).toBe(
      6,
    );
    expect(
      rows
        .filter((r) => r.values.الإجراء === "طباعة ملصق")
        .every((r) => r.values["المخزن (زوج)"] === 0),
    ).toBe(true);
    expect(report.metrics).toMatchObject({
      stockInPairs: 6,
      productionPairs: 0,
      stageReceivedPairs: 0,
      stageDeliveredPairs: 0,
    });
    const html = renderOperationsReportHtml(report, "stages");
    expect(html).toContain("LABEL-6");
    expect(html).toContain("دخول المستودع");
    expect(html).not.toContain("outside-label-print");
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
      expect(correctionPeriod.sections.filter((s) => !s.id.startsWith("commercial") || s.id === "commercial")).toHaveLength(9);
      expect(correctionPeriod.sections.some((s) => s.id === "commercialDebts")).toBe(true);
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
    state.records.push(
      record("production_order", "o", {
        planId: "g",
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
      }),
    );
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

describe("تقارير قرار أمر الإنتاج — لقطة الحدث والفترة", () => {
  function decisions() {
    const state = EMPTY_OP_STATE();
    const order = record(
      "production_order",
      "decision-order",
      {
        name: "منتج حالي مختلف",
        returnReason: "سبب حالي محظور",
        returnNotes: "ملاحظات حالية محظورة",
        resolutionNotes: "معالجة حالية محظورة",
      },
      {
        status: "filed",
        createdAt: "2026-12-15T08:00:00Z",
        updatedAt: "2030-01-01T08:00:00Z",
      },
    );
    state.records.push(order);
    const product = {
      name: "جوارب القرار",
      size: "FREE SIZE",
      color: "أبيض",
      colorNumber: "001A",
      pairs: 29,
      yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    };
    const steps = [
      [
        "outside-return",
        "order.return",
        "2026-12-14T20:59:59Z",
        {
          returnReason: "إعادة خارج النطاق",
          returnNotes: "خارج",
          returnedSendCount: 1,
          returnCount: 1,
        },
      ],
      [
        "resolution-1",
        "order.submit",
        "2026-12-14T21:00:00Z",
        {
          resolutionNotes: "المعالجة الأولى",
          resolvedAt: "2026-12-14T21:00:00Z",
          resolvedBy: 1,
          sendCount: 2,
          _status: "sent",
        },
      ],
      [
        "return-2",
        "order.return",
        "2026-12-15T08:00:00Z",
        {
          returnReason: "سبب الإعادة الثانية",
          returnNotes: "ملاحظات الثانية",
          returnedSendCount: 2,
          returnCount: 2,
        },
      ],
      [
        "resolution-2",
        "order.send",
        "2026-12-15T09:00:00Z",
        {
          resolutionNotes: "المعالجة الثانية",
          resolvedAt: "2026-12-15T09:00:00Z",
          resolvedBy: 1,
          sendCount: 3,
          _status: "sent",
        },
      ],
      [
        "return-3",
        "order.return",
        "2026-12-15T10:00:00Z",
        {
          returnReason: "سبب الإعادة الثالثة",
          returnNotes: "ملاحظات الثالثة",
          returnedSendCount: 3,
          returnCount: 3,
        },
      ],
      [
        "file",
        "order.file",
        "2026-12-15T11:00:00Z",
        {
          filingReason: "تعذرت المعالجة نهائيًا",
          filedAt: "2000-01-01",
          _status: "filed",
        },
      ],
      [
        "outside-after",
        "order.receive",
        "2026-12-15T21:00:00Z",
        { receiptNotes: "استلام خارج النطاق" },
      ],
    ] as const;
    steps.forEach(([id, action, at, data], index) => {
      const e = event(
        order,
        id,
        action,
        at,
        { ...product, ...data },
        action === "order.return" ? 2 : 1,
        index + 1,
      );
      e.actorName = action === "order.return" ? "مدير القرار" : "منشئ القرار";
      e.signature = `data:image/png;base64,${Buffer.from(id).toString("base64")}`;
      state.events.push(e);
    });
    return { state, order };
  }

  it("يعرض أكثر من إعادة ومعالجة وتوقيع الإرسال الجديد من نسخها لا data الحالية", () => {
    const { state } = decisions();
    const report = buildOperationsReport(state, day, day);
    for (const sectionId of ["orders", "orderTimeline"]) {
      const rows = report.sections.find((s) => s.id === sectionId)!.rows;
      expect(rows.map((r) => r.id)).toEqual([
        "resolution-1",
        "return-2",
        "resolution-2",
        "return-3",
        "file",
      ]);
      expect(rows.find((r) => r.id === "return-2")!.values).toMatchObject({
        "سبب الإعادة": "سبب الإعادة الثانية",
        "ملاحظات الإعادة": "ملاحظات الثانية",
        المعيد: "مدير القرار",
        "رقم الإرسال المعاد": 2,
      });
      expect(rows.find((r) => r.id === "return-3")!.values["سبب الإعادة"]).toBe(
        "سبب الإعادة الثالثة",
      );
      expect(
        rows.find((r) => r.id === "resolution-1")!.values["بيان المعالجة"],
      ).toBe("المعالجة الأولى");
      expect(
        rows.find((r) => r.id === "resolution-2")!.values["بيان المعالجة"],
      ).toBe("المعالجة الثانية");
      expect(rows[0].sources[0].signature).toBe(state.events[1].signature);
      expect(rows[0].values).toMatchObject({
        المنتج: "جوارب القرار",
        المقاس: "FREE SIZE",
        "اسم اللون": "أبيض",
        "رقم اللون": "001A",
        "المطلوب (زوج)": 29,
        "المطلوب (درزن)": 2,
        "باقي المطلوب (زوج)": 5,
        "المواصفات الفنية": "قطن ممشط 100%",
      });
    }
    expect(JSON.stringify(report)).not.toContain("حالية محظورة");
  });

  it("يطبع وقت الحدث وتوقيعه ويستبعد ما قبل وبعد اليوم حتى لأمر أنشئ في اليوم", () => {
    const { state } = decisions();
    const report = buildOperationsReport(state, day, day);
    for (const section of [
      undefined,
      "orders",
      "orderTimeline",
      "production",
    ]) {
      const html = renderOperationsReportHtml(report, section);
      expect(html).toContain("المعالجة الأولى");
      expect(html).toContain("سبب الإعادة الثانية");
      expect(html).toContain("سبب الإعادة الثالثة");
      expect(html).toContain("2026-12-15T11:00:00Z");
      expect(html).toContain(`src="${state.events[1].signature}"`);
      expect(html).not.toContain("إعادة خارج النطاق");
      expect(html).not.toContain("استلام خارج النطاق");
      expect(html).not.toContain("2030-01-01");
    }
  });

  it("محفوظ دون تنفيذ ليس منتهيًا ولا يزيد الإنتاج أو التخزين", () => {
    const { state } = decisions();
    const report = buildOperationsReport(state, day, day);
    expect(
      report.sections
        .find((s) => s.id === "orders")!
        .rows.find((r) => r.id === "file")!.values,
    ).toMatchObject({
      الحالة: "محفوظ دون تنفيذ",
      "سبب الحفظ دون تنفيذ": "تعذرت المعالجة نهائيًا",
      "وقت الحفظ دون تنفيذ": "2026-12-15T11:00:00Z",
      "مسؤول الحفظ دون تنفيذ": "منشئ القرار",
    });
    expect(
      report.sections
        .find((s) => s.id === "orders")!
        .rows.find((r) => r.id === "return-2")!.values.الحالة,
    ).toBe("تم الحفظ بدون تنفيذ");
    expect(report.metrics).toMatchObject({
      productionPairs: 0,
      stockInPairs: 0,
      stageDeliveredPairs: 0,
    });
    expect(report.sections.find((s) => s.id === "production")!.rows).toEqual(
      [],
    );
    expect(state.movements).toEqual([]);
  });

  it("يثبت حالة الموافقة في نسخة حدثها ولو أعيد الأمر لاحقًا دون تغيير التاريخ أو الأرقام", () => {
    const state = EMPTY_OP_STATE();
    const order = record("production_order", "decision-state", { pairs: 12, returnPending: true, returnReason: "راجع التصميم" }, { status: "returned" });
    state.records.push(order);
    const sent = { name: "جورب قرار", pairs: 12, sendCount: 1 };
    const received = { ...sent, receivedAt: `${day}T09:00:00Z`, receivedBy: 2, receivedSendCount: 1 };
    state.events.push(
      event(order, "decision-send", "order.submit", `${day}T08:00:00Z`, { ...sent, _status: "sent" }),
      event(order, "decision-receive", "order.receive", `${day}T09:00:00Z`, received, 2, 2),
      event(order, "decision-return", "order.return", `${day}T10:00:00Z`, { ...sent, returnPending: true, returnReason: "راجع التصميم" }, 2, 3),
    );
    const before = structuredClone(state);
    const report = buildOperationsReport(state, day, day);
    const rows = report.sections.find(section => section.id === "orders")!.rows;
    expect(rows.find(row => row.id === "decision-send")!.values.الحالة).toBe("مرسل — بانتظار الاستلام والموافقة");
    expect(rows.find(row => row.id === "decision-receive")!.values.الحالة).toBe("تم الاستلام والحفظ");
    expect(rows.find(row => row.id === "decision-return")!.values.الحالة).toBe("تم الحفظ بدون تنفيذ");
    expect(state).toEqual(before);
    expect(report.metrics.productionPairs).toBe(0);
    expect(report.metrics.stockInPairs).toBe(0);
  });

  it("لا يكشف قرار أو توقيع أو عميل أمر محجوب ويطبع ملاحظات الاستلام المستقلة", () => {
    const { state, order } = decisions();
    order.data.customer = { name: "عميل سري جديد", phone: "050SECRET" };
    const allowed = record(
      "production_order",
      "allowed",
      {},
      { status: "sent" },
    );
    state.records.push(allowed);
    state.events.push(
      event(allowed, "receipt", "order.receive", `${day}T12:00:00Z`, {
        receiptNotes: "ملاحظة الاستلام الفعلية",
      }),
    );
    const authorized = { ...state, records: [allowed] };
    const report = buildOperationsReport(authorized, day, day);
    expect(
      report.sections
        .find((s) => s.id === "orderTimeline")!
        .rows.map((r) => r.id),
    ).toEqual(["receipt"]);
    const html = renderOperationsReportHtml(report);
    expect(html).toContain("ملاحظة الاستلام الفعلية");
    expect(html).not.toContain("سبب الإعادة الثانية");
    expect(html).not.toContain("عميل سري جديد");
    expect(html).not.toContain(state.events[1].signature!);
    authorized.events.at(-1)!.signature =
      'https://evil.invalid/image" onerror="alert(1)';
    expect(
      renderOperationsReportHtml(buildOperationsReport(authorized, day, day)),
    ).not.toContain("evil.invalid");
  });
});

describe("التقارير الإدارية — حذف غير المنفذ وتعطيل يحفظ الآثار", () => {
  const admin = { id: 9, name: "أدمن التدقيق", role: "admin", isActive: 1 };
  function administrative(
    state: OpState,
    id: string,
    action: string,
    at = "2026-12-19T08:00:00Z",
    reason = "سبب إداري موثق",
  ) {
    const original = state.records.find((r) => r.id === id)!;
    return applyCommand(
      state,
      {
        key: `${action}-${id}-${at}`,
        action: action === "record.delete" && original.kind === "production_order" ? "order.deleteCascade" : action,
        id,
        version: original.version,
        data: { reason, signature, ...(action === "record.delete" && original.kind === "production_order" ? { confirmCascade: true, expectedRevision: state.revision } : {}) },
      },
      admin,
      new Date(at),
    ).state;
  }

  it.each(["invoice", "return", "collection"] as const)(
    "تعطيل %s لا يغير الأصل المالي أو الرصيد أو مصادره ولا ينقل المبلغ إلى يوم التعطيل",
    (kind) => {
      const { state, original } = correctionFixture(kind);
      const goal = record("goal", "financial-goal", {
        goalType: kind === "collection" ? "collection" : "sales",
        target: 200,
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        assigneeId: 1,
      });
      state.records.push(goal);
      const before = buildOperationsReport(state, "2026-12-01", "2026-12-19");
      const progress = calculateGoalProgress(
        goal,
        state,
        new Date("2026-12-19T10:00:00Z"),
      );
      const disabled = administrative(state, original.id, "record.disable");
      const after = buildOperationsReport(disabled, "2026-12-01", "2026-12-19");
      expect(after.metrics).toEqual(before.metrics);
      expect(after.metricCards).toEqual(before.metricCards);
      expect(
        calculateGoalProgress(goal, disabled, new Date("2026-12-19T10:00:00Z")),
      ).toEqual(progress);
      expect(disabled.movements).toEqual(state.movements);
      expect(disabled.records.find((r) => r.id === original.id)!.status).toBe(
        original.status,
      );
      expect(
        buildOperationsReport(disabled, "2026-12-19", "2026-12-19").metrics,
      ).toMatchObject({
        invoiceAmount: 0,
        returnAmount: 0,
        collectionAmount: 0,
      });
      const row = after.sections
        .find((s) => s.id === "commercial")!
        .rows.find((r) => r.id === original.id)!;
      expect(row.values["الحالة الإدارية الحالية"]).toBe("معطل");
      const audit = after.signedDocuments.find(
        (s) => s.action === "record.disable",
      )!;
      expect(audit).toMatchObject({
        recordId: original.id,
        actorId: 9,
        actorName: admin.name,
        at: "2026-12-19T08:00:00.000Z",
        reason: "سبب إداري موثق",
        signature,
      });
    },
  );

  it("تعطيل الأمر والدفعة والمصدر والماكينة يحفظ الإنتاج في تاريخ إنهائه وهدفه وحركاته", () => {
    const state = machines();
    const order = record(
      "production_order",
      "order",
      { pairs: 29, name: "رياضي", planId: "goal" },
      { status: "sent" },
    );
    const goal = record("goal", "goal", {
      goalType: "production",
      target: 100,
      startDate: day,
      endDate: "2026-12-31",
      assigneeId: 1,
    });
    const batch = state.records.find((r) => r.id === "b29")!;
    batch.data = {
      ...batch.data,
      orderId: order.id,
      planId: goal.id,
      wasteGrams: 5,
      yarnUsedGrams: 100,
    };
    const stage = record("stage", "stock-stage", {
      orderId: order.id,
      batchId: batch.id,
      stage: "storage",
    });
    state.records.push(order, goal, stage);
    state.events.push(
      event(batch, "finish-fact", "batch.finish", `${day}T08:00:00Z`, {
        ...batch.data,
      }),
    );
    const incoming = movement(
      "original-stock",
      `${day}T09:00:00Z`,
      29,
      "in",
      stage.id,
    );
    incoming.key = "transfer#movement-1";
    const transfer = event(
      stage,
      "transfer-event",
      "stock.transfer",
      incoming.at,
      { ...stage.data },
    );
    transfer.key = "transfer";
    state.movements.push(incoming);
    state.events.push(
      transfer,
      event(order, "send-order", "order.submit", `${day}T07:00:00Z`, {
        ...order.data,
      }),
    );
    const before = buildOperationsReport(state, day, "2026-12-19", {
      machineId: "m1",
      shiftId: "s1",
    });
    const progress = calculateGoalProgress(
      goal,
      state,
      new Date("2026-12-19T10:00:00Z"),
    );
    let disabled = state;
    for (const id of [order.id, batch.id, stage.id, "m1"])
      disabled = administrative(disabled, id, "record.disable");
    const after = buildOperationsReport(disabled, day, "2026-12-19", {
      machineId: "m1",
      shiftId: "s1",
    });
    expect(after.metrics).toEqual(before.metrics);
    expect(after.metricCards).toEqual(before.metricCards);
    expect(after.allMachines).toEqual(before.allMachines);
    expect(
      calculateGoalProgress(goal, disabled, new Date("2026-12-19T10:00:00Z")),
    ).toEqual(progress);
    expect(disabled.movements).toEqual(state.movements);
    expect(
      after.sections.find((s) => s.id === "orders")!.rows.map((r) => r.id),
    ).toEqual(["send-order"]);
    expect(
      after.sections.find((s) => s.id === "orders")!.rows[0].values[
        "المطلوب (زوج)"
      ],
    ).toBe(29);
    expect(
      after.sections.find((s) => s.id === "production")!.rows[0].sources[0]
        .eventId,
    ).toBe("finish-fact");
    const today = buildOperationsReport(disabled, "2026-12-19", "2026-12-19");
    expect(today.metrics).toMatchObject({
      productionPairs: 0,
      wasteGrams: 0,
      yarnUsedGrams: 0,
      stockInPairs: 0,
      closingStockPairs: 29,
    });
    expect(
      today.sections
        .find((s) => s.id === "orderTimeline")!
        .rows.every(
          (r) =>
            r.values["المطلوب (زوج)"] === null &&
            r.values["أول (زوج)"] === null,
        ),
    ).toBe(true);
  });

  it("حذف الأمر الكامل يزيل استلامه السابق ولا يزيد المطلوب أو المكائن وتبقى شواهد الحذف بفترتها", () => {
    const state = EMPTY_OP_STATE();
    const order = record(
      "production_order",
      "deleted-order",
      { pairs: 999, name: "عمل محذوف", customer: { name: "عميل متاح" } },
      { status: "received", createdAt: `${day}T07:00:00Z` },
    );
    const machine = record("machine", "deleted-machine", {
      name: "ماكينة محذوفة",
    });
    const product = record("product", "deleted-product", {
      name: "منتج محذوف",
    });
    state.records.push(
      order,
      machine,
      product,
      record("machine", "idle", { name: "ماكينة باقية" }),
    );
    state.events.push(
      event(
        order,
        "receipt-before-delete",
        "order.receive",
        `${day}T08:00:00Z`,
        { ...order.data },
      ),
    );
    let deleted = state;
    for (const id of [order.id, machine.id, product.id])
      deleted = administrative(
        deleted,
        id,
        "record.delete",
        "2026-12-19T08:00:00Z",
        id === order.id ? "سبب حذف الأمر الكامل" : "<script>سبب الحذف</script>",
      );
    const report = buildOperationsReport(deleted, day, "2026-12-19");
    expect(report.sections).toHaveLength(9);
    expect(report.sections.find((s) => s.id === "orders")!.rows).toEqual([]);
    expect(report.sections.find((s) => s.id === "orderTimeline")!.rows).toEqual(
      [],
    );
    expect(report.metrics).toMatchObject({
      productionPairs: 0,
      workedMachines: 0,
      idleMachines: 1,
    });
    expect(report.allMachines).toHaveLength(1);
    expect(report.allMachines[0]).toMatchObject({
      machineId: "idle",
      name: "",
      pairs: 0,
    });
    expect(report.signedDocuments.map((s) => s.eventId)).not.toContain(
      "receipt-before-delete",
    );
    expect(
      report.signedDocuments.filter((s) => s.action === "record.delete"),
    ).toHaveLength(2);
    expect(report.signedDocuments.filter((s) => s.action === "order.deleteCascade")).toHaveLength(1);
    expect(
      buildOperationsReport(deleted, day, day).signedDocuments.map(
        (s) => s.eventId,
      ),
    ).toEqual([]);
    const html = renderOperationsReportHtml(report);
    expect(html).toContain("حذف العمل غير المنفذ");
    expect(html).toContain(admin.name);
    expect(html).toContain("&lt;script&gt;سبب الحذف&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain(`src="${signature}"`);
    expect(html).not.toContain("منتج محذوف");
  });

  it("حذف عمل غير منفذ لا يمحو دفتر حركة قديمة إن وصل ضمن الصورة المسموح بها", () => {
    const state = machines();
    const stage = record("stage", "historic-deleted", {
      batchId: "b29",
      stage: "storage",
      adminLifecycle: { state: "deleted", reason: "شاهد مستورد" },
    });
    const incoming = movement(
      "historic-in",
      `${day}T09:00:00Z`,
      29,
      "in",
      stage.id,
    );
    incoming.key = "historic-command#movement-1";
    const transfer = event(
      stage,
      "historic-event",
      "stock.transfer",
      incoming.at,
      { batchId: "b29", stage: "storage" },
    );
    transfer.key = "historic-command";
    state.records.push(stage);
    state.events.push(transfer);
    state.movements.push(incoming);
    const report = buildOperationsReport(state, day, day, { machineId: "m1" });
    expect(report.metrics.closingStockPairs).toBe(29);
    expect(
      report.metricCards.find((m) => m.id === "closingStockPairs")!.sources[0],
    ).toMatchObject({
      eventId: transfer.id,
      movementId: incoming.id,
      signature,
    });
    expect(report.signedDocuments.map((s) => s.eventId)).toContain(transfer.id);
  });

  it("calculateGoalProgress يستبعد الدفعة المحذوفة دون إخفاء الدفعة المعطلة أو تغيير تاريخ الإنهاء", () => {
    const state = machines();
    const goal = record("goal", "g", {
      goalType: "production",
      target: 100,
      startDate: day,
      endDate: "2026-12-31",
    });
    state.records.find((r) => r.id === "b29")!.data.planId = goal.id;
    state.records.push(
      record("batch", "deleted-batch", {
        planId: goal.id,
        endedAt: `${day}T08:00:00Z`,
        firstPairs: 900,
        adminLifecycle: { state: "deleted" },
      }),
    );
    const disabled = administrative(state, "b29", "record.disable");
    expect(
      calculateGoalProgress(goal, disabled, new Date("2026-12-19T10:00:00Z")),
    ).toMatchObject({ achieved: 29, sourceIds: ["b29"] });
    const todayGoal = {
      ...goal,
      data: { ...goal.data, startDate: "2026-12-19" },
    };
    expect(
      calculateGoalProgress(
        todayGoal,
        disabled,
        new Date("2026-12-19T10:00:00Z"),
      ).achieved,
    ).toBe(0);
  });
});

describe("تدقيق دورات التعطيل وإعادة التفعيل الفعلية", () => {
  it("يحفظ سبب وتوقيع ومسؤول كل إعادة تفعيل دون استخدام سبب النسخة الأخيرة", () => {
    let state = EMPTY_OP_STATE();
    const signatures = ["YQ==", "Yg==", "Yw==", "ZA=="].map(
      (value) => `data:image/png;base64,${value}`,
    );
    const order = record(
      "production_order",
      "restore-order",
      { pairs: 29, name: "منتج محفوظ" },
      { status: "received", createdAt: "2026-12-10T07:00:00Z" },
    );
    state.records.push(order);
    for (const [index, action] of [
      "record.disable",
      "record.restore",
      "record.disable",
      "record.restore",
    ].entries()) {
      const current = state.records.find((r) => r.id === order.id)!;
      state = applyCommand(
        state,
        {
          key: `cycle-${index}`,
          action,
          id: current.id,
          version: current.version,
          data: {
            reason: `سبب الدورة ${index + 1}`,
            signature: signatures[index],
          },
        },
        {
          id: index + 10,
          name: `أدمن ${index + 1}`,
          role: "admin",
          isActive: 1,
        },
        new Date(`2026-12-${15 + index}T08:00:00Z`),
      ).state;
    }
    const report = buildOperationsReport(state, "2026-12-15", "2026-12-18");
    expect(report.sections).toHaveLength(9);
    expect(report.sections.find((s) => s.id === "orders")!.rows).toEqual([]);
    expect(
      report.signedDocuments.map((s) => [s.reason, s.actorName, s.signature]),
    ).toEqual([
      ["سبب الدورة 1", "أدمن 1", signatures[0]],
      ["سبب الدورة 2", "أدمن 2", signatures[1]],
      ["سبب الدورة 3", "أدمن 3", signatures[2]],
      ["سبب الدورة 4", "أدمن 4", signatures[3]],
    ]);
    expect(report.metrics).toMatchObject({
      productionPairs: 0,
      stockInPairs: 0,
      invoiceAmount: 0,
    });
    const onlyRestore = buildOperationsReport(
      state,
      "2026-12-16",
      "2026-12-16",
    );
    expect(onlyRestore.signedDocuments).toHaveLength(1);
    expect(onlyRestore.signedDocuments[0]).toMatchObject({
      action: "record.restore",
      reason: "سبب الدورة 2",
      actorName: "أدمن 2",
      signature: signatures[1],
    });
  });
});

describe("تسميات الإنتاج وحد الهدر الدقيق", () => {
  it.each([
    [4, "ضمن الحد: أقل من 5%"],
    [5, "تنبيه: يساوي 5%"],
    [6, "تحذير: تجاوز 5%"],
  ])(
    "يعرض هدر %s من100 والإبر التالفة من نفس صورة إنهاء الإنتاج",
    (waste, expected) => {
      const state = machines();
      const batch = state.records.find((record) => record.kind === "batch")!;
      batch.data = {
        ...batch.data,
        needles: 3,
        yarnUsedGrams: 100,
        wasteGrams: waste,
      };
      const report = buildOperationsReport(state, day, day);
      expect(
        report.sections.find((section) => section.id === "production")!.rows[0]
          .values["إبر تالفة أثناء الإنتاج"],
      ).toBe(3);
      const quality = report.sections
        .find((section) => section.id === "plansQuality")!
        .rows.find((row) => row.values["النوع"] === "جودة التشغيل")!;
      expect(quality.values).toMatchObject({
        "النسبة %": waste,
        الحالة: expected,
      });
      expect(report.metrics.productionPairs).toBe(29);
    },
  );
});

describe("execution needles and private photo report", () => {
  it("keeps historical needles damaged and missing needlesUsed unknown; uses the finish event not current fields", () => {
    const state = machines();
    const batch = state.records.at(-1)!;
    batch.data = {
      ...batch.data,
      needles: 99,
      needlesUsed: 500,
      image: "private/operations/current.png",
    };
    state.events.push(
      event(batch, "finish-old", "batch.finish", "2026-12-14T21:00:00Z", {
        machineId: "m1",
        shiftId: "s1",
        name: "منتج الحدث",
        size: "M",
        color: "أزرق",
        firstPairs: 13,
        secondPairs: 1,
        needles: 3,
        endedAt: "1999-01-01T00:00:00Z",
        image: "private/operations/old.png",
      }),
    );
    state.events.push(
      event(
        batch,
        "finish-later",
        "batch.finish",
        "2026-12-16T08:00:00Z",
        {
          ...batch.data,
          needlesUsed: 7,
          firstPairs: 20,
          secondPairs: 1,
        },
        1,
        2,
      ),
    );
    const before = structuredClone(state);
    const report = buildOperationsReport(state, day, day);
    const production = report.sections.find(
      (section) => section.id === "production",
    )!;
    expect(report.metrics.productionPairs).toBe(14);
    expect(production.rows[0].values).toMatchObject({
      المنتج: "منتج الحدث",
      المقاس: "M",
      اللون: "أزرق",
      "أول (زوج)": 13,
      "إبر تالفة أثناء الإنتاج": 3,
      "عدد الإبر المستخدمة في الإنتاج": null,
    });
    expect(production.rows[0].image).toBe("private/operations/old.png");
    const html = renderOperationsReportHtml(report, "production");
    expect(html).toContain("عدد الإبر المستخدمة في الإنتاج");
    expect(html).toContain("غير محسوب / غير مسجل");
    expect(html).not.toContain("current.png");
    expect(html).not.toContain('src="private/');
    const printed = renderOperationsReportHtml(
      report,
      "production",
      new Map([
        [
          "private/operations/old.png",
          "https://authorized.test/old.png?token=1&ok=2",
        ],
      ]),
    );
    expect(printed).toContain(
      'src="https://authorized.test/old.png?token=1&amp;ok=2"',
    );
    expect(printed).toContain(`src="${signature}"`);
    expect(state).toEqual(before);
  });

  it.each([0, 8])(
    "prints an explicitly saved needlesUsed=%s independently of damaged needles",
    (needlesUsed) => {
      const state = machines(),
        batch = state.records.at(-1)!;
      state.events.push(
        event(batch, "finish", "batch.finish", `${day}T08:00:00Z`, {
          ...batch.data,
          needles: 2,
          needlesUsed,
        }),
      );
      const report = buildOperationsReport(state, day, day);
      expect(
        report.sections.find((section) => section.id === "production")!.rows[0]
          .values,
      ).toMatchObject({
        "إبر تالفة أثناء الإنتاج": 2,
        "عدد الإبر المستخدمة في الإنتاج": needlesUsed,
      });
      expect(
        report.sections.find((section) => section.id === "orderTimeline")!
          .rows[0].values["عدد الإبر المستخدمة في الإنتاج"],
      ).toBe(needlesUsed);
    },
  );

  it.each([
    "https://evil.test/image.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "private/operations/not-image.pdf",
  ])("never embeds arbitrary or non-raster execution image %s", (image) => {
    const state = machines(),
      batch = state.records.at(-1)!;
    state.events.push(
      event(batch, "finish", "batch.finish", `${day}T08:00:00Z`, {
        ...batch.data,
        image,
      }),
    );
    const html = renderOperationsReportHtml(
      buildOperationsReport(state, day, day),
      "production",
      new Map([[image, "javascript:alert(1)"]]),
    );
    expect(html).not.toContain(image);
    expect(html).not.toContain("javascript:");
  });
});
