import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { applyCommand, visibleState } from "../shared/operations-engine";
import type {
  OpData,
  OpEvent,
  OpMovement,
  OpRecord,
  OpSnapshot,
  OpState,
  RecordKind,
} from "../shared/operations-model";
import {
  buildCommercialReports,
  commercialBusinessDate,
  commercialMonthRange,
  renderCommercialReportHtml,
} from "../shared/operations-commercial-reports";
import {
  buildOperationsReport,
  calculateGoalProgress,
  renderOperationsReportHtml,
} from "../shared/operations-reports";
const today = "2026-12-19";
const identity = {
  name: "جوارب",
  size: "42",
  color: "أزرق",
  colorNumber: "B17",
  grade: "first",
  barcode: "S-1",
};
function record(
  kind: RecordKind,
  id: string,
  data: OpData = {},
  overrides: Partial<OpRecord> = {},
): OpRecord {
  return {
    id,
    kind,
    reference: `REF-${id}`,
    status:
      (
        {
          invoice: "issued",
          collection: "collected",
          return: "received",
          sales_dispatch: "dispatched",
        } as Record<string, string>
      )[kind] ?? "active",
    version: 1,
    ownerId: 7,
    assigneeId: null,
    createdAt: "2026-12-01T08:00:00Z",
    updatedAt: "2026-12-19T08:00:00Z",
    data,
    ...overrides,
  };
}
function invoice(id = "invoice", data: OpData = {}) {
  return record("invoice", id, {
    commercialWorkflowVersion: 2,
    customerId: "customer",
    customer: { name: "عميل" },
    salespersonId: 7,
    invoiceNumber: `INV-${id}`,
    invoiceDate: "2026-12-01",
    dueDate: "2026-12-10",
    paymentMethod: "credit",
    amount: 100,
    pairs: 24,
    ...data,
  });
}
function receipt(id = "receipt", data: OpData = {}) {
  return record("collection", id, {
    commercialWorkflowVersion: 2,
    customerId: "customer",
    customer: { name: "عميل" },
    salespersonId: 7,
    receiptNumber: `R-${id}`,
    receiptDate: "2026-12-15",
    amount: 40,
    method: "cash",
    invoiceId: "invoice",
    ...data,
  });
}
function goal(
  id: string,
  type: "sales" | "collection",
  month = "2026-12",
  data: OpData = {},
) {
  return record(
    "goal",
    id,
    {
      goalType: type,
      startDate: `${month}-01`,
      endDate: commercialMonthRange(month).to,
      target: 1000,
      assigneeId: 7,
      ...data,
    },
    { assigneeId: 7 },
  );
}
function state(...records: OpRecord[]): OpState {
  return { records, events: [], movements: [], revision: 1 };
}
function event(
  r: OpRecord,
  action: string,
  date = today,
  data: OpData = {},
  actorId = 9,
): OpEvent {
  return {
    id: `${r.id}-${action}-${date}`,
    key: `${r.id}-${action}`,
    action,
    recordId: r.id,
    recordKind: r.kind,
    at: `${date}T08:00:00Z`,
    version: 2,
    actorId,
    actorName: `Actor-${actorId}`,
    signature: "data:image/png;base64,YQ==",
    snapshot: { ...r.data, ...data },
  };
}
function movement(
  id: string,
  recordId: string,
  pairs: number,
  type: OpMovement["type"] = "sale",
  data: Partial<OpMovement> = {},
): OpMovement {
  return {
    id,
    key: id,
    recordId,
    pairs,
    type,
    at: "2026-12-10T08:00:00Z",
    actorId: 8,
    batchId: null,
    ...identity,
    grade: "first",
    salesOrderId: "order",
    salesLineIndex: 0,
    ...data,
  };
}
function correction(
  original: OpRecord,
  date: string,
  account: "sales" | "returns" | "collections",
  amount = -original.data.amount,
): OpRecord {
  return record(
    "correction",
    `fix-${original.id}`,
    {
      originalId: original.id,
      targetId: original.id,
      originalSnapshot: structuredClone(original),
      originalKind: original.kind,
      effect: "void",
      mode: "cancel",
      correctedAt: `${date}T08:00:00Z`,
      reason: "سبب تصحيح موثق",
      financialEffects: [{ account, amount, originalRecordId: original.id }],
    },
    { status: "applied" },
  );
}
function build(
  s: OpState,
  from = "2026-12-01",
  to = today,
  options: Parameters<typeof buildCommercialReports>[3] = {},
) {
  return buildCommercialReports(s, from, to, {
    now: new Date("2026-12-19T12:00:00Z"),
    ...options,
  });
}
const section = (r: ReturnType<typeof build>, id: string) =>
  r.sections.find((s) => s.id === id)!;

