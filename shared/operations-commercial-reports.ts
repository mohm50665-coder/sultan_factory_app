import type {
  OpData,
  OpEvent,
  OpRecord,
  OpState,
  OpMovement,
} from "./operations-model";

import { goalReceiptIsCurrent } from "./operations-goals";

// Deliberately independent of operations-reports.ts: that module consumes these
// structural sections. Never resolve a document outside the authorized snapshot.
export interface CommercialSource {
  recordId: string;
  reference: string;
  kind: string;
  date: string;
  eventId?: string;
  movementId?: string;
  actorId?: number;
  actorName?: string;
  signature?: string;
  version?: number;
  action?: string;
  at?: string;
}
export interface CommercialRow {
  id: string;
  values: Record<string, string | number | null>;
  sources: CommercialSource[];
}
export interface CommercialSection {
  id: string;
  title: string;
  columns: string[];
  rows: CommercialRow[];
  totals: Record<string, number | null>;
}
export interface CommercialDebt {
  invoiceId: string;
  customerId: string;
  invoiceAmount: number | null;
  returnedAmount: number | null;
  allocatedReceipts: number | null;
  appliedReceipts: number | null;
  outstanding: number | null;
  overpayment: number | null;
  dueDate: string | null;
  daysOverdue: number | null;
  bucket: "not_due" | "1_30" | "31_60" | "61_90" | "over_90" | "unknown";
  sources: CommercialSource[];
}
export interface CommercialMonthlyGoal {
  goalId: string;
  actorId: number | null;
  month: string;
  target: number | null;
  achieved: number;
  remaining: number | null;
  percent: number | null;
  from: string;
  to: string;
  sources: CommercialSource[];
  notes: string[];
  metrics?: GoalProgressMetric[];
  excess?: number;
  difference?: number;
  excessPercent?: number | null;
}
/** Quantity stays in pairs. Money is rounded to two decimals, never allocated by quantity. */
export interface GoalProgressMetric {
  key: string;
  label: string;
  target: number;
  achieved: number;
  remaining: number;
  excess: number;
  /** Signed achieved minus target; negative means shortage. */
  difference: number;
  percent: number | null;
  excessPercent: number | null;
  unit: string;
  sources: CommercialSource[];
  sourceIds: string[];
}
export interface CommercialReport {
  from: string;
  to: string;
  asOf: string;
  month: string;
  sections: CommercialSection[];
  debts: CommercialDebt[];
  monthlyGoals: CommercialMonthlyGoal[];
  notes: string[];
  totals: {
    invoiceAmount: number;
    returnAmount: number;
    netSalesAmount: number;
    collectionAmount: number;
    creditDebt: number;
    unallocatedReceipts: number;
  };
}
const text = (v: unknown): string => (v == null ? "" : String(v));
const num = (v: unknown): number | null => {
  if ((typeof v !== "number" && typeof v !== "string") || text(v).trim() === "")
    return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const qty = (v: unknown) => {
  const n = num(v);
  return n !== null && Number.isSafeInteger(n) ? n : null;
};
const round = (n: number) => Number(n.toFixed(6));
const sum = (ns: number[]) => round(ns.reduce((a, b) => a + b, 0));
const knownSum = (ns: (number | null)[]): number | null =>
  ns.every((n) => n !== null) ? sum(ns as number[]) : null;
const safe = (r: OpRecord) => r.data.adminLifecycle?.state !== "deleted";
const inactive = new Set([
  "draft",
  "pending",
  "sent",
  "rejected",
  "filed",
  "cancelled",
  "canceled",
  "void",
]);
const issued = (r: OpRecord) => !inactive.has(r.status);

/** Date-only means an unchanged business day; zoned timestamps are Riyadh days. */
export function commercialBusinessDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(d.getTime()) &&
      d.toISOString().slice(0, 10) === value
      ? value
      : null;
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ||
    !/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ||
    !commercialBusinessDate(value.slice(0, 10))
  )
    return null;
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}
export function commercialMonthRange(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month) || !commercialBusinessDate(`${month}-01`))
    throw new RangeError("اختر شهرًا صحيحًا بصيغة YYYY-MM.");
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return { from: `${month}-01`, to: d.toISOString().slice(0, 10) };
}
export const commercialPairsText = (n: number | null): string | null =>
  n === null
    ? null
    : `${n < 0 ? "−(" : ""}${Math.floor(Math.abs(n) / 12)} درزن و${Math.abs(n) % 12} زوج${n < 0 ? ")" : ""}`;
const inside = (d: string | null, from: string, to: string) =>
  d !== null && d >= from && d <= to;
const unique = (sources: CommercialSource[]) => [
  ...new Map(
    sources.map((s) => [
      `${s.recordId}:${s.eventId ?? ""}:${s.movementId ?? ""}:${s.date}`,
      s,
    ]),
  ).values(),
];
const source = (
  r: OpRecord,
  date: string,
  e?: OpEvent,
  m?: OpMovement,
): CommercialSource => ({
  recordId: r.id,
  reference: r.reference,
  kind: r.kind,
  date,
  actorId: e?.actorId ?? r.ownerId,
  version: e?.version ?? r.version,
  ...(e
    ? {
        eventId: e.id,
        signature: e.signature,
        actorName: e.actorName,
        action: e.action,
        at: e.at,
      }
    : {}),
  ...(m ? { movementId: m.id, actorId: m.actorId } : {}),
});
const eventsFor = (state: OpState, r: OpRecord, action?: string) =>
  state.events
    .filter(
      (e) =>
        e.recordId === r.id &&
        e.recordKind === r.kind &&
        (!action || e.action === action),
    )
    .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version);
const eventFor = (state: OpState, r: OpRecord, action: string) =>
  eventsFor(state, r, action).at(-1);
const invoiceEvent = (s: OpState, r: OpRecord) =>
  eventFor(s, r, "invoice.save") ??
  eventFor(s, r, "sales.deliver") ??
  (r.data.correctionId ? eventFor(s, r, "record.correct") : undefined);