describe("Commercial reports: actual business dates", () => {
  it("preserves date-only values and shifts zoned instants at Riyadh month end", () => {
    expect(commercialBusinessDate("2026-11-30")).toBe("2026-11-30");
    expect(commercialBusinessDate("2026-11-30T20:59:59Z")).toBe("2026-11-30");
    expect(commercialBusinessDate("2026-11-30T21:00:00Z")).toBe("2026-12-01");
    expect(commercialBusinessDate("2026-02-30")).toBeNull();
    expect(commercialBusinessDate("2026-12-19T12:00:00")).toBeNull();
    expect(commercialBusinessDate("bad")).toBeNull();
    expect(commercialMonthRange("2028-02")).toEqual({
      from: "2028-02-01",
      to: "2028-02-29",
    });
    expect(() => commercialMonthRange("2026-13")).toThrow();
  });
  it("uses actual receipt date before saved/event dates and excludes future receipts from debt and goals", () => {
    const s = state(
      invoice(),
      receipt("old", {
        receiptDate: "2026-11-30",
        savedAt: `${today}T12:00:00Z`,
        amount: 10,
      }),
      receipt("future", { receiptDate: "2026-12-20", amount: 90 }),
      goal("cg", "collection"),
    );
    const r = build(s);
    expect(r.totals.collectionAmount).toBe(0);
    expect(r.debts[0].outstanding).toBe(90);
    expect(r.monthlyGoals[0].achieved).toBe(0);
    expect(JSON.stringify(section(r, "commercialCollections"))).not.toContain(
      "R-future",
    );
    expect(
      buildOperationsReport(s, "2026-12-01", today).metrics.collectionAmount,
    ).toBe(0);
    expect(
      calculateGoalProgress(s.records[3], s, new Date(`${today}T12:00:00Z`))
        .achieved,
    ).toBe(0);
  });
  it("continues to count historical invoices and receipts without migrating or mutating records", () => {
    const s = state(
      invoice("old", {
        commercialWorkflowVersion: undefined,
        paymentMethod: undefined,
        invoiceDate: today,
      }),
      receipt("old-r", {
        commercialWorkflowVersion: undefined,
        receiptDate: undefined,
        savedAt: `${today}T08:00:00Z`,
        invoiceId: undefined,
      }),
    );
    const before = structuredClone(s);
    const r = build(s);
    expect(r.totals).toMatchObject({
      invoiceAmount: 100,
      collectionAmount: 40,
      creditDebt: 0,
      unallocatedReceipts: 40,
    });
    expect(section(r, "commercialUnknownTerms").rows).toHaveLength(1);
    expect(s).toEqual(before);
  });
  it("rejects invalid period and as-of days; invalid explicit receipt date is not replaced by createdAt", () => {
    expect(() => build(state(), "2026-12-20", today)).toThrow();
    expect(() => build(state(), "2026-02-30", today)).toThrow();
    expect(() =>
      build(state(), "2026-12-01", today, { asOf: "2026-02-30" }),
    ).toThrow();
    expect(
      build(state(receipt("invalid", { receiptDate: "2026-02-30" }))).totals
        .collectionAmount,
    ).toBe(0);
  });
});

describe("Commercial debt: explicit same-customer allocations only", () => {
  it("shows partial credit payment, correct aging and no guessed allocation from unrelated receipts", () => {
    const r = build(
      state(
        invoice(),
        receipt(),
        receipt("unallocated", { invoiceId: undefined, amount: 50 }),
        receipt("wrong-customer", { customerId: "other", amount: 20 }),
      ),
    );
    expect(r.debts[0]).toMatchObject({
      invoiceAmount: 100,
      allocatedReceipts: 40,
      appliedReceipts: 40,
      outstanding: 60,
      overpayment: 0,
      daysOverdue: 9,
      bucket: "1_30",
    });
    expect(r.totals.unallocatedReceipts).toBe(70);
    expect(section(r, "commercialUnallocated").rows).toHaveLength(2);
  });
  it("never makes cash or transfer invoices credit debt merely because no receipt exists", () => {
    const r = build(
      state(
        invoice("cash", { paymentMethod: "cash" }),
        invoice("transfer", { paymentMethod: "transfer" }),
        invoice("credit", { paymentMethod: "credit" }),
      ),
    );
    expect(r.debts.map((d) => d.invoiceId)).toEqual(["credit"]);
    expect(r.totals.creditDebt).toBe(100);
  });
  it("caps applied receipts at balance and visualizes overpayment separately without negative debt", () => {
    const r = build(
      state(
        invoice(),
        receipt("p1", { amount: 80 }),
        receipt("p2", { amount: 50 }),
      ),
    );
    expect(r.debts[0]).toMatchObject({
      allocatedReceipts: 130,
      appliedReceipts: 100,
      outstanding: 0,
      overpayment: 30,
    });
    expect(r.totals.unallocatedReceipts).toBe(30);
    expect(
      section(r, "commercialUnallocated").rows[0].values[
        "غير مخصص / زيادة (ريال)"
      ],
    ).toBe(30);
    expect(renderCommercialReportHtml(r)).toContain(
      "زيادة لا تجعل الدين سالبًا",
    );
  });
  it("missing due date remains unknown, not zero; due today and every aging boundary are exact", () => {
    const rows = [
      invoice("unknown", { dueDate: undefined }),
      invoice("today", { dueDate: today }),
      invoice("30", { dueDate: "2026-11-19" }),
      invoice("31", { dueDate: "2026-11-18" }),
      invoice("60", { dueDate: "2026-10-20" }),
      invoice("61", { dueDate: "2026-10-19" }),
      invoice("90", { dueDate: "2026-09-20" }),
      invoice("91", { dueDate: "2026-09-19" }),
    ];
    const r = build(state(...rows));
    expect(r.debts.map((d) => d.bucket)).toEqual([
      "unknown",
      "not_due",
      "1_30",
      "31_60",
      "31_60",
      "61_90",
      "61_90",
      "over_90",
    ]);
    expect(r.debts[0].daysOverdue).toBeNull();
    expect(r.debts[1].daysOverdue).toBe(0);
  });
  it("as-of debt is cumulative and independent from activity from/to, with future invoice excluded", () => {
    const s = state(
      invoice(),
      receipt(),
      invoice("future-invoice", { invoiceDate: "2026-12-20" }),
    );
    const r = build(s, today, today, { asOf: "2026-12-14" });
    expect(r.totals.invoiceAmount).toBe(0);
    expect(r.debts.map((d) => d.invoiceId)).toEqual(["invoice"]);
    expect(r.debts[0].outstanding).toBe(100);
    expect(build(s).debts[0].outstanding).toBe(60);
  });
  it("unknown amount stays unknown rather than displaying a fake zero balance", () => {
    const r = build(state(invoice("unknown", { amount: undefined })));
    expect(r.debts[0].outstanding).toBeNull();
    expect(section(r, "commercialDebts").totals["أرصدة غير محسوبة"]).toBe(1);
  });
});