function movementSource(
  state: OpState,
  r: OpRecord,
  m: OpMovement,
): CommercialSource {
  const action = {
    sale: "sales.deliver",
    return: "return.receive",
    correction_in: "record.correct",
    correction_out: "record.correct",
    in: "stock.receive",
  }[m.type];
  const key = m.key.replace(/#movement-\d+$/, "");
  const matches = eventsFor(state, r).filter(
    (e) =>
      e.action === action &&
      e.actorId === m.actorId &&
      Date.parse(e.at) === Date.parse(m.at) &&
      (e.key === key || e.key.startsWith(`${key}#`)),
  );
  return source(
    r,
    commercialBusinessDate(m.at)!,
    matches.length === 1 ? matches[0] : undefined,
    m,
  );
}
export function commercialReceiptDate(
  r: OpRecord,
  state: OpState,
): string | null {
  // Invalid explicitly saved dates are unknown, not silently replaced by creation.
  if (r.data.receiptDate != null)
    return commercialBusinessDate(r.data.receiptDate);
  return (
    commercialBusinessDate(r.data.savedAt) ??
    commercialBusinessDate(
      eventFor(state, r, "collection.save")?.at ?? r.createdAt,
    )
  );
}
const customerId = (r: OpRecord): string =>
  text(r.data.customerId ?? r.data.customer?.id);
const saleId = (r: OpRecord): string =>
  text(r.data.saleId ?? r.data.salesOrderId ?? r.data.orderId);
const invoiceId = (r: OpRecord): string =>
  text(r.data.invoiceId ?? r.data.originalInvoiceId);
const sameCustomer = (a: OpRecord, b: OpRecord) =>
  !!customerId(a) && customerId(a) === customerId(b);
const actorId = (r: OpRecord, state: OpState) => {
  const invoice =
    r.kind === "return"
      ? state.records.find((i) => i.kind === "invoice" && i.id === invoiceId(r))
      : undefined;
  const order = state.records.find(
    (o) => o.id === saleId(r) && o.kind === "sales_order",
  );
  return Number(
    r.data.salespersonId ??
      r.data.responsibleId ??
      r.data.representativeId ??
      invoice?.data.salespersonId ??
      invoice?.data.responsibleId ??
      invoice?.ownerId ??
      (r.kind === "invoice" ? order?.ownerId : undefined) ??
      r.ownerId,
  );
};
const lines = (r: OpRecord): OpData[] =>
  Array.isArray(r.data.lines) ? r.data.lines : [];
const identity = (d: OpData) =>
  [d.name, d.size, d.color, d.colorNumber, d.grade, d.barcode]
    .map(text)
    .join(" / ");
const methodName = (v: unknown) =>
  ({
    cash: "نقدي",
    transfer: "تحويل",
    credit: "آجل",
    network: "شبكة",
    receipt: "إيصال",
  })[text(v)] ?? "غير مسجل";
const statusName = (v: string) =>
  ({
    approved_returned: "معتمد — أعيد لصاحب الطلب",
    approved: "معتمد — أرسل للمستودع",
    rejected: "مرفوض",
    filed: "مرفوض مؤرشف — بلا أثر مالي أو مخزني",
    partial: "صرف جزئي",
    delivered: "مصروف",
    draft: "مسودة",
    sent: "مرسل للاعتماد",
  })[v] ?? v;
const row = (
  id: string,
  values: CommercialRow["values"],
  sources: CommercialSource[],
): CommercialRow => ({ id, values, sources: unique(sources) });
const section = (
  id: string,
  title: string,
  rows: CommercialRow[],
  totals: CommercialSection["totals"] = {},
): CommercialSection => ({
  id,
  title,
  rows,
  totals,
  columns: [...new Set(rows.flatMap((r) => Object.keys(r.values)))],
});

type FinancialKind = "invoice" | "collection" | "return";
interface Fact {
  id: string;
  kind: FinancialKind;
  record: OpRecord;
  original: OpRecord;
  date: string | null;
  amount: number | null;
  source: CommercialSource;
  correction: boolean;
}
function financialFacts(state: OpState): {
  facts: Fact[];
  originals: OpRecord[];
} {
  const corrections = state.records.filter(
    (r) => r.kind === "correction" && r.status === "applied" && safe(r),
  );
  const originals = state.records.filter(safe).map((r) => {
    const c = corrections.find(
      (c) =>
        c.data.originalId === r.id &&
        c.data.originalSnapshot?.id === r.id &&
        c.data.originalSnapshot?.kind === r.kind,
    );
    return ["invoice", "return", "collection"].includes(r.kind) && c
      ? (c.data.originalSnapshot as OpRecord)
      : r;
  });
  const byId = new Map(originals.map((r) => [r.id, r]));
  const facts: Fact[] = [];
  for (const r of originals) {
    if (!["invoice", "collection", "return"].includes(r.kind) || !issued(r))
      continue;
    if (
      r.kind === "return" &&
      !["received", "accepted", "completed", "finalized"].includes(r.status) &&
      !eventFor(state, r, "return.receive")
    )
      continue;
    const date =
      r.kind === "collection"
        ? commercialReceiptDate(r, state)
        : commercialBusinessDate(r.data.invoiceDate);
    const e =
      r.kind === "invoice"
        ? invoiceEvent(state, r)
        : eventFor(
            state,
            r,
            r.kind === "return" ? "return.receive" : "collection.save",
          );
    facts.push({
      id: r.id,
      kind: r.kind as FinancialKind,
      record: r,
      original: r,
      date,
      amount: num(r.data.amount),
      source: source(r, date ?? "غير مسجل", e),
      correction: false,
    });
  }
  for (const c of corrections) {
    const e = eventFor(state, c, "record.correct");
    const date =
      commercialBusinessDate(c.data.correctedAt) ??
      commercialBusinessDate(e?.at ?? c.createdAt);
    for (const [index, effect] of (Array.isArray(c.data.financialEffects)
      ? c.data.financialEffects
      : []
    ).entries()) {
      const original = byId.get(effect.originalRecordId);
      const kind = (
        {
          sales: "invoice",
          returns: "return",
          collections: "collection",
        } as const
      )[effect.account as "sales" | "returns" | "collections"];
      if (
        !original ||
        !kind ||
        original.kind !== kind ||
        !Number.isFinite(effect.amount)
      )
        continue;
      facts.push({
        id: `${c.id}:${index}`,
        kind,
        record: c,
        original,
        date,
        amount: effect.amount,
        source: source(c, date ?? "غير مسجل", e),
        correction: true,
      });
    }
  }
  return { facts, originals };
}
const factTotal = (facts: Fact[]) => knownSum(facts.map((f) => f.amount));
const quantityForFact = (f: Fact, index?: number): number | null => {
  const ls = lines(f.original);
  const amount =
    index === undefined
      ? (qty(f.original.data.pairs) ??
        (ls.length ? knownSum(ls.map((l) => qty(l.pairs))) : null))
      : knownSum(
          ls
            .filter(
              (l, i) => Number(l.index ?? l.salesLineIndex ?? i) === index,
            )
            .map((l) => qty(l.pairs)),
        );
  if (!f.correction) return amount;
  // Only an evidenced full reversal can reverse a quantity; never divide money
  // by an invented unit price to infer pairs for partial financial adjustments.
  return num(f.original.data.amount) !== null &&
    f.amount === -Number(f.original.data.amount) &&
    amount !== null
    ? -amount
    : null;
};
/** Shared additive contract consumed by monthly reports and calculateGoalProgress. */
export function goalProgressMetric(
  key: string, label: string, target: number, achieved: number, unit: string,
  sources: CommercialSource[] = [],
): GoalProgressMetric {
  const normalize = (n: number) => Number(n.toFixed(unit === "ريال" ? 2 : 6));
  target = normalize(target); achieved = normalize(achieved);
  const difference = normalize(achieved - target), excess = Math.max(0, difference);
  const evidence = unique(sources);
  return { key, label, target, achieved, difference, excess,
    remaining: Math.max(0, normalize(target - achieved)),
    percent: target > 0 ? round(achieved * 100 / target) : null,
    excessPercent: target > 0 ? round(excess * 100 / target) : null,
    unit, sources: evidence, sourceIds: [...new Set(evidence.map(s => s.recordId))] };
}
export const goalTimestamp = (value: unknown): number | null => {
  if (typeof value !== "string" || !value.includes("T") || !commercialBusinessDate(value)) return null;
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : null;
};
/** Do not credit an unapproved/unreceived semantic version, even if its status was forged. */
export function goalV2ExecutionReady(goal: OpRecord): boolean {
  return goalReceiptIsCurrent(goal);
}
/** Exact business occurrence. A date-only historical fact is included only for a whole covered day. */
function preciseFinancialTime(f: Fact, state: OpState, lower: number, upper: number, notes: Set<string>): number | null {
  const d = f.original.data;
  if (f.correction && goalTimestamp(f.record.data.correctedAt) === null && goalTimestamp(f.source.at) === null) {
    notes.add("تصحيح بلا وقت إجراء موثق؛ لم يستخدم createdAt بدل وقت التصحيح."); return null;
  }
  if (!f.correction && f.kind === "collection" && d.receiptDate == null && d.savedAt == null && d.collectedAt == null && !f.source.at) {
    notes.add("تحصيل بلا تاريخ/وقت قبض فعلي موثق؛ لم يستخدم createdAt بدل القبض."); return null;
  }
  if (!f.correction && f.kind !== "return" && (f.kind === "invoice" ? d.invoiceDate : d.receiptDate) != null &&
    commercialBusinessDate(f.kind === "invoice" ? d.invoiceDate : d.receiptDate) === null) {
    notes.add("تاريخ أعمال صريح غير صالح؛ لم يستبدل بتاريخ الإنشاء أو الحدث."); return null;
  }
  const saved = f.correction ? f.record.data.correctedAt :
    f.kind === "invoice" ? d.invoiceDate : f.kind === "collection" ? d.receiptDate : undefined;
  let exact = goalTimestamp(saved);
  if (exact === null) {
    const actual = f.correction ? f.source.at : f.kind === "invoice" ? d.issuedAt ?? f.source.at :
      f.kind === "collection" ? d.collectedAt ?? d.savedAt ?? f.source.at : d.receivedAt ?? f.source.at;
    // Returns occur on receipt, never on the old invoice's date.
    if (f.kind === "return" && !f.correction) exact = goalTimestamp(actual);
    else if (saved == null || commercialBusinessDate(actual) === commercialBusinessDate(saved)) exact = goalTimestamp(actual);
  }
  if (exact !== null) return exact;
  if (f.kind === "return" && !f.correction) {
    notes.add("مرتجع بلا وقت استلام فعلي موثق؛ لم يستخدم تاريخ الفاتورة أو الإنشاء بدلًا عنه.");
    return null;
  }
  if (!f.date) { notes.add("مصدر مالي بلا تاريخ أعمال صالح؛ لم يفترض تاريخ الإنشاء."); return null; }
  const a = Date.parse(`${f.date}T00:00:00+03:00`), b = a + 86400000 - 1;
  if (lower <= a && upper >= b) {
    notes.add("مصادر تاريخية بتاريخ أعمال يومي فقط؛ احتسبت للأيام المغطاة كاملة دون اختلاق وقت دقيق.");
    return a;
  }
  if (b >= lower && a <= upper) notes.add("تاريخ أعمال يومي بلا وقت موثق يتقاطع مع حد زمني جزئي؛ استبعد بدل اختلاق ساعة.");
  return null;
}
export function calculateGoalFinancialMetricsV2(
  goal: OpRecord, snapshot: OpState, fromAt: string, toAt: string,
): { metrics: GoalProgressMetric[]; notes: string[] } {
  const d = goal.data, sales = d.goalType === "sales", notes = new Set<string>();
  const definitions: [string, string, number, string][] = sales ? [
    ["salesPairs", "كمية المبيعات الفعلية", num(d.targetPairs) ?? 0, "زوج"],
    ["salesAmount", "صافي قيمة المبيعات", num(d.targetSalesAmount) ?? 0, "ريال"],
    ["cashSalesAmount", "مبيعات مدفوعة فورًا (نقدي / تحويل)", num(d.cashSalesAmount) ?? 0, "ريال"],
    ["creditSalesAmount", "المبيعات الآجلة", num(d.creditSalesAmount) ?? 0, "ريال"],
  ] : [
    ["collectionAmount", "إجمالي التحصيل الفعلي", num(d.targetCollectionAmount) ?? 0, "ريال"],
    ["cashCollectionAmount", "التحصيل النقدي", num(d.cashCollectionAmount) ?? 0, "ريال"],
    ["transferCollectionAmount", "التحصيل بالتحويل", num(d.transferCollectionAmount) ?? 0, "ريال"],
  ];
  const sums = new Map(definitions.map(([key]) => [key, 0]));
  const sources = new Map(definitions.map(([key]) => [key, [] as CommercialSource[]]));
  const add = (key: string, value: number, evidence: CommercialSource) => {
    sums.set(key, sums.get(key)! + value); sources.get(key)!.push(evidence);
  };
  const lower = goalTimestamp(fromAt), upper = goalTimestamp(toAt);
  const state = { ...snapshot, records: snapshot.records.filter(safe) };
  const { facts, originals } = financialFacts(state);
  const responsible = Number(d.executorId ?? d.assigneeId ?? goal.assigneeId);
  if (!goalV2ExecutionReady(goal)) notes.add("الهدف ينتظر اعتماد المدير العام واستلام مسؤول التنفيذ للنسخة الحالية؛ لا تنفيذ محتسب.");
  else if (!responsible) notes.add("مسؤول التنفيذ غير محدد؛ لا متحقق مفترض.");
  else if (lower !== null && upper !== null && upper >= lower) {
    for (const f of facts) {
      if (sales ? !["invoice", "return"].includes(f.kind) : f.kind !== "collection") continue;
      const invoice = f.kind === "return" ? originals.find(i => i.kind === "invoice" && i.id === invoiceId(f.original)) : undefined;
      const accountable = invoice ?? f.original;
      if (actorId(accountable, { ...state, records: originals }) !== responsible) continue;
      const explicit = f.original.data.goalId ?? f.original.data.planId ?? invoice?.data.goalId ?? invoice?.data.planId;
      if (explicit && explicit !== goal.id) {
        if (!f.correction && f.kind !== "return") continue;
        const other = state.records.find(r => r.kind === "goal" && r.id === explicit);
        // A historical month link does not hide a current actual correction/return.
        const at = preciseFinancialTime(f, state, lower, upper, notes);
        const a = goalTimestamp(other?.data.startAt), b = goalTimestamp(other?.data.endAt);
        if (f.original.data.goalId || invoice?.data.goalId || (a !== null && b !== null && at !== null && at >= a && at <= b)) continue;
      }
      const at = preciseFinancialTime(f, state, lower, upper, notes);
      if (at === null || at < lower || at > upper || at < goalTimestamp(d.receivedAt)!) continue;
      if (!explicit) {
        const overlapping = state.records.filter(r => r.kind === "goal" && r.data.goalWorkflowVersion === 2 &&
          r.data.goalType === d.goalType && goalV2ExecutionReady(r) &&
          Number(r.data.executorId ?? r.data.assigneeId ?? r.assigneeId) === responsible &&
          (goalTimestamp(r.data.startAt) ?? Infinity) <= at && (goalTimestamp(r.data.endAt) ?? -Infinity) >= at);
        if (overlapping.length > 1) { notes.add("أكثر من هدف لنفس المسؤول والوقت بلا goalId صريح؛ لم توزع العملية عشوائيًا."); continue; }
      }
      const actualTime = f.correction ? f.record.data.correctedAt : f.kind === "invoice" ? f.original.data.issuedAt ?? f.original.data.invoiceDate :
        f.kind === "collection" ? f.original.data.collectedAt ?? f.original.data.savedAt ?? f.original.data.receiptDate : f.original.data.receivedAt;
      const evidence = { ...f.source, date: commercialBusinessDate(new Date(at).toISOString())!,
        ...(!f.source.at && goalTimestamp(actualTime) !== null ? { at: text(actualTime) } : {}) };
      const sign = f.kind === "return" ? -1 : 1;
      if (f.amount === null) notes.add(`المصدر ${f.record.reference}: مبلغ غير مسجل؛ لم يفترض مبلغ أو يوزع بقيمة الأزواج.`);
      else {
        add(sales ? "salesAmount" : "collectionAmount", sign * f.amount, evidence);
        const method = sales ? accountable.data.paymentMethod : f.original.data.method;
        const key = sales ? (["cash", "transfer"].includes(method) ? "cashSalesAmount" : method === "credit" ? "creditSalesAmount" : null) :
          method === "cash" ? "cashCollectionAmount" : method === "transfer" ? "transferCollectionAmount" : null;
        if (key) add(key, sign * f.amount, evidence);
        else notes.add(`المصدر ${f.record.reference}: طريقة السداد غير مصنفة؛ يظهر في الإجمالي فقط دون اختلاق نقدي أو آجل/تحويل.`);
      }
      if (sales) {
        const count = quantityForFact(f);
        if (count !== null) add("salesPairs", sign * count, evidence);
        else notes.add(`المصدر ${f.record.reference}: كمية غير موثقة أو تصحيح مالي جزئي؛ لم تستنتج أزواجًا من المبلغ.`);
        if (lines(f.original).length > 1 && lines(f.original).some(l => num(l.amount) === null))
          notes.add("فاتورة مختلطة: الإجمالي الفعلي محسوب للمسؤول فقط؛ لا توزيع مبالغ على الأصناف أو أهداف منتجات بنسبة الأزواج.");
      }
    }
  }
  return { metrics: definitions.map(([key, label, target, unit]) => goalProgressMetric(key, label, target, sums.get(key)!, unit, sources.get(key)!)), notes: [...notes] };
}

function customerName(r: OpRecord, state: OpState): string | null {
  const catalog =
    (state as OpState & { customerCatalog?: OpRecord[] }).customerCatalog ?? [];
  const master = [...catalog, ...state.records].find(
    (c) => c.id === customerId(r) && String(c.kind) === "customer",
  );
  return text(r.data.customer?.name ?? master?.data.name) || null;
}

/** Pure report over an already server-authorized snapshot. No writes or allocation guesses. */
export function buildCommercialReports(
  snapshot: OpState,
  from: string,
  to: string,
  options: { asOf?: string; month?: string; now?: Date } = {},
): CommercialReport {
  const asOf = options.asOf ?? to;
  if (
    !commercialBusinessDate(from) ||
    !commercialBusinessDate(to) ||
    from > to ||
    !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
    commercialBusinessDate(asOf) !== asOf
  )
    throw new RangeError(
      "اختر فترة صحيحة من/إلى وتاريخ رصيد صحيحًا بصيغة YYYY-MM-DD.",
    );
  const month = options.month ?? to.slice(0, 7);
  const monthRange = commercialMonthRange(month);
  const permissions = (snapshot as OpState & { permissions?: string[] })
    .permissions;
  const denied =
    !!permissions &&
    !permissions.some((p) => ["sales", "reports", "kpis"].includes(p));
  const state: OpState = {
    ...snapshot,
    records: denied ? [] : snapshot.records.filter(safe),
    events: denied ? [] : snapshot.events,
    movements: denied ? [] : snapshot.movements,
  };
  const byId = new Map(state.records.map((r) => [r.id, r]));
  const { facts, originals } = financialFacts(state);
  const periodFacts = facts.filter((f) => inside(f.date, from, to));
  const throughFacts = facts.filter((f) => f.date !== null && f.date <= asOf);
  const sections: CommercialSection[] = [];
  const notes = [
    `فترة النشاط من ${from} إلى ${to} شاملة؛ الأرصدة والتسويات تراكمية حتى ${asOf}؛ الشهر ${month} — Asia/Riyadh.`,
    "المصدر لقطة الخادم المخوّل بها فقط؛ الغياب ضمن هذا النطاق ليس إثباتًا على عدم وجود مستند خاص. لا تفتح روابط عامة للمرفقات الخاصة.",
    "طلب العميل والصرف ليسا فاتورة مالية. الفاتورة الفعلية بتاريخ invoiceDate، والتحصيل بتاريخ receiptDate (للتاريخ السابق فقط: savedAt أو حدث الحفظ/الإنشاء).",
    "المديونية لفواتير الآجل فقط. لا يخصم منها إلا سند برابط invoiceId صريح ولنفس customerId؛ لا مطابقة بالاسم ولا توزيع تلقائي. النقدي والتحويل لا يتحولان إلى دين بسبب غياب سند.",
    "أيام التأخر من تاريخ الاستحقاق إلى تاريخ الرصيد، لا من تاريخ الإصدار. غياب الاستحقاق حالة غير معروفة وليس صفر يوم. الزيادة لا تجعل الدين سالبًا، وتظهر منفصلة.",
    "التصحيح الموقع له أثر في تاريخ التصحيح؛ الأصل يبقى في تاريخه والبديل مستقل. المرتجع المالي المستلم لا يعكس صرفًا دون حركة مخزون فعلية. المرتجع بلا رابط فاتورة صريح لا يوزع على الديون تخمينًا.",
    "المقارنة الكمية تراكمية حتى تاريخ الرصيد لطلبات لها نشاط داخل الفترة؛ أرقام الأزواج من مصادر فعلية وروابط السطور. الكمية غير الموزعة تبقى غير معروفة لكل صنف ولا تصبح صفرًا.",
    "تقدم الشهر حسب المسؤول المعين وتاريخ الفاتورة/الإيصال الفعلي مرة لكل مستند، مع التصحيحات والمرتجعات. تغيير الشهر يعيد نطاق المتحقق فقط؛ لا يمحو الهدف أو السجل ولا يوزع المستهدف نسبيًا.",
  ];
  if (denied)
    notes.push(
      "لا توجد صلاحية تجارية/تقارير ضمن هذه اللقطة؛ لم تُعرض تفاصيل خاصة.",
    );

  const orderRows: CommercialRow[] = [];
  for (const r of state.records.filter((r) => r.kind === "sales_order")) {
    const es = eventsFor(state, r).filter(
      (e) =>
        inside(commercialBusinessDate(e.at), from, to) &&
        [
          "sales.approve",
          "sales.reject",
          "sales.file",
          "sales.sendWarehouse",
        ].includes(e.action),
    );
    if (!es.length && !inside(commercialBusinessDate(r.createdAt), from, to))
      continue;
    const decisions = es.length ? es : [undefined];
    for (const e of decisions) {
      const d = e?.snapshot ?? r.data;
      const status = e
        ? ({
            "sales.approve":
              Number(r.data.commercialWorkflowVersion) === 2
                ? "approved_returned"
                : "approved",
            "sales.reject": "rejected",
            "sales.file": "filed",
            "sales.sendWarehouse": "approved",
          }[e.action] ?? r.status)
        : r.status;
      const date = commercialBusinessDate(e?.at ?? r.createdAt)!;
      const decision =
        e?.action === "sales.reject" || ["rejected", "filed"].includes(status);
      const managerEvent = eventsFor(
        state,
        r,
        decision ? "sales.reject" : "sales.approve",
      )
        .filter((x) => x.at <= (e?.at ?? `${to}T23:59:59+03:00`))
        .at(-1);
      orderRows.push(
        row(
          `${r.id}:${e?.id ?? "created"}`,
          {
            الطلب: r.reference,
            التاريخ: date,
            العميل: customerName(r, state),
            "معرّف العميل": customerId(r) || null,
            الحالة: statusName(status),
            "المطلوب (زوج)": knownSum(
              (Array.isArray(d.lines) ? d.lines : []).map((l: OpData) =>
                qty(l.pairs),
              ),
            ),
            "قرار المدير": decision
              ? "رفض"
              : d.approvedAt || e?.action === "sales.approve"
                ? "اعتماد"
                : "غير مسجل",
            "سبب الرفض / الأرشفة":
              text(
                d.rejectionReason ??
                  d.rejectReason ??
                  (decision ? d.reason : undefined) ??
                  r.data.rejectionReason ??
                  r.data.rejectReason,
              ) || null,
            "المدير / صاحب القرار":
              managerEvent?.actorName ??
              (decision
                ? (d.rejectedByName ?? d.rejectedBy)
                : (d.approvedByName ?? d.approvedBy)) ??
              null,
            "وقت القرار بالخادم":
              managerEvent?.at ??
              (decision ? d.rejectedAt : d.approvedAt) ??
              null,
            "توقيع قرار المدير":
              managerEvent?.signature ||
              (decision ? d.rejectionSignature : d.approvalSignature)
                ? "موثق"
                : "غير مسجل",
            "منفذ الإجراء المعروض": e?.actorName ?? null,
            "إرسال المستودع الفعلي": text(d.warehouseReceivedAt) || null,
            "أثر الطلب المالي والمخزني":
              "لا أثر؛ الفاتورة والحركة الفعليتان مستقلتان",
            التوقيع: e?.signature ? "موثق في الحدث" : "غير مسجل",
          },
          [
            source(r, date, e),
            ...(managerEvent
              ? [
                  source(
                    r,
                    commercialBusinessDate(managerEvent.at)!,
                    managerEvent,
                  ),
                ]
              : []),
          ],
        ),
      );
    }
  }
  sections.push(
    section(
      "commercialOrders",
      "طلبات العملاء وقرارات الاعتماد والرفض",
      orderRows,
    ),
  );

  const financialRows = (kind: FinancialKind) =>
    periodFacts
      .filter((f) => f.kind === kind)
      .map((f) => {
        const r = f.original,
          d = r.data;
        const base: CommercialRow["values"] = {
          المرجع: f.record.reference,
          "تاريخ العمل": f.date,
          العميل: customerName(r, state),
          "معرّف العميل": customerId(r) || null,
          "نوع الأثر": f.correction
            ? "تصحيح موقع — دلتا مستقلة"
            : kind === "invoice"
              ? "فاتورة فعلية"
              : kind === "return"
                ? "مرتجع مستلم نهائي"
                : "تحصيل فعلي",
          "المبلغ (ريال)": f.amount,
          "المسؤول المنسوب": actorId(r, state),
          "مرجع الأصل": f.correction
            ? r.reference
            : saleId(r) && byId.has(saleId(r))
              ? byId.get(saleId(r))!.reference
              : null,
          "سبب التصحيح": f.correction
            ? text(f.record.data.reason) || null
            : null,
          التوقيع: f.source.signature ? "موثق" : "غير مسجل",
        };
        if (kind === "collection")
          Object.assign(base, {
            "رقم الإيصال": text(d.receiptNumber) || null,
            "تاريخ الإيصال": commercialReceiptDate(r, state),
            الطريقة: methodName(d.method),
            "ربط الفاتورة الصريح":
              invoiceId(r) &&
              byId.get(invoiceId(r))?.kind === "invoice" &&
              sameCustomer(r, byId.get(invoiceId(r))!)
                ? byId.get(invoiceId(r))!.reference
                : invoiceId(r)
                  ? "غير متاح / عميل غير مطابق — لا يخصم دينًا"
                  : "غير مخصص",
            "صور الإيصال": Array.isArray(d.receiptAttachments)
              ? d.receiptAttachments.length
              : null,
            "مرفقات التحويل": Array.isArray(d.transferAttachments)
              ? d.transferAttachments.length
              : null,
          });
        else
          Object.assign(base, {
            "رقم الفاتورة": text(d.invoiceNumber) || null,
            "تاريخ الفاتورة": commercialBusinessDate(d.invoiceDate),
            "الكمية (زوج)": quantityForFact(f),
            "الكمية (درزن وباقي)": commercialPairsText(quantityForFact(f)),
            "تفصيل الأصناف (اسم / مقاس / لون / رقم اللون / نخب / باركود)":
              lines(r).length
                ? lines(r)
                    .map(
                      (l) =>
                        `${identity(l)} — ${commercialPairsText(qty(l.pairs)) ?? "كمية غير مسجلة"}`,
                    )
                    .join(" ؛ ")
                : identity(d)
                      .replace(/\s*\/\s*/g, "")
                      .trim()
                  ? identity(d)
                  : "فاتورة إجمالية — غير موزعة على أصناف",
            "طريقة السداد": methodName(d.paymentMethod),
            "تاريخ الاستحقاق": commercialBusinessDate(d.dueDate),
            "مصدر الفاتورة":
              saleId(r) && byId.has(saleId(r))
                ? "مرتبطة بطلب مخوّل"
                : saleId(r)
                  ? "طلب المصدر غير متاح بالنطاق"
                  : "خارجية غير مرتبطة — بلا حركة مخزون مفترضة",
          });
        base["عدد المرفقات المحفوظة"] = Array.isArray(d.attachments)
          ? d.attachments.length
          : null;
        return row(f.id, base, [f.source]);
      });
  const totalKind = (kind: FinancialKind) =>
    sum(periodFacts.filter((f) => f.kind === kind).map((f) => f.amount ?? 0));
  const invoiceAmount = totalKind("invoice"),
    returnAmount = totalKind("return"),
    collectionAmount = totalKind("collection");
  sections.push(
    section(
      "commercialInvoices",
      "المبيعات الفعلية وتفاصيل الفواتير والسداد",
      financialRows("invoice"),
      {
        "المفوتر مع التصحيحات (ريال)": invoiceAmount,
        "صافي المبيعات بعد المرتجعات (ريال)": round(
          invoiceAmount - returnAmount,
        ),
      },
    ),
  );
  sections.push(
    section(
      "commercialCollections",
      "التحصيل الفعلي والإيصالات",
      financialRows("collection"),
      { "التحصيل مع التصحيحات (ريال)": collectionAmount },
    ),
  );
  sections.push(
    section(
      "commercialReturns",
      "المرتجعات الفعلية والتصحيحات المالية",
      [
        ...financialRows("return"),
        ...periodFacts
          .filter((f) => f.correction && f.kind !== "return")
          .map((f) =>
            row(
              `correction:${f.id}`,
              {
                المرجع: f.record.reference,
                التاريخ: f.date,
                الحساب: f.kind === "invoice" ? "المبيعات" : "التحصيل",
                "دلتا (ريال)": f.amount,
                الأصل: f.original.reference,
                السبب: text(f.record.data.reason) || null,
              },
              [f.source],
            ),
          ),
      ],
      { "المرتجعات المالية مع التصحيحات (ريال)": returnAmount },
    ),
  );

  const invoiceFacts = throughFacts.filter((f) => f.kind === "invoice");
  const invoices = originals.filter(
    (r) =>
      r.kind === "invoice" &&
      invoiceFacts.some((f) => !f.correction && f.original.id === r.id),
  );
  const receiptRecords = originals.filter(
    (r) =>
      r.kind === "collection" &&
      throughFacts.some(
        (f) =>
          f.kind === "collection" && !f.correction && f.original.id === r.id,
      ),
  );
  const receiptNets = receiptRecords
    .map((r) => ({
      record: r,
      facts: throughFacts.filter(
        (f) => f.kind === "collection" && f.original.id === r.id,
      ),
    }))
    .map((x) => ({
      ...x,
      amount: factTotal(x.facts),
      applied: 0 as number | null,
      excess: 0 as number | null,
      reason: "",
    }));
  const debts: CommercialDebt[] = [];
  const debtRows: CommercialRow[] = [];
  for (const r of invoices) {
    if (r.data.paymentMethod !== "credit") continue;
    const fs = invoiceFacts.filter((f) => f.original.id === r.id);
    const returns = throughFacts.filter(
      (f) =>
        f.kind === "return" &&
        invoiceId(f.original) === r.id &&
        sameCustomer(f.original, r),
    );
    const gross = factTotal(fs),
      returned = factTotal(returns);
    const net =
      gross !== null && returned !== null
        ? Math.max(0, round(gross - returned))
        : null;
    const receipts = receiptNets
      .filter((x) => invoiceId(x.record) === r.id && sameCustomer(x.record, r))
      .sort(
        (a, b) =>
          (commercialReceiptDate(a.record, state) ?? "").localeCompare(
            commercialReceiptDate(b.record, state) ?? "",
          ) || a.record.id.localeCompare(b.record.id),
      );
    const allocated = knownSum(receipts.map((x) => x.amount));
    const applied =
      net !== null && allocated !== null
        ? Math.min(net, Math.max(0, allocated))
        : null;
    const outstanding =
      net !== null && applied !== null ? round(net - applied) : null;
    const overpayment =
      net !== null && allocated !== null
        ? Math.max(0, round(allocated - net))
        : null;
    let capacity = net;
    for (const x of receipts) {
      x.applied =
        capacity !== null && x.amount !== null
          ? Math.min(Math.max(0, capacity), Math.max(0, x.amount))
          : null;
      x.excess =
        x.amount !== null && x.applied !== null
          ? Math.max(0, round(x.amount - x.applied))
          : null;
      if (capacity !== null && x.applied !== null)
        capacity = round(capacity - x.applied);
      x.reason = x.excess
        ? "زيادة على رصيد الفاتورة — لم تُنقل لفاتورة أخرى"
        : "تخصيص صريح لنفس العميل";
    }
    const dueDate = commercialBusinessDate(r.data.dueDate);
    const daysOverdue = dueDate
      ? Math.max(
          0,
          Math.floor(
            (Date.parse(`${asOf}T00:00:00Z`) -
              Date.parse(`${dueDate}T00:00:00Z`)) /
              86400000,
          ),
        )
      : null;
    const bucket: CommercialDebt["bucket"] =
      daysOverdue === null
        ? "unknown"
        : daysOverdue === 0
          ? "not_due"
          : daysOverdue <= 30
            ? "1_30"
            : daysOverdue <= 60
              ? "31_60"
              : daysOverdue <= 90
                ? "61_90"
                : "over_90";
    const sources = unique(
      [...fs, ...returns, ...receipts.flatMap((x) => x.facts)].map(
        (f) => f.source,
      ),
    );
    const debt: CommercialDebt = {
      invoiceId: r.id,
      customerId: customerId(r),
      invoiceAmount: gross,
      returnedAmount: returned,
      allocatedReceipts: allocated,
      appliedReceipts: applied,
      outstanding,
      overpayment,
      dueDate,
      daysOverdue,
      bucket,
      sources,
    };
    debts.push(debt);
    debtRows.push(
      row(
        r.id,
        {
          الفاتورة: text(r.data.invoiceNumber) || r.reference,
          العميل: customerName(r, state),
          "معرّف العميل": customerId(r) || null,
          "تاريخ الرصيد": asOf,
          "تاريخ الإصدار": commercialBusinessDate(r.data.invoiceDate),
          الاستحقاق: dueDate,
          "الفاتورة بعد التصحيحات (ريال)": gross,
          "مرتجع مرتبط صراحة (ريال)": returned,
          "سندات مخصصة (ريال)": allocated,
          "المطبق على الدين (ريال)": applied,
          "الرصيد الآجل (ريال)": outstanding,
          "زيادة لا تجعل الدين سالبًا (ريال)": overpayment,
          "أيام التأخر": daysOverdue,
          "شريحة العمر": {
            not_due: "غير متأخر / يستحق اليوم",
            "1_30": "1–30 يوم",
            "31_60": "31–60 يوم",
            "61_90": "61–90 يوم",
            over_90: "أكثر من 90 يوم",
            unknown: "استحقاق غير مسجل — عمر غير معروف",
          }[bucket],
        },
        sources,
      ),
    );
  }
  const unallocatedRows: CommercialRow[] = [];
  for (const x of receiptNets) {
    const target = invoices.find((r) => r.id === invoiceId(x.record));
    if (!target || !sameCustomer(x.record, target)) {
      x.applied = 0;
      x.excess = x.amount;
      x.reason = !invoiceId(x.record)
        ? "بلا invoiceId — لا توزيع تخميني"
        : !target
          ? "الفاتورة غير متاحة أو لم تصدر حتى تاريخ الرصيد"
          : "معرّف العميل مفقود / غير مطابق — تخصيص غير صالح";
    } else if (target.data.paymentMethod !== "credit") {
      x.applied = 0;
      x.excess = 0;
      x.reason = "مرتبط صراحة بفاتورة غير آجلة؛ لا ينشئ دينًا آجلًا";
    }
    if (x.excess === 0) continue;
    unallocatedRows.push(
      row(
        x.record.id,
        {
          السند: text(x.record.data.receiptNumber) || x.record.reference,
          العميل: customerName(x.record, state),
          "معرّف العميل": customerId(x.record) || null,
          "تاريخ الإيصال": commercialReceiptDate(x.record, state),
          "تاريخ الرصيد": asOf,
          "صافي السند (ريال)": x.amount,
          "مطبق على دين آجل (ريال)": x.applied,
          "غير مخصص / زيادة (ريال)": x.excess,
          السبب: x.reason,
        },
        x.facts.map((f) => f.source),
      ),
    );
  }
  sections.push(
    section(
      "commercialDebts",
      `مديونية الآجل وأعمارها — حتى ${asOf}`,
      debtRows,
      {
        "رصيد آجل معلوم (ريال)": sum(debts.map((d) => d.outstanding ?? 0)),
        "أرصدة غير محسوبة": debts.filter((d) => d.outstanding === null).length,
        "رصيد بعمر غير معروف (ريال)": sum(
          debts
            .filter((d) => d.bucket === "unknown")
            .map((d) => d.outstanding ?? 0),
        ),
        ...Object.fromEntries(
          (["not_due", "1_30", "31_60", "61_90", "over_90"] as const).map(
            (bucket) => [
              `${{ not_due: "غير متأخر", "1_30": "1–30", "31_60": "31–60", "61_90": "61–90", over_90: ">90" }[bucket]} (ريال)`,
              sum(
                debts
                  .filter((d) => d.bucket === bucket)
                  .map((d) => d.outstanding ?? 0),
              ),
            ],
          ),
        ),
      },
    ),
  );
  const unallocatedReceipts = sum(receiptNets.map((x) => x.excess ?? 0));
  sections.push(
    section(
      "commercialUnallocated",
      `إيصالات غير مخصصة وزيادات — حتى ${asOf}`,
      unallocatedRows,
      { "غير مخصص / زيادة معلومة (ريال)": unallocatedReceipts },
    ),
  );
  const unknownPayments = invoices.filter(
    (r) => !["credit", "cash", "transfer"].includes(text(r.data.paymentMethod)),
  );
  sections.push(
    section(
      "commercialUnknownTerms",
      "فواتير تاريخية بشروط سداد غير مسجلة — لا تصنيف دين تخميني",
      unknownPayments.map((r) =>
        row(
          r.id,
          {
            الفاتورة: text(r.data.invoiceNumber) || r.reference,
            العميل: customerName(r, state),
            "تاريخ الفاتورة": commercialBusinessDate(r.data.invoiceDate),
            "تاريخ الرصيد": asOf,
            "المبلغ (ريال)": factTotal(
              invoiceFacts.filter((f) => f.original.id === r.id),
            ),
            الحالة: "شروط السداد غير معروفة؛ ليست صفر دين ولا دين آجل مفترض",
          },
          invoiceFacts
            .filter((f) => f.original.id === r.id)
            .map((f) => f.source),
        ),
      ),
    ),
  );

  const quantityRows: CommercialRow[] = [];
  for (const current of state.records.filter(
    (r) =>
      r.kind === "sales_order" &&
      (commercialBusinessDate(r.createdAt) ?? "9999") <= asOf,
  )) {
    const orderEvents = eventsFor(state, current).filter(
      (e) => (commercialBusinessDate(e.at) ?? "9999") <= asOf,
    );
    const latest = orderEvents.at(-1);
    const r = latest ? { ...current, data: latest.snapshot } : current;
    const linkedFacts = throughFacts.filter(
      (f) => f.kind === "invoice" && saleId(f.original) === r.id,
    );
    const dispatches = state.records.filter(
      (d) =>
        d.kind === "sales_dispatch" &&
        saleId(d) === r.id &&
        (commercialBusinessDate(d.data.dispatchedAt ?? d.createdAt) ??
          "9999") <= asOf,
    );
    const moves = state.movements.filter(
      (m) =>
        m.recordId &&
        byId.has(m.recordId) &&
        (commercialBusinessDate(m.at) ?? "9999") <= asOf &&
        (m.salesOrderId === r.id || saleId(byId.get(m.recordId)!) === r.id),
    );
    const activity =
      inside(commercialBusinessDate(r.createdAt), from, to) ||
      orderEvents.some((e) => inside(commercialBusinessDate(e.at), from, to)) ||
      linkedFacts.some((f) => inside(f.date, from, to)) ||
      moves.some((m) => inside(commercialBusinessDate(m.at), from, to)) ||
      dispatches.some((d) =>
        inside(
          commercialBusinessDate(d.data.dispatchedAt ?? d.createdAt),
          from,
          to,
        ),
      );
    if (!activity) continue;
    const unassigned = linkedFacts.filter(
      (f) =>
        !lines(f.original).length ||
        lines(f.original).some(
          (l) => l.index == null && l.salesLineIndex == null,
        ),
    );
    const moveLine = (m: OpMovement): number | null => {
      if (m.salesLineIndex != null && Number.isSafeInteger(m.salesLineIndex))
        return m.salesLineIndex;
      const doc = byId.get(m.recordId)!;
      const ls = lines(doc).filter(
        (l) => Array.isArray(l.movementIds) && l.movementIds.includes(m.id),
      );
      if (ls.length === 1 && Number.isSafeInteger(ls[0].index))
        return ls[0].index;
      const originalMove = m.originalMovementId
        ? state.movements.find(
            (x) =>
              x.id === m.originalMovementId &&
              x.recordId &&
              byId.has(x.recordId),
          )
        : undefined;
      return originalMove?.salesLineIndex ?? null;
    };
    for (const [index, l] of lines(r).entries()) {
      const ms = moves.filter((m) => moveLine(m) === index);
      const missingLedger = dispatches.some((d) => {
        if (!lines(d).length) return true;
        const saved = knownSum(
          lines(d)
            .filter((dl) => Number(dl.index) === index)
            .map((dl) => qty(dl.pairs)),
        );
        const actual = knownSum(
          ms
            .filter((m) => m.type === "sale" && m.recordId === d.id)
            .map((m) => qty(m.pairs)),
        );
        return saved === null || actual === null || saved !== actual;
      });
      const unknownMove =
        missingLedger || moves.some((m) => moveLine(m) === null);
      const dispatched = unknownMove
        ? null
        : knownSum(
            ms.filter((m) => m.type === "sale").map((m) => qty(m.pairs)),
          );
      const returned = unknownMove
        ? null
        : knownSum(
            ms.filter((m) => m.type === "return").map((m) => qty(m.pairs)),
          );
      const correctionIn = unknownMove
        ? null
        : knownSum(
            ms
              .filter((m) => m.type === "correction_in")
              .map((m) => qty(m.pairs)),
          );
      const correctionOut = unknownMove
        ? null
        : knownSum(
            ms
              .filter((m) => m.type === "correction_out")
              .map((m) => qty(m.pairs)),
          );
      const invoiced = unassigned.length
        ? null
        : knownSum(linkedFacts.map((f) => quantityForFact(f, index)));
      const ordered = qty(l.pairs);
      quantityRows.push(
        row(
          `${r.id}:${index}`,
          {
            الطلب: r.reference,
            العميل: customerName(r, state),
            "تاريخ الرصيد": asOf,
            المنتج: text(l.name) || null,
            المقاس: text(l.size) || null,
            اللون: text(l.color) || null,
            "رقم اللون": text(l.colorNumber) || null,
            الباركود: text(l.barcode) || null,
            النخب: text(l.grade) || null,
            "المطلوب (زوج)": ordered,
            "المطلوب (درزن وباقي)": commercialPairsText(ordered),
            "المصروف بحركات فعلية (زوج)": dispatched,
            "المصروف (درزن وباقي)": commercialPairsText(dispatched),
            "المفوتر بعد التصحيح (زوج)": invoiced,
            "المفوتر (درزن وباقي)": commercialPairsText(invoiced),
            "فرق المطلوب والصرف (زوج)":
              ordered !== null && dispatched !== null
                ? ordered - dispatched
                : null,
            "فرق الصرف والفوترة (زوج)":
              dispatched !== null && invoiced !== null
                ? dispatched - invoiced
                : null,
            "مرتجع مخزني فعلي (زوج)": returned,
            "تعويض وارد (زوج)": correctionIn,
            "تعويض صادر (زوج)": correctionOut,
            "صافي الخروج الفعلي (زوج)":
              dispatched !== null &&
              returned !== null &&
              correctionIn !== null &&
              correctionOut !== null
                ? dispatched - returned - correctionIn + correctionOut
                : null,
            "حالة التسوية": missingLedger
              ? "حركات الصرف غير مكتملة في النطاق — لا متبقٍ صفري مفترض"
              : unassigned.length || unknownMove
                ? "مصدر إجمالي غير موزع؛ الفروق غير محسوبة"
                : "من روابط فعلية ضمن النطاق المخوّل؛ الفرق السالب يظهر ولا يصفّر",
          },
          [
            source(
              r,
              commercialBusinessDate(latest?.at ?? r.createdAt)!,
              latest,
            ),
            ...linkedFacts.map((f) => f.source),
            ...ms.map((m) => movementSource(state, byId.get(m.recordId)!, m)),
          ],
        ),
      );
      if (missingLedger)
        quantityRows.at(-1)!.sources = unique([
          ...quantityRows.at(-1)!.sources,
          ...dispatches.map((d) =>
            source(
              d,
              commercialBusinessDate(d.data.dispatchedAt ?? d.createdAt)!,
              eventFor(state, d, "sales.deliver"),
            ),
          ),
        ]);
    }
    if (unassigned.length || moves.some((m) => moveLine(m) === null))
      quantityRows.push(
        row(
          `${r.id}:unassigned`,
          {
            الطلب: r.reference,
            العميل: customerName(r, state),
            "تاريخ الرصيد": asOf,
            المنتج: "مصادر إجمالية غير موزعة على سطور الأصناف",
            "المصروف بحركات فعلية (زوج)": knownSum(
              moves
                .filter((m) => m.type === "sale" && moveLine(m) === null)
                .map((m) => qty(m.pairs)),
            ),
            "المفوتر بعد التصحيح (زوج)": knownSum(
              unassigned.map((f) => quantityForFact(f)),
            ),
            "حالة التسوية":
              "الكميات هنا على مستوى المستند فقط؛ لا تنسب لصنف أو سطر تخمينًا",
          },
          [
            ...unassigned.map((f) => f.source),
            ...moves
              .filter((m) => moveLine(m) === null)
              .map((m) => movementSource(state, byId.get(m.recordId)!, m)),
          ],
        ),
      );
  }
  sections.push(
    section(
      "commercialReconciliation",
      `تسوية المطلوب والمصروف والمفوتر بالأصناف — حتى ${asOf}`,
      quantityRows,
    ),
  );

  const nowDay = commercialBusinessDate(
    (
      options.now ??
      new Date(
        (snapshot as OpState & { serverTime?: string }).serverTime ??
          `${asOf}T12:00:00+03:00`,
      )
    ).toISOString(),
  )!;
  const monthTo = [monthRange.to, asOf, nowDay].sort()[0];
  const goals = state.records.filter(
    (r) =>
      r.kind === "goal" &&
      r.data.goalWorkflowVersion !== 2 &&
      ["sales", "collection"].includes(text(r.data.goalType)) &&
      !inactive.has(r.status) &&
      commercialBusinessDate(r.data.startDate) &&
      commercialBusinessDate(r.data.endDate) &&
      r.data.startDate <= monthRange.to &&
      r.data.endDate >= monthRange.from,
  );
  const eligible = (goal: OpRecord, f: Fact) => {
    const assigned = Number(goal.data.assigneeId ?? goal.assigneeId);
    if (!assigned || assigned !== actorId(f.original, state)) return false;
    const fromGoal =
      text(goal.data.startDate) > monthRange.from
        ? text(goal.data.startDate)
        : monthRange.from;
    const toGoal =
      text(goal.data.endDate) < monthTo ? text(goal.data.endDate) : monthTo;
    if (!inside(f.date, fromGoal, toGoal)) return false;
    if (
      goal.data.goalType === "collection"
        ? f.kind !== "collection"
        : !["invoice", "return"].includes(f.kind)
    )
      return false;
    const originalInvoice =
      f.kind === "return"
        ? originals.find(
            (i) => i.kind === "invoice" && i.id === invoiceId(f.original),
          )
        : undefined;
    const planId = f.original.data.planId ?? originalInvoice?.data.planId;
    const linkedGoal = goals.find((g) => g.id === planId);
    // A prior-month plan link must not make this month's actual correction or
    // return disappear. A current matching link wins; otherwise use a unique
    // matching actor/month goal, never an arbitrary one.
    if (
      linkedGoal &&
      inside(
        f.date,
        text(linkedGoal.data.startDate),
        text(linkedGoal.data.endDate),
      )
    )
      return planId === goal.id;
    if (f.kind === "collection") return true;
    if (
      Number(f.original.data.commercialWorkflowVersion) === 2 ||
      Number(originalInvoice?.data.commercialWorkflowVersion) === 2
    )
      return true;
    const products = lines(f.original).length
      ? lines(f.original)
      : [f.original.data];
    return products.every((p) =>
      ["name", "size", "color", "colorNumber"].every(
        (k) => !text(goal.data[k]) || text(goal.data[k]) === text(p[k]),
      ),
    );
  };
  const monthlyGoals: CommercialMonthlyGoal[] = goals.map((goal) => {
    const matches = facts.filter((f) => eligible(goal, f));
    const selected = matches.filter(
      (f) =>
        f.original.data.planId === goal.id ||
        goals.filter((g) => eligible(g, f)).length === 1,
    );
    const achieved = sum(
      selected.map((f) => (f.amount ?? 0) * (f.kind === "return" ? -1 : 1)),
    );
    const target = num(goal.data.target);
    const actor = Number(goal.data.assigneeId ?? goal.assigneeId) || null;
    const goalNotes: string[] = [];
    if (matches.length !== selected.length)
      goalNotes.push(
        "عمليات توافق أكثر من هدف دون planId؛ استبعدت حتى لا تتكرر أو تنسب عشوائيًا.",
      );
    if (!actor) goalNotes.push("مسؤول غير معين؛ لا متحقق مفترض.");
    const completeMonthTarget =
      goal.data.startDate >= monthRange.from &&
      goal.data.endDate <= monthRange.to;
    if (!completeMonthTarget)
      goalNotes.push(
        "الهدف يمتد خارج الشهر؛ المستهدف محفوظ كاملًا ولا يحسب له نسبة شهرية أو متبقٍ تخميني.",
      );
    const fromGoal =
      goal.data.startDate > monthRange.from
        ? goal.data.startDate
        : monthRange.from;
    const toGoal = goal.data.endDate < monthTo ? goal.data.endDate : monthTo;
    return {
      goalId: goal.id,
      actorId: actor,
      month,
      target,
      achieved,
      remaining:
        target !== null && completeMonthTarget
          ? Math.max(0, round(target - achieved))
          : null,
      percent:
        target !== null && target > 0 && completeMonthTarget
          ? round((achieved * 100) / target)
          : null,
      from: fromGoal,
      to: toGoal,
      sources: unique([
        source(goal, fromGoal),
        ...selected.map((f) => f.source),
      ]),
      notes: goalNotes,
    };
  });
  for (const goal of state.records.filter(r => r.kind === "goal" && r.data.goalWorkflowVersion === 2 && ["sales", "collection"].includes(r.data.goalType))) {
    const a = goalTimestamp(goal.data.startAt), b = goalTimestamp(goal.data.endAt);
    const monthStart = Date.parse(`${monthRange.from}T00:00:00+03:00`), monthEnd = Date.parse(`${monthRange.to}T23:59:59.999+03:00`);
    if (a === null || b === null || a > monthEnd || b < monthStart) continue;
    const lower = Math.max(a, monthStart), upper = Math.min(b, monthEnd, Date.parse(`${asOf}T23:59:59.999+03:00`),
      (options.now ?? new Date((snapshot as OpState & { serverTime?: string }).serverTime ?? `${asOf}T23:59:59.999+03:00`)).getTime());
    const fromAt = new Date(lower).toISOString(), toAt = new Date(upper).toISOString();
    const result = calculateGoalFinancialMetricsV2(goal, state, fromAt, toAt);
    const primary = result.metrics.find(m => m.key === (goal.data.goalType === "sales" ? "salesAmount" : "collectionAmount"))!;
    monthlyGoals.push({ goalId: goal.id, actorId: Number(goal.data.executorId ?? goal.data.assigneeId ?? goal.assigneeId) || null,
      month, target: primary.target, achieved: primary.achieved, remaining: primary.remaining, percent: primary.percent,
      from: fromAt, to: toAt, metrics: result.metrics, excess: primary.excess, difference: primary.difference, excessPercent: primary.excessPercent,
      sources: unique(result.metrics.flatMap(m => m.sources)), notes: result.notes });
  }
  sections.push(
    section(
      "commercialMonthlyGoals",
      `تقدم الأهداف الشهرية — ${month}`,
      monthlyGoals.map((g) => {
        const r = byId.get(g.goalId)!;
        return row(
          g.goalId,
          {
            الهدف: r.reference,
            الشهر: g.month,
            النوع: r.data.goalType === "sales" ? "مبيعات" : "تحصيل",
            "المسؤول المعين": g.actorId,
            "بداية الحساب": g.from,
            "نهاية الحساب": g.to,
            "المستهدف المحفوظ (ريال)": g.target,
            "المتحقق الفعلي (ريال)": g.achieved,
            "المتبقي (ريال)": g.remaining,
            "التقدم %": g.percent,
            ...(g.metrics ? {
              "الفرق (المتحقق − المستهدف)": g.difference ?? null, "التجاوز (ريال)": g.excess ?? null, "التجاوز %": g.excessPercent ?? null,
              ...Object.fromEntries(g.metrics.flatMap(m => Object.entries({ المستهدف: m.target, المتحقق: m.achieved, المتبقي: m.remaining,
                التجاوز: m.excess, الفرق: m.difference, "التحقيق %": m.percent, "التجاوز %": m.excessPercent })
                .map(([label, value]) => [`${m.label} — ${label}${label.includes("%") ? "" : ` (${m.unit})`}`, value]))),
            } : {}),
            الملاحظات:
              g.notes.join(" ؛ ") ||
              "يتغير المتحقق بالاختيار الزمني فقط؛ السجل محفوظ",
          },
          g.sources,
        );
      }),
    ),
  );
  return {
    from,
    to,
    asOf,
    month,
    sections,
    debts,
    monthlyGoals,
    notes,
    totals: {
      invoiceAmount,
      returnAmount,
      netSalesAmount: round(invoiceAmount - returnAmount),
      collectionAmount,
      creditDebt: sum(debts.map((d) => d.outstanding ?? 0)),
      unallocatedReceipts,
    },
  };
}

const escapeHtml = (v: unknown) =>
  text(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export function renderCommercialReportHtml(
  report: CommercialReport,
  sectionId?: string,
): string {
  const sections = report.sections.filter(
    (s) => !sectionId || sectionId === s.id,
  );
  const display = (v: unknown) =>
    v == null ? "غير محسوب / غير مسجل" : text(v);
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>التقارير التجارية</title><style>@page{size:A4 landscape;margin:10mm}body{font-family:Arial,sans-serif;color:#123d32;font-size:11px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border:1px solid #aaa;padding:5px;text-align:right;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}.sources{font-size:9px}</style></head><body><h1>التقارير التجارية — مصادر فعلية</h1><p>من ${escapeHtml(report.from)} إلى ${escapeHtml(report.to)} | تاريخ الرصيد ${escapeHtml(report.asOf)} | شهر الأهداف ${escapeHtml(report.month)} | Asia/Riyadh</p>${sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.title)}</h2><table><thead><tr>${s.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}<th>مراجع المصدر</th></tr></thead><tbody>${s.rows.map((r) => `<tr>${s.columns.map((c) => `<td>${escapeHtml(display(r.values[c]))}</td>`).join("")}<td class="sources">${r.sources.map((x) => escapeHtml(`${x.reference} | ${x.date} | سجل ${x.recordId}${x.eventId ? ` | حدث ${x.eventId}` : ""}${x.movementId ? ` | حركة ${x.movementId}` : ""} | إصدار ${x.version ?? "غير مسجل"} | مسؤول ${x.actorName ?? x.actorId ?? "غير مسجل"} | توقيع ${x.signature ? "موثق" : "غير مسجل"}`)).join("<br>")}</td></tr>`).join("") || `<tr><td colspan="${s.columns.length + 1}">لا مصادر مخولة في الفترة.</td></tr>`}</tbody></table><p>${Object.entries(
          s.totals,
        )
          .map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(display(v))}`)
          .join(" | ")}</p></section>`,
    )
    .join(
      "",
    )}<h2>أسس التقرير</h2>${report.notes.map((n) => `<p>${escapeHtml(n)}</p>`).join("")}</body></html>`;
}