describe("Orders, dispatch and invoices remain separate", () => {
  it("filed/rejected rows preserve signed manager provenance without financial effects", () => {
    const order = record(
      "sales_order",
      "filed",
      {
        commercialWorkflowVersion: 2,
        customerId: "customer",
        lines: [{ ...identity, pairs: 29 }],
        reason: "سقف العميل",
        rejectedBy: 9,
        rejectedByName: "مدير",
        rejectedAt: "2026-12-10T08:00:00Z",
        rejectionSignature: "signed",
      },
      { status: "filed" },
    );
    const s = state(order, goal("sg", "sales"));
    s.events.push(
      event(order, "sales.reject", "2026-12-10", {}, 9),
      event(order, "sales.file", "2026-12-11", {}, 7),
    );
    const r = build(s);
    const rows = section(r, "commercialOrders").rows;
    expect(rows).toHaveLength(2);
    expect(rows[1].values).toMatchObject({
      "المدير / صاحب القرار": "Actor-9",
      "منفذ الإجراء المعروض": "Actor-7",
      "سبب الرفض / الأرشفة": "سقف العميل",
      "توقيع قرار المدير": "موثق",
    });
    expect(r.totals.invoiceAmount).toBe(0);
    expect(r.monthlyGoals[0].achieved).toBe(0);
    expect(r.debts).toEqual([]);
  });
  it("compares actual linked lines and movements with name/size/color/color number and dozens+pairs", () => {
    const order = record(
      "sales_order",
      "order",
      {
        customerId: "customer",
        lines: [
          { ...identity, pairs: 29 },
          { ...identity, colorNumber: "B18", pairs: 12 },
        ],
      },
      { status: "partial" },
    );
    const dispatch = record("sales_dispatch", "dispatch", {
      saleId: "order",
      customerId: "customer",
      amount: 999,
      pairs: 18,
      lines: [{ ...identity, index: 0, pairs: 18 }],
    });
    const s = state(
      order,
      dispatch,
      invoice("invoice", {
        saleId: "order",
        pairs: 12,
        lines: [{ ...identity, index: 0, pairs: 12 }],
      }),
    );
    s.movements.push(movement("sale", "dispatch", 18));
    const r = build(s);
    expect(r.totals.invoiceAmount).toBe(100);
    const rows = section(r, "commercialReconciliation").rows;
    expect(rows[0].values).toMatchObject({
      "رقم اللون": "B17",
      "المطلوب (زوج)": 29,
      "المصروف بحركات فعلية (زوج)": 18,
      "المفوتر بعد التصحيح (زوج)": 12,
      "المطلوب (درزن وباقي)": "2 درزن و5 زوج",
      "فرق المطلوب والصرف (زوج)": 11,
      "فرق الصرف والفوترة (زوج)": 6,
    });
    expect(rows[1].values).toMatchObject({
      "رقم اللون": "B18",
      "المطلوب (زوج)": 12,
      "المصروف بحركات فعلية (زوج)": 0,
      "المفوتر بعد التصحيح (زوج)": 0,
    });
    expect(rows[0].sources.some((s) => s.movementId === "sale")).toBe(true);
  });
  it("never guesses order linkage from customer/product names or assigns unbroken invoice totals to a line", () => {
    const order = record("sales_order", "order", {
      customerId: "customer",
      lines: [{ ...identity, pairs: 29 }],
    });
    const s = state(
      order,
      invoice("external", { pairs: 24, lines: [], ...identity }),
      invoice("total-only", { saleId: "order", lines: [], pairs: 10 }),
    );
    const r = build(s);
    const rows = section(r, "commercialReconciliation").rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].values["المفوتر بعد التصحيح (زوج)"]).toBeNull();
    expect(rows[0].values["فرق الصرف والفوترة (زوج)"]).toBeNull();
    expect(rows[1].values["المفوتر بعد التصحيح (زوج)"]).toBe(10);
    expect(JSON.stringify(rows)).not.toContain("REF-external");
  });
  it("requires actual movement not dispatch quantity or mutable deliveredPairs as proof of stock output", () => {
    const s = state(
      record("sales_order", "order", {
        lines: [{ ...identity, pairs: 24, deliveredPairs: 24 }],
      }),
      record("sales_dispatch", "dispatch", {
        saleId: "order",
        lines: [{ index: 0, ...identity, pairs: 24 }],
        pairs: 24,
      }),
    );
    expect(
      section(build(s), "commercialReconciliation").rows[0].values[
        "المصروف بحركات فعلية (زوج)"
      ],
    ).toBeNull();
    expect(
      section(build(s), "commercialReconciliation").rows[0].values[
        "فرق المطلوب والصرف (زوج)"
      ],
    ).toBeNull();
  });
});

describe("Signed financial corrections and returns", () => {
  it("preserves original historical day and applies cancellation to debt and goals on correction date", () => {
    const original = invoice("invoice", {
      planId: "sg",
      invoiceDate: "2026-12-01",
    });
    const fix = correction(original, "2026-12-15", "sales");
    const s = state({ ...original, status: "void" }, fix, goal("sg", "sales"));
    s.events.push(event(fix, "record.correct", "2026-12-15"));
    expect(build(s, "2026-12-01", "2026-12-01").totals.invoiceAmount).toBe(100);
    expect(build(s, "2026-12-15", "2026-12-15").totals.invoiceAmount).toBe(
      -100,
    );
    expect(build(s, "2026-12-01", "2026-12-14").debts[0].outstanding).toBe(100);
    const after = build(s);
    expect(after.debts[0].outstanding).toBe(0);
    expect(after.monthlyGoals[0].achieved).toBe(0);
    expect(
      after.monthlyGoals[0].sources.some(
        (s) => s.eventId === fix.id + "-record.correct-2026-12-15",
      ),
    ).toBe(true);
  });
  it("correcting a receipt restores its allocated debt without erasing receipt history", () => {
    const original = receipt();
    const s = state(
      invoice(),
      { ...original, status: "void" },
      correction(original, "2026-12-17", "collections"),
      goal("cg", "collection"),
    );
    expect(build(s, "2026-12-01", "2026-12-16").debts[0].outstanding).toBe(60);
    expect(build(s).debts[0].outstanding).toBe(100);
    expect(build(s).monthlyGoals[0].achieved).toBe(0);
    expect(build(s, "2026-12-15", "2026-12-15").totals.collectionAmount).toBe(
      40,
    );
  });
  it("deducts received explicit same-customer returns, not rejected returns or guessed allocations", () => {
    const returned = record("return", "returned", {
      invoiceId: "invoice",
      customerId: "customer",
      invoiceDate: "2026-12-12",
      amount: 20,
      pairs: 4,
    });
    const rejected = record(
      "return",
      "rejected",
      {
        invoiceId: "invoice",
        customerId: "customer",
        invoiceDate: "2026-12-12",
        amount: 500,
      },
      { status: "rejected" },
    );
    const s = state(
      invoice(),
      receipt(),
      returned,
      rejected,
      goal("sg", "sales"),
    );
    const r = build(s);
    expect(r.totals.netSalesAmount).toBe(80);
    expect(r.debts[0]).toMatchObject({ returnedAmount: 20, outstanding: 40 });
    expect(r.monthlyGoals[0].achieved).toBe(80);
    const fix = correction(returned, "2026-12-18", "returns");
    s.records.push(fix);
    returned.status = "void";
    expect(build(s).totals.netSalesAmount).toBe(100);
    expect(build(s).debts[0].outstanding).toBe(60);
  });
  it("quantity corrections show actual stock compensation and full invoice reversal separately", () => {
    const original = invoice("invoice", {
      saleId: "order",
      lines: [{ ...identity, index: 0, pairs: 24 }],
    });
    const fix = correction(original, "2026-12-15", "sales");
    const s = state(
      record("sales_order", "order", { lines: [{ ...identity, pairs: 29 }] }),
      { ...original, status: "void" },
      fix,
    );
    s.movements.push(
      movement("out", "invoice", 24),
      movement("compensate", fix.id, 24, "correction_in", {
        correctionId: fix.id,
        originalMovementId: "out",
        at: "2026-12-15T08:00:00Z",
      }),
    );
    const r = section(build(s), "commercialReconciliation").rows[0];
    expect(r.values).toMatchObject({
      "المصروف بحركات فعلية (زوج)": 24,
      "المفوتر بعد التصحيح (زوج)": 0,
      "تعويض وارد (زوج)": 24,
      "صافي الخروج الفعلي (زوج)": 0,
    });
  });
});

describe("Monthly assigned actor goals", () => {
  it("counts each invoice once regardless of line count and chooses invoice/receipt month in Riyadh", () => {
    const s = state(
      goal("sg", "sales"),
      goal("cg", "collection"),
      invoice("invoice", {
        invoiceDate: "2026-11-30T21:00:00Z",
        lines: [
          { ...identity, index: 0, pairs: 12 },
          { ...identity, index: 1, pairs: 12 },
        ],
      }),
      receipt("receipt", { receiptDate: "2026-12-01" }),
      invoice("prior", { invoiceDate: "2026-11-30", amount: 500 }),
      invoice("other", { salespersonId: 8, amount: 900 }),
    );
    const r = build(s);
    expect(r.monthlyGoals.map((g) => [g.goalId, g.achieved])).toEqual([
      ["sg", 100],
      ["cg", 40],
    ]);
  });
  it("switches month by date without clearing stored targets or earlier history", () => {
    const s = state(
      goal("nov", "sales", "2026-11"),
      goal("dec", "sales"),
      invoice("nov-invoice", { invoiceDate: "2026-11-30", amount: 75 }),
      invoice(),
    );
    const before = structuredClone(s);
    expect(
      build(s, "2026-11-01", "2026-11-30", { month: "2026-11" })
        .monthlyGoals[0],
    ).toMatchObject({ goalId: "nov", achieved: 75, target: 1000 });
    expect(build(s).monthlyGoals[0]).toMatchObject({
      goalId: "dec",
      achieved: 100,
      target: 1000,
    });
    expect(s).toEqual(before);
  });
  it("a current-month correction of a prior-month invoice affects current goal, not old month history", () => {
    const original = invoice("old", {
      invoiceDate: "2026-11-25",
      planId: "nov",
    });
    const s = state(
      { ...original, status: "void" },
      correction(original, "2026-12-12", "sales"),
      goal("nov", "sales", "2026-11"),
      goal("dec", "sales"),
    );
    expect(build(s).monthlyGoals[0]).toMatchObject({
      goalId: "dec",
      achieved: -100,
    });
    expect(
      build(s, "2026-11-01", "2026-11-30", { month: "2026-11" })
        .monthlyGoals[0],
    ).toMatchObject({ goalId: "nov", achieved: 100 });
  });
  it("does not duplicate ambiguous goals and honors explicit current-month plan assignment", () => {
    const s = state(goal("a", "sales"), goal("b", "sales"), invoice());
    expect(build(s).monthlyGoals.map((g) => g.achieved)).toEqual([0, 0]);
    expect(build(s).monthlyGoals[0].notes.join()).toContain("أكثر من هدف");
    s.records[2].data.planId = "b";
    expect(build(s).monthlyGoals.map((g) => g.achieved)).toEqual([0, 100]);
  });
});

describe("Authorization, full report integration and real print paths", () => {
  it("refuses denied snapshot details and never resolves private movement-only documents", () => {
    const s = state(invoice(), receipt());
    const denied = {
      ...s,
      permissions: ["production"],
      serverTime: `${today}T12:00:00Z`,
      staff: [],
    } as OpSnapshot;
    const r = build(denied);
    expect(r.sections.every((s) => !s.rows.length)).toBe(true);
    expect(renderCommercialReportHtml(r)).not.toContain("INV-invoice");
    const restricted = visibleState(s, {
      id: 99,
      name: "Other",
      role: "user",
      department: "sales",
      isActive: 1,
    });
    expect(build(restricted).debts).toEqual([]);
    const movementsOnly = state();
    movementsOnly.movements.push(
      movement("redacted", "", 24, "sale", {
        actorId: 0,
        salesOrderId: undefined,
        salesLineIndex: undefined,
      }),
    );
    expect(
      section(build(movementsOnly), "commercialReconciliation").rows,
    ).toEqual([]);
  });
  it("adds all commercial sections to full reports, preserves machine filter behavior and new invoice signatures", () => {
    const inv = invoice();
    const s = state(inv, receipt());
    s.events.push(event(inv, "invoice.save", today));
    const full = buildOperationsReport(s, "2026-12-01", today);
    expect(full.sections.some((s) => s.id === "commercialDebts")).toBe(true);
    expect(full.sections.some((s) => s.id === "commercialReconciliation")).toBe(
      true,
    );
    expect(
      full.metricCards.find((m) => m.id === "netSalesAmount")?.sources[0]
        .action,
    ).toBe("invoice.save");
    expect(renderOperationsReportHtml(full)).toContain("مديونية الآجل");
    const filtered = buildOperationsReport(s, "2026-12-01", today, {
      machineId: "unknown",
    });
    expect(filtered.metrics.invoiceAmount).toBe(0);
    expect(filtered.sections.some((s) => s.id === "commercialDebts")).toBe(
      false,
    );
  });
  it("prints all rows/source references, from/to/as-of/month and escapes user text", () => {
    const s = state(
      ...Array.from({ length: 35 }, (_, i) =>
        invoice(`i${i}`, {
          customer: { name: i === 0 ? '<script>alert("x")</script>' : "عميل" },
        }),
      ),
    );
    const r = build(s);
    const html = renderCommercialReportHtml(r);
    expect(html).toContain("INV-i34");
    expect(html).toContain("REF-i34");
    expect(html).toContain("2026-12-01");
    expect(html).toContain(today);
    expect(html).toContain("تاريخ الرصيد");
    expect(html).toContain("شهر الأهداف");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    const ui = readFileSync(
      "components/operations-commercial/commercial-reports.tsx",
      "utf8",
    );
    expect(ui).toContain("export function CommercialReportsPanel");
    expect(ui).toContain('icon="print"');
    expect(ui).toContain("renderCommercialReportHtml(report, section.id)");
    expect(ui).toContain("تقدم الشهر الحالي");
    expect(ui).not.toContain("run({");
  });
  it("keeps disabled customer/invoice/receipt originals in accounting totals and debt", () => {
    const customer = record("customer", "customer", {
      name: "عميل معطل",
      adminLifecycle: { state: "disabled" },
    });
    const inv = invoice("invoice", { adminLifecycle: { state: "disabled" } });
    const rec = receipt("receipt", { adminLifecycle: { state: "disabled" } });
    const r = build(state(customer, inv, rec));
    expect(r.totals).toMatchObject({
      invoiceAmount: 100,
      collectionAmount: 40,
      creditDebt: 60,
    });
    expect(r.debts[0].outstanding).toBe(60);
  });
  it("reports actual reducer-issued invoice and receipt, then signed correction without any live DB", () => {
    const actor = {
      id: 7,
      name: "مندوب التقرير",
      role: "user",
      department: "sales",
      isActive: 1,
    };
    const admin = { id: 9, name: "مدير التصحيح", role: "admin", isActive: 1 };
    const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="520" height="180"><rect width="100%" height="100%" fill="white"/><path d="M1 1 L20 20" fill="none" stroke="black"/></svg>')}`;
    const file = {
      key: "private/operations/7/report-proof.png",
      name: "report-proof.png",
      mime: "image/png",
      size: 120,
    };
    const options = { orderMediaFiles: new Map([[file.key, file]]) };
    let s = state(
      record("customer", "customer", {
        name: "عميل اختبار التقرير",
        phone: "0500000000",
        directorySource: "manual",
      }),
      goal("sg", "sales"),
      goal("cg", "collection"),
    );
    const saved = applyCommand(
      s,
      {
        key: "report-test-invoice",
        action: "invoice.save",
        data: {
          customerId: "customer",
          invoiceNumber: "REPORT-ACTUAL-1",
          invoiceDate: today,
          amount: 120,
          pairs: 29,
          paymentMethod: "credit",
          dueDate: today,
          attachments: [file],
          signature,
        },
      },
      actor,
      new Date(`${today}T08:00:00Z`),
      options,
    );
    s = saved.state;
    const collected = applyCommand(
      s,
      {
        key: "report-test-collection",
        action: "collection.save",
        data: {
          customerId: "customer",
          invoiceId: saved.record!.id,
          amount: 45,
          method: "cash",
          receiptNumber: "REPORT-RECEIPT-1",
          receiptDate: today,
          receiptAttachments: [file],
          signature,
        },
      },
      actor,
      new Date(`${today}T09:00:00Z`),
      options,
    );
    s = collected.state;
    expect(build(s).totals).toMatchObject({
      invoiceAmount: 120,
      collectionAmount: 45,
      creditDebt: 75,
    });
    expect(build(s).monthlyGoals.map((g) => g.achieved)).toEqual([120, 45]);
    expect(
      build(s).sections.find((s) => s.id === "commercialInvoices")!.rows[0]
        .sources[0].action,
    ).toBe("invoice.save");
    const corrected = applyCommand(
      s,
      {
        key: "report-test-correct",
        action: "record.correct",
        id: collected.record!.id,
        version: collected.record!.version,
        data: { reason: "إلغاء سند اختبار مع حفظ الأصل", signature },
      },
      admin,
      new Date(`${today}T10:00:00Z`),
      options,
    );
    expect(build(corrected.state).totals).toMatchObject({
      invoiceAmount: 120,
      collectionAmount: 0,
      creditDebt: 120,
    });
    expect(build(corrected.state).monthlyGoals.map((g) => g.achieved)).toEqual([
      120, 0,
    ]);
    expect(
      calculateGoalProgress(
        s.records.find((r) => r.id === "sg")!,
        corrected.state,
        new Date(`${today}T12:00:00Z`),
      ).achieved,
    ).toBe(120);
  });
});
