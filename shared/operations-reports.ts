import {
  OpData,
  OpCorrectionData,
  OpEvent,
  OpFinancialEffect,
  OpMovement,
  OpRecord,
  OpState,
  STAGE_NAMES,
} from "./operations-model";
import { isProductionOrderCascadeDeleted } from "./operations-order-cascade";
import {
  productionOrderIdentity,
  type ProductionOrderIdentity,
} from "./operations-order-tracking";
import { orderReceiptParts } from "./operations-order-input";
import { orderTechnicalSpecifications } from "./operations-order-composition";
import {
  ADMIN_LIFECYCLE_ACTION_NAMES,
  adminLifecycleEventValues,
  adminLifecycleRecordValues,
  buildProductionOrderTimeline,
  buildMaterialsRequestHistory,
  materialsWorkflowValues,
  materialsUnitLabel,
  type MaterialsRequestHistoryEntry,
  orderLifecycleStatusLabel,
  orderSignatureHtml,
  orderTimelineDecisionValues,
  orderTimelineProductValues,
  productionExecutionValues,
  isOrderSignatureImage,
} from "./operations-order-timeline";
import {
  buildCommercialReports,
  commercialReceiptDate,
  calculateGoalFinancialMetricsV2,
  goalProgressMetric,
  goalTimestamp,
  goalV2ExecutionReady,
  type GoalProgressMetric,
} from "./operations-commercial-reports";

export type ReportFilters = {
  machineId?: string;
  shiftId?: string;
  machineStatus?: string;
};
export type ReportPeriod = "daily" | "weekly" | "monthly" | "custom";
export interface ReportSource {
  recordId: string;
  reference: string;
  kind: string;
  date: string;
  eventId?: string;
  movementId?: string;
  actorId?: number;
  signature?: string;
  version?: number;
  action?: string;
  at?: string;
  actorName?: string;
  reason?: string;
  notes?: string;
  orderId?: string;
  orderNumber?: string;
  orderDate?: string;
  orderKind?: string;
}
export interface ReportRow {
  id: string;
  values: Record<string, string | number | null>;
  sources: ReportSource[];
  goalProgress?: GoalProgress;
  /** Authorized private key or inline raster, never an arbitrary image URL. */
  image?: string;
}
export interface ReportSection {
  id: string;
  title: string;
  columns: string[];
  rows: ReportRow[];
  totals: Record<string, number | null>;
  /** Structured detail cards travel with the section in screen and print output. */
  details?: ReportDetail[];
}
export interface ReportDetail {
  id: string;
  title: string;
  values: ReportRow["values"];
  sources: ReportSource[];
  children?: ReportDetail[];
}
export interface MachineReportRow {
  machineId: string;
  machineName: string;
  machineStatus: "worked" | "idle";
  status: string;
  name: string;
  size: string;
  color: string;
  colorNumber?: string;
  shiftId: string;
  shiftName: string;
  pairs: number;
  firstPairs: number;
  secondPairs: number;
  dozens: number;
  remainderPairs: number;
  batchIds: string[];
  sources: ReportSource[];
}
export interface ReportMetric {
  id: string;
  label: string;
  value: number | null;
  unit: string;
  sectionId: string;
  sources: ReportSource[];
}
export interface OperationsReport {
  from: string;
  to: string;
  filters: ReportFilters;
  filterLabels: { machine: string; shift: string; status: string };
  sections: ReportSection[];
  allMachines: MachineReportRow[];
  metricCards: ReportMetric[];
  metrics: {
    productionPairs: number;
    firstPairs: number;
    secondPairs: number;
    dozens: number;
    remainderPairs: number;
    workedMachines: number;
    idleMachines: number;
    yarnIssuedGrams: number;
    yarnReceivedGrams: number;
    yarnDeficitGrams: number;
    wasteGrams: number;
    yarnUsedGrams: number;
    wastePercent: number | null;
    openingStockPairs: number;
    closingStockPairs: number;
    stockInPairs: number;
    soldPairs: number;
    returnedPairs: number;
    stockCorrectionInPairs: number;
    stockCorrectionOutPairs: number;
    invoiceAmount: number;
    returnAmount: number;
    netSalesAmount: number;
    collectionAmount: number;
    stageReceivedPairs: number;
    stageDeliveredPairs: number;
    damagedPairs: number;
    convertedPairs: number;
  };
  signedDocuments: ReportSource[];
  notes: string[];
}
export interface GoalProgress {
  /** False means period evidence is scoped/incomplete; presentation must not label local totals as authoritative. */
  evidenceComplete?: boolean;
  achieved: number;
  target: number;
  remaining: number;
  percent: number | null;
  excess?: number;
  difference?: number;
  excessPercent?: number | null;
  metrics?: GoalProgressMetric[];
  items?: GoalProgressItem[];
  from: string;
  to: string;
  unit: string;
  sourceIds: string[];
  sources: ReportSource[];
  status: "notStarted" | "active" | "ended" | "invalid";
  notes: string[];
}
export type { GoalProgressMetric } from "./operations-commercial-reports";
export interface GoalProgressItem extends GoalProgressMetric {
  id: string;
  name: string;
  type: string;
  kind: "regular" | "custom";
  size: string;
  color: string;
  colorNumber: string;
  productId?: string;
}
/** Server-derived totals for a visible goal; source arrays must be authorization-filtered by the server. */
export interface GoalProgressEnvelope {
  version: number;
  contentVersion: number;
  startAt: string;
  endAt: string;
  asOf: string;
  progress: GoalProgress;
}
export type GoalProgressSnapshot = OpState & {
  goalProgressById?: Record<string, GoalProgressEnvelope>;
};

const number = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const nonnegative = (value: unknown) => Math.max(0, number(value));
const text = (value: unknown) => (value == null ? "" : String(value));
// Disabled facts retain their original totals/dates. Cascade-deleted orders are
// administrative witnesses only; their physical operational children/ledger are removed.
// Ordinary non-order deletion keeps its existing audit/ledger policy.
const reportState = (snapshot: OpState): OpState => ({
  ...snapshot,
  records: snapshot.records.filter(
    (r) =>
      r.data.adminLifecycle?.state !== "deleted" &&
      !isProductionOrderCascadeDeleted(r),
  ),
});
function orderRequesterValues(data: OpData): ReportRow["values"] {
  const { date, time } = orderReceiptParts(data.dueAt);
  return {
    "العميل طالب الإنتاج": text(data.customer?.name) || null,
    "الشخص المسؤول": text(data.customer?.responsible) || null,
    "جوال العميل": text(data.customer?.phone) || null,
    "المواصفات الفنية":
      orderTechnicalSpecifications(data.yarnComposition) || null,
    "موعد الاستلام المطلوب": date
      ? `${date}${time ? ` ${time} — بتوقيت الرياض` : ""}`
      : null,
  };
}
/** Date-only values are business dates, timestamps are converted to Riyadh. Invalid dates never leak into a period. */
export function operationsBusinessDate(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
      ? value
      : null;
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T/.test(value) ||
    !/(Z|[+-]\d{2}:?\d{2})$/i.test(value)
  )
    return null;
  if (operationsBusinessDate(value.slice(0, 10)) === null) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
const validDay = (value: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) && operationsBusinessDate(value) === value;
const inPeriod = (date: string | null, from: string, to: string) =>
  date !== null && date >= from && date <= to;
const shiftDay = (day: string, count: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
};
/** Daily, rolling seven-day week, calendar month, or the exact custom dates. */
export function operationsPeriod(
  period: ReportPeriod,
  now: Date = new Date(),
  custom?: { from: string; to: string },
) {
  const today = operationsBusinessDate(now.toISOString())!;
  if (period === "custom") return custom ?? { from: today, to: today };
  if (period === "weekly") return { from: shiftDay(today, -6), to: today };
  if (period === "monthly")
    return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: today, to: today };
}
const source = (
  record: OpRecord,
  date: string,
  event?: OpEvent,
  movement?: OpMovement,
): ReportSource => ({
  recordId: record.id,
  reference: record.reference,
  kind: record.kind,
  date,
  ...(event
    ? {
        eventId: event.id,
        actorId: event.actorId,
        signature: event.signature,
        version: event.version,
        action: event.action,
        at: event.at,
        actorName: event.actorName,
        ...(ADMIN_LIFECYCLE_ACTION_NAMES[event.action]
          ? {
              at: event.at,
              actorName: event.actorName,
              reason: text(
                adminLifecycleEventValues(event)["سبب الإجراء الإداري"],
              ),
              notes: text(
                adminLifecycleEventValues(event)["ملاحظات الإجراء الإداري"],
              ),
            }
          : {}),
      }
    : { actorId: record.ownerId, version: record.version }),
  ...(movement ? { movementId: movement.id, actorId: movement.actorId } : {}),
});
const sourcesUnique = (sources: ReportSource[]) =>
  Array.from(
    new Map(
      sources.map((s) => [
        `${s.recordId}:${s.eventId ?? ""}:${s.movementId ?? ""}:${s.date}`,
        s,
      ]),
    ).values(),
  );
const sum = <T>(items: T[], get: (item: T) => number) =>
  items.reduce((total, item) => total + get(item), 0);
const row = (
  id: string,
  values: ReportRow["values"],
  sources: ReportSource[] = [],
): ReportRow => ({ id, values, sources: sourcesUnique(sources) });
const receivedReturn = (r: OpRecord, state: OpState) =>
  !["draft", "sent", "pending", "rejected", "cancelled", "canceled"].includes(
    r.status,
  ) &&
  (["received", "accepted", "completed", "finalized"].includes(r.status) ||
    state.events.some(
      (e) => e.recordId === r.id && e.action === "return.receive",
    ));
const issuedInvoice = (r: OpRecord) =>
  !["draft", "pending", "rejected", "cancelled", "canceled", "void"].includes(
    r.status,
  );
const productMatches = (data: OpData, goal: OpData) =>
  ["name", "size", "color"].every(
    (key) => !text(goal[key]) || text(data[key]) === text(goal[key]),
  );
const batchProducts = (data: OpData): OpData[] =>
  Array.isArray(data.products) && data.products.length ? data.products : [data];
const batchQuantity = (data: OpData) =>
  sum(
    batchProducts(data),
    (p) => nonnegative(p.firstPairs) + nonnegative(p.secondPairs),
  );
/** Report-only validation: missing/invalid facts are never coerced into zero. */
const savedAmount = (value: unknown, integer = false): number | null => {
  if (
    !["string", "number"].includes(typeof value) ||
    (typeof value === "string" && !value.trim())
  )
    return null;
  const amount = Number(value);
  return Number.isFinite(amount) &&
    amount >= 0 &&
    (!integer || Number.isSafeInteger(amount))
    ? amount
    : null;
};
const precise = (value: number) => Number(value.toFixed(6));
const savedSum = (values: (number | null)[]) =>
  values.length && values.every((value) => value !== null)
    ? precise(sum(values, (value) => value!))
    : null;
const savedTime = (value: unknown): string | null =>
  typeof value === "string" &&
  value.includes("T") &&
  operationsBusinessDate(value) !== null
    ? value
    : null;
const savedInterval = (data: OpData): [number, number] | null => {
  const start = savedTime(data.startedAt),
    end = savedTime(data.endedAt ?? data.finishedAt);
  if (!start || !end) return null;
  const a = Date.parse(start),
    b = Date.parse(end);
  return b >= a ? [a, b] : null;
};
const riyadhTime = (value: unknown): string | null => {
  const at = savedTime(value);
  if (!at) return null;
  return (
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(new Date(at)) + " — بتوقيت الرياض"
  );
};
/** Clip to the chosen Riyadh business days and merge overlapping machine intervals. */
const intervalUnionHours = (
  intervals: [number, number][],
  from: string,
  to: string,
) => {
  const lower = Date.parse(`${from}T00:00:00+03:00`),
    upper = Date.parse(`${shiftDay(to, 1)}T00:00:00+03:00`);
  const clipped = intervals
    .map(([a, b]) => [Math.max(a, lower), Math.min(b, upper)])
    .filter(([a, b]) => b >= a)
    .sort((a, b) => a[0] - b[0]);
  if (!clipped.length) return null;
  let [start, end] = clipped[0],
    total = 0;
  for (const [a, b] of clipped.slice(1)) {
    if (a <= end) end = Math.max(end, b);
    else {
      total += end - start;
      start = a;
      end = b;
    }
  }
  return precise((total + end - start) / 3_600_000);
};
const savedComponents = (data: OpData): OpData[] =>
  Array.isArray(data.components)
    ? data.components
    : Array.isArray(data.technicalProfile?.components)
      ? data.technicalProfile.components
      : [];
const recordEvents = (state: OpState, id: string, action?: string) =>
  state.events
    .filter((e) => e.recordId === id && (!action || e.action === action))
    .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version);
function correctionFacts(state: OpState) {
  return state.records
    .filter((r) => r.kind === "correction" && r.status === "applied")
    .map((record) => {
      const event = recordEvents(state, record.id, "record.correct").at(-1);
      const data = (event?.snapshot ?? record.data) as OpCorrectionData;
      return {
        record,
        event,
        data,
        date:
          operationsBusinessDate(data.correctedAt) ??
          operationsBusinessDate(event?.at ?? record.createdAt),
        effects: (Array.isArray(data.financialEffects)
          ? data.financialEffects
          : []) as OpFinancialEffect[],
      };
    })
    .sort((a, b) =>
      (a.data.correctedAt ?? a.record.createdAt).localeCompare(
        b.data.correctedAt ?? b.record.createdAt,
      ),
    );
}
/** A later void/supersession never erases the original operation's business-date history. */
function historicalFinancialRecords(state: OpState) {
  const corrections = correctionFacts(state);
  return state.records.map((record) => {
    const original = corrections.find((c) => c.data.originalId === record.id)
      ?.data.originalSnapshot;
    return ["invoice", "return", "collection"].includes(record.kind) &&
      original?.id === record.id
      ? original
      : record;
  });
}
function financialEvent(state: OpState, record: OpRecord, action: string) {
  return (
    (record.kind === "invoice"
      ? recordEvents(state, record.id, "invoice.save").at(-1)
      : undefined) ??
    recordEvents(state, record.id, action).at(-1) ??
    (record.data.correctionId
      ? recordEvents(state, record.id, "record.correct").at(-1)
      : undefined)
  );
}
const recordActionDate = (state: OpState, r: OpRecord, action: string) => {
  const events = recordEvents(state, r.id, action);
  return events.length
    ? operationsBusinessDate(events[events.length - 1].at)
    : null;
};
/** Only resolve an independently authorized document; stock visibility never grants document access. */
function movementCreatingEvent(state: OpState, movement: OpMovement) {
  const record = state.records.find((r) => r.id === movement.recordId);
  if (!movement.recordId || !record) return undefined;
  const action = {
    in: "stock.transfer",
    sale: "sales.deliver",
    return: "return.receive",
    correction_in: "record.correct",
    correction_out: "record.correct",
  }[movement.type];
  const candidates = state.events.filter(
    (e) =>
      e.recordId === movement.recordId &&
      (e.action === action ||
        (record.data.correctionId &&
          e.action === "record.correct" &&
          e.snapshot.correctionId === record.data.correctionId)) &&
      (!movement.correctionId || e.recordId === movement.correctionId) &&
      e.actorId === movement.actorId &&
      new Date(e.at).getTime() === new Date(movement.at).getTime(),
  );
  const commandKey = movement.key.replace(/#movement-\d+$/, "");
  const keyed = candidates.filter(
    (e) => e.key === commandKey || e.key.startsWith(`${commandKey}#`),
  );
  // Older snapshots may omit the command-key relationship. Never guess between multiple events.
  return keyed.length === 1
    ? keyed[0]
    : commandKey === movement.key && candidates.length === 1
      ? candidates[0]
      : undefined;
}
function batchFact(state: OpState, record: OpRecord, through?: string) {
  const events = recordEvents(state, record.id, "batch.finish").filter(
    (event) =>
      !through || (operationsBusinessDate(event.at) ?? "9999") <= through,
  );
  const event = events[events.length - 1];
  const hasEvents = state.events.some(
    (candidate) =>
      candidate.recordId === record.id && candidate.action === "batch.finish",
  );
  const data = event ? event.snapshot : hasEvents ? {} : record.data;
  const date =
    (event ? operationsBusinessDate(event.at) : null) ??
    operationsBusinessDate(data.endedAt);
  return { record, event, data, date };
}
function invoiceResponsible(state: OpState, invoice: OpRecord): number {
  const id =
    invoice.data.salesOrderId ?? invoice.data.orderId ?? invoice.data.saleId;
  const order = state.records.find(
    (r) => r.id === id && r.kind === "sales_order",
  );
  return number(
    invoice.data.responsibleId ??
      invoice.data.salespersonId ??
      invoice.data.representativeId ??
      order?.data.responsibleId ??
      order?.ownerId ??
      invoice.ownerId,
  );
}
function originalInvoice(state: OpState, returned: OpRecord) {
  const id =
    returned.data.originalInvoiceId ??
    returned.data.invoiceId ??
    returned.data.saleId;
  return state.records.find(
    (r) =>
      r.kind === "invoice" &&
      (r.id === id ||
        (id &&
          (r.data.salesOrderId ?? r.data.orderId ?? r.data.saleId) === id) ||
        (returned.data.originalInvoiceNumber &&
          r.data.invoiceNumber === returned.data.originalInvoiceNumber)),
  );
}
function invoiceProductMatches(data: OpData, goal: OpData) {
  if (!["name", "size", "color"].some((key) => text(goal[key]))) return true;
  // Never allocate a mixed invoice amount to a product without priced line amounts.
  return Array.isArray(data.lines) && data.lines.length
    ? data.lines.every((line: OpData) => productMatches(line, goal))
    : productMatches(data, goal);
}
const goalLineMatches = (product: OpData, line: OpData, custom: boolean) => {
  const id = text(product.productId ?? product.productSnapshot?.id);
  if (line.productId && id !== text(line.productId)) return false;
  if (!line.productId && line.name && text(product.name) !== text(line.name)) return false;
  if (line.type && product.type !== line.type) return false;
  if (custom) return true;
  return ["size", "color", "colorNumber"].every(k => text(product[k]) === text(line[k]));
};
function calculateGoalProgressV2(goal: OpRecord, state: OpState, now: Date): GoalProgress {
  const d = goal.data, production = ["production", "custom"].includes(d.goalType);
  const start = goalTimestamp(d.startAt), end = goalTimestamp(d.endAt), current = now.getTime();
  const upper = end === null ? current : Math.min(end, current);
  const from = text(d.startAt), to = Number.isFinite(upper) ? new Date(upper).toISOString() : text(d.endAt);
  const lines: OpData[] = production && Array.isArray(d.lines) ? d.lines : [];
  const target = production ? sum(lines, l => nonnegative(l.pairs)) : nonnegative(d.goalType === "sales" ? d.targetSalesAmount : d.targetCollectionAmount);
  const unit = production ? "زوج" : "ريال", notes = new Set<string>();
  const valid = start !== null && end !== null && start <= end && Number.isFinite(current);
  const status: GoalProgress["status"] = !valid ? "invalid" : current < start! ? "notStarted" : current > end! ? "ended" : "active";
  let metrics: GoalProgressMetric[] = [], items: GoalProgressItem[] = [];
  if (!valid) notes.add("فترة الهدف غير صالحة؛ يلزم تاريخ ووقت صريحان لبداية الهدف ونهايته.");
  if (production) {
    const counts = lines.map(() => 0), evidence = lines.map(() => [] as ReportSource[]);
    const ready = goalV2ExecutionReady(goal);
    if (!ready) notes.add("الهدف ينتظر اعتماد المدير العام واستلام مسؤول التنفيذ للنسخة الحالية؛ لا تنفيذ محتسب.");
    if (valid && ready && upper >= start!) {
      const used = new Set<string>();
      for (const record of state.records.filter(r => r.kind === "batch")) {
        const finishes = recordEvents(state, record.id, "batch.finish");
        // Revisions replace this batch's saved output, never add the same batch twice.
        const event = finishes.filter(e => (goalTimestamp(e.at) ?? Infinity) <= upper).at(-1);
        if (!event || used.has(record.id)) continue;
        const at = goalTimestamp(event.at);
        const initialAt = goalTimestamp(finishes[0]?.at);
        if (initialAt !== null && initialAt < start!) {
          notes.add(`الدفعة ${record.reference}: إنهاؤها الأصلي خارج الفترة؛ إعادة حفظ الإنهاء ليست إنتاجًا جديدًا.`); continue;
        }
        if (at === null || at < start! || at > upper || at < goalTimestamp(d.receivedAt)!) continue;
        const actual = event.snapshot;
        const order = state.records.find(r => r.kind === "production_order" && r.id === actual.orderId);
        const link = { ...order?.data, ...Object.fromEntries(Object.entries(actual).filter(([, value]) => value !== undefined && value !== null)) };
        if ((actual.goalId ?? actual.planId ?? order?.data.goalId ?? order?.data.planId) !== goal.id) continue;
        if (Number(event.actorId) !== Number(d.executorId ?? d.assigneeId ?? goal.assigneeId)) continue;
        const semantic = link.planContentVersion ?? link.goalContentVersion ?? link.planApprovedContentVersion ?? link.planApprovalSnapshot?.generalApprovedContentVersion;
        const approved = link.planApprovedVersion ?? link.sourceVersion;
        if (semantic !== undefined ? semantic !== d.contentVersion : approved !== d.contentVersion) {
          notes.add(`الدفعة ${record.reference}: نسخة ربط الهدف ناقصة أو غير مطابقة؛ لم تنسب إلى نسخة هدف أخرى.`); continue;
        }
        for (const product of batchProducts(actual)) {
          const lineId = product.planLineId ?? actual.planLineId ?? order?.data.planLineId;
          const candidates = lines.map((line, index) => ({ line, index })).filter(({ line }) =>
            (lineId ? line.id === lineId : lines.length === 1) &&
            goalLineMatches(product, line, (line.kind ?? (d.goalType === "custom" ? "custom" : "regular")) === "custom"));
          if (candidates.length !== 1) { notes.add(`الدفعة ${record.reference}: بند هدف أو هوية منتج غير محسومة؛ لا مطابقة بالاسم عند وجود معرّف.`); continue; }
          const first = savedAmount(product.firstPairs, true), second = savedAmount(product.secondPairs, true);
          if (first === null || second === null) { notes.add(`الدفعة ${record.reference}: النخبان الفعليان غير مكتملين؛ لم يفترض إنتاج.`); continue; }
          const { index } = candidates[0];
          counts[index] += first + second;
          evidence[index].push({ ...source(record, operationsBusinessDate(event.at)!, event), at: event.at });
        }
        used.add(record.id);
      }
    }
    items = lines.map((line, index) => ({
      ...goalProgressMetric(`line:${line.id}`, text(line.name), nonnegative(line.pairs), counts[index], "زوج", evidence[index]),
      id: text(line.id), name: text(line.name), type: text(line.type),
      kind: line.kind ?? (d.goalType === "custom" ? "custom" : "regular"),
      size: text(line.size), color: text(line.color), colorNumber: text(line.colorNumber),
      ...(line.productId ? { productId: text(line.productId) } : {}),
    }));
    metrics = [goalProgressMetric("productionPairs", d.goalType === "custom" ? "إنتاج التصنيع الخاص الفعلي" : "إجمالي الإنتاج الفعلي", target,
      sum(items, item => item.achieved), "زوج", items.flatMap(item => item.sources))];
    notes.add("المتحقق من batch.finish مرة لكل دفعة؛ البدء ونقل المراحل والتخزين لا يضافون إلى الإنتاج مرة أخرى. تجاوز الهدف الشهري لا يجيز تجاوز حصة مصدر الإنتاج.");
  } else if (["sales", "collection"].includes(d.goalType)) {
    const financial = calculateGoalFinancialMetricsV2(goal, state, from, to);
    metrics = financial.metrics;
    financial.notes.forEach(note => notes.add(note));
  } else notes.add("نوع الهدف غير مدعوم؛ لم تختلق قيمة متحققة.");
  const primary = metrics.find(m => m.key === (production ? "productionPairs" : d.goalType === "sales" ? "salesAmount" : "collectionAmount")) ??
    goalProgressMetric("unknown", "نوع غير مدعوم", target, 0, unit);
  return { achieved: primary.achieved, target, remaining: primary.remaining, percent: valid ? primary.percent : null,
    excess: primary.excess, difference: primary.difference, excessPercent: valid ? primary.excessPercent : null,
    from, to, unit, metrics, items, sources: primary.sources,
    sourceIds: primary.sourceIds, status, notes: [...notes] };
}

function calculateLegacyGoalProgress(
  goal: OpRecord,
  state: OpState,
  now: Date = new Date(),
): GoalProgress {
  state = reportState(state);
  const data = goal.data;
  const from = text(data.startDate);
  const end = text(data.endDate);
  const today = operationsBusinessDate(now.toISOString())!;
  const target = nonnegative(data.target);
  const to = validDay(end) && end < today ? end : today;
  const type = text(data.goalType);
  const unit = type === "production" || type === "custom" ? "زوج" : "ريال";
  const base = { target, from, to, unit, notes: [] as string[] };
  if (!validDay(from) || !validDay(end) || from > end)
    return {
      ...base,
      achieved: 0,
      remaining: target,
      percent: null,
      status: "invalid",
      sources: [],
      sourceIds: [],
      notes: ["فترة الهدف غير صالحة."],
    };
  if (["sales", "collection"].includes(type) && from.slice(0, 7) === end.slice(0, 7) &&
    state.records.some((r) => ["invoice", "collection"].includes(r.kind) && r.data.commercialWorkflowVersion === 2)) {
    const monthly = buildCommercialReports({
      ...state,
      records: [...state.records.filter((r) => r.id !== goal.id), goal],
    }, from, end, { asOf: to, month: from.slice(0, 7), now })
      .monthlyGoals.find((entry) => entry.goalId === goal.id);
    if (monthly) return {
      ...base,
      achieved: monthly.achieved,
      remaining: Math.max(0, target - monthly.achieved),
      percent: target > 0 ? (monthly.achieved * 100) / target : null,
      sources: monthly.sources.filter((s) => s.recordId !== goal.id),
      sourceIds: [...new Set(monthly.sources.filter((s) => s.recordId !== goal.id).map((s) => s.recordId))],
      notes: monthly.notes,
      status: today < from ? "notStarted" : today > end ? "ended" : "active",
    };
  }
  const assignee = data.assigneeId ?? goal.assigneeId;
  const assigned = (id: number) => assignee == null || number(assignee) === id;
  const sources: ReportSource[] = [];
  const financialRecords = historicalFinancialRecords(state);
  let achieved = 0;
  if (type === "production" || type === "custom") {
    for (const record of state.records.filter((r) => r.kind === "batch")) {
      const fact = batchFact(state, record);
      const order = state.records.find(
        (r) => r.kind === "production_order" && r.id === fact.data.orderId,
      );
      if (
        (fact.data.planId ?? order?.data.planId) !== goal.id ||
        !inPeriod(fact.date, from, to) ||
        !assigned(fact.event?.actorId ?? record.ownerId)
      )
        continue;
      let qty = 0;
      for (const p of batchProducts(fact.data))
        if (
          productMatches(p, data) &&
          (!data.type || p.type === data.type) &&
          (type !== "custom" || p.type === "تصنيع خاص")
        )
          qty += nonnegative(p.firstPairs) + nonnegative(p.secondPairs);
      if (qty > 0) {
        achieved += qty;
        sources.push(source(record, fact.date!, fact.event));
      }
    }
  } else if (type === "sales") {
    for (const invoice of financialRecords.filter(
      (r) => r.kind === "invoice" && issuedInvoice(r),
    )) {
      const date = operationsBusinessDate(invoice.data.invoiceDate);
      if (
        inPeriod(date, from, to) &&
        assigned(invoiceResponsible(state, invoice)) &&
        invoiceProductMatches(invoice.data, data)
      ) {
        achieved += nonnegative(invoice.data.amount);
        sources.push(
          source(
            invoice,
            date!,
            financialEvent(state, invoice, "sales.deliver"),
          ),
        );
      }
    }
    for (const returned of financialRecords.filter(
      (r) => r.kind === "return" && receivedReturn(r, state),
    )) {
      const date = operationsBusinessDate(returned.data.invoiceDate);
      const invoice = originalInvoice(state, returned);
      const responsible = invoice
        ? invoiceResponsible(state, invoice)
        : number(returned.data.responsibleId ?? returned.ownerId);
      if (
        inPeriod(date, from, to) &&
        assigned(responsible) &&
        productMatches(returned.data, data)
      ) {
        achieved -= nonnegative(returned.data.amount);
        sources.push(
          source(
            returned,
            date!,
            financialEvent(state, returned, "return.receive"),
          ),
        );
      }
    }
    if (["name", "size", "color"].some((k) => text(data[k])))
      base.notes.push(
        "مبلغ الفاتورة المختلطة لا يوزع تخمينيًا على منتج؛ تُحسب الفواتير التي تخص المنتج كاملًا فقط.",
      );
  } else if (type === "collection") {
    for (const record of financialRecords.filter(
      (r) =>
        r.kind === "collection" &&
        !["draft", "rejected", "cancelled"].includes(r.status),
    )) {
      const event = financialEvent(state, record, "collection.save");
      const date = commercialReceiptDate(record, state);
      if (
        inPeriod(date, from, to) &&
        assigned(number(record.data.salespersonId ?? record.data.responsibleId ?? record.ownerId))
      ) {
        achieved += nonnegative(record.data.amount);
        sources.push(source(record, date!, event));
      }
    }
  } else base.notes.push("نوع الهدف غير مدعوم؛ لم تُختلق قيمة متحققة.");
  if (type === "sales" || type === "collection")
    for (const correction of correctionFacts(state)) {
      if (!inPeriod(correction.date, from, to)) continue;
      for (const effect of correction.effects) {
        if (
          type === "collection"
            ? effect.account !== "collections"
            : !["sales", "returns"].includes(effect.account)
        )
          continue;
        const original = correction.data.originalSnapshot;
        const affected =
          financialRecords.find((r) => r.id === effect.originalRecordId) ??
          original;
        if (!affected) continue;
        const invoice =
          affected.kind === "return"
            ? originalInvoice(state, affected)
            : affected;
        const responsible =
          type === "collection"
            ? number(affected.data.salespersonId ?? affected.data.responsibleId ?? affected.ownerId)
            : invoice
              ? invoiceResponsible(state, invoice)
              : number(affected.data.responsibleId ?? affected.ownerId);
        if (
          !assigned(responsible) ||
          (type === "sales" &&
            !(effect.account === "sales"
              ? invoiceProductMatches(affected.data, data)
              : productMatches(affected.data, data)))
        )
          continue;
        achieved +=
          number(effect.amount) * (effect.account === "returns" ? -1 : 1);
        sources.push(
          source(correction.record, correction.date!, correction.event),
        );
      }
    }
  return {
    ...base,
    achieved,
    remaining: Math.max(0, target - achieved),
    percent: target > 0 ? (achieved * 100) / target : null,
    sources: sourcesUnique(sources),
    sourceIds: [...new Set(sources.map((s) => s.recordId))],
    status: today < from ? "notStarted" : today > end ? "ended" : "active",
  };
}

export function calculateGoalProgress(goal: OpRecord, state: OpState, now: Date = new Date()): GoalProgress {
  const derived = (state as GoalProgressSnapshot).goalProgressById?.[goal.id];
  if (goal.data.goalWorkflowVersion === 2 && derived &&
    derived.version === goal.version && derived.contentVersion === goal.data.contentVersion &&
    goalTimestamp(derived.startAt) === goalTimestamp(goal.data.startAt) &&
    goalTimestamp(derived.endAt) === goalTimestamp(goal.data.endAt) &&
    goalTimestamp(derived.asOf) === now.getTime() &&
    goalTimestamp(derived.progress.from) === goalTimestamp(goal.data.startAt) &&
    goalTimestamp(derived.progress.to) === Math.min(goalTimestamp(goal.data.endAt) ?? Infinity, now.getTime()))
    return { ...derived.progress, notes: [...new Set([...derived.progress.notes,
      "إجماليات الهدف مشتركة بإذن الاطلاع من دفتر العمليات الكامل؛ تفاصيل المصادر حسب الصلاحيات، ولا يمنح الإجمالي فتح مستند غير مخوّل."])] };
  if (goal.data.goalWorkflowVersion === 2) {
    const local = calculateGoalProgressV2(goal, reportState(state), now);
    if (derived) return { ...local, evidenceComplete: false, notes: [...local.notes,
      "إجمالي الهدف متاح بفترته الأصلية؛ التقرير الجزئي أو المختلف عن وقت اللقطة يتطلب أدلة الفترة كاملة، ولم يستخدم إجمالي الفترة الأصلية أو صفرًا مفترضًا."] };
    return local;
  }
  const progress = calculateLegacyGoalProgress(goal, state, now);
  const key = ["production", "custom"].includes(goal.data.goalType) ? "productionPairs" : goal.data.goalType === "sales" ? "salesAmount" : "collectionAmount";
  const metric = goalProgressMetric(key, "تقدم الهدف السابق", progress.target, progress.achieved, progress.unit, progress.sources);
  return { ...progress, excess: metric.excess, difference: metric.difference, excessPercent: metric.excessPercent,
    metrics: [{ ...metric, percent: progress.percent }], items: [] };
}

export function buildOperationsReport(
  snapshot: OpState,
  from: string,
  to: string,
  filters: ReportFilters = {},
): OperationsReport {
  if (!validDay(from) || !validDay(to) || from > to)
    throw new RangeError(
      "اختر فترة صحيحة: من وتاريخ إلى بصيغة YYYY-MM-DD، دون عكس التاريخين.",
    );
  const state = reportState(snapshot);
  const byId = new Map(snapshot.records.map((r) => [r.id, r]));
  const machines = state.records.filter((r) => r.kind === "machine");
  const orderColumns = ["رقم الطلب", "تاريخ الطلب", "نوع الطلب", "مصدر الإنتاج", "مرجع مصدر الإنتاج", "تاريخ مصدر الإنتاج", "إصدار اعتماد الخطة"];
  const identityValues = (
    identity: ProductionOrderIdentity | null,
  ): ReportRow["values"] => ({
    "رقم الطلب": identity?.orderNumber ?? null,
    "تاريخ الطلب": operationsBusinessDate(identity?.orderDate),
    "نوع الطلب": identity
      ? identity.orderKind === "sample"
        ? "عينة"
        : "منتج"
      : null,
  });
  const orderValues = (record: OpRecord, data?: OpData): ReportRow["values"] => ({
    ...identityValues(productionOrderIdentity(state.records, data ? { ...record, data: { ...record.data, ...data } } : record)),
    ...((data?.sourceKind ?? record.data.sourceKind) === "plan" ? {
      "مصدر الإنتاج": "خطة إنتاج معتمدة", "مرجع مصدر الإنتاج": data?.sourceReference ?? record.data.sourceReference ?? null,
      "تاريخ مصدر الإنتاج": operationsBusinessDate(data?.sourceDate ?? record.data.sourceDate), "إصدار اعتماد الخطة": data?.planApprovedVersion ?? record.data.planApprovedVersion ?? null,
    } : {}),
  });
  const shifts = state.records.filter((r) => r.kind === "shift");
  const allFacts = state.records
    .filter((r) => r.kind === "batch")
    .map((r) => batchFact(state, r, to));
  const periodFacts = allFacts.filter(
    (f) =>
      inPeriod(f.date, from, to) &&
      (!filters.machineId || f.data.machineId === filters.machineId) &&
      (!filters.shiftId || f.data.shiftId === filters.shiftId),
  );
  const machineWorked = (id: string) =>
    periodFacts.some(
      (f) => f.data.machineId === id && batchQuantity(f.data) > 0,
    );
  const statusFilter = filters.machineStatus;
  const statusMatches = (worked: boolean) =>
    !statusFilter ||
    statusFilter === "all" ||
    (worked
      ? ["worked", "working", "عملت"]
      : ["idle", "not_worked", "لم تعمل"]
    ).includes(statusFilter);
  const allowedMachines = machines.filter(
    (m) =>
      (!filters.machineId || m.id === filters.machineId) &&
      statusMatches(machineWorked(m.id)),
  );
  const allowedIds = new Set(allowedMachines.map((m) => m.id));
  const facts = periodFacts.filter(
    (f) =>
      (!filters.machineStatus && !filters.machineId) ||
      allowedIds.has(text(f.data.machineId)),
  );
  const filtered = !!(
    filters.machineId ||
    filters.shiftId ||
    (filters.machineStatus && filters.machineStatus !== "all")
  );
  const matchesRecord = (record: OpRecord | undefined): boolean => {
    if (!filtered) return true;
    if (!record) return false;
    if (record.kind === "batch")
      return (
        (!filters.machineId || record.data.machineId === filters.machineId) &&
        (!filters.shiftId || record.data.shiftId === filters.shiftId) &&
        (!statusFilter ||
          statusFilter === "all" ||
          allowedIds.has(text(record.data.machineId)))
      );
    const batchId = record.data.batchId;
    if (batchId) return matchesRecord(byId.get(batchId));
    if (record.kind === "correction")
      return matchesRecord(byId.get(record.data.originalId));
    const linkedBatches = allFacts.filter(
      (f) =>
        f.data.orderId === record.id ||
        f.data.yarnRequestId === record.id ||
        (record.data.productionOrderId &&
          f.data.orderId === record.data.productionOrderId),
    );
    return linkedBatches.some((f) => matchesRecord(f.record));
  };
  const allMachines: MachineReportRow[] = [];
  for (const machine of allowedMachines) {
    const machineFacts = facts.filter(
      (f) => f.data.machineId === machine.id && batchQuantity(f.data) > 0,
    );
    const groups = new Map<string, MachineReportRow>();
    for (const f of machineFacts)
      for (const product of batchProducts(f.data)) {
        const first = nonnegative(product.firstPairs),
          second = nonnegative(product.secondPairs);
        if (first + second === 0) continue;
        const shiftId = text(f.data.shiftId);
        const key = JSON.stringify([
          product.name ?? "",
          product.size ?? "",
          product.color ?? "",
          product.colorNumber ?? "",
          shiftId,
        ]);
        const current = groups.get(key) ?? {
          machineId: machine.id,
          machineName: text(machine.data.name || machine.reference),
          machineStatus: "worked",
          status: "عملت",
          name: text(product.name),
          size: text(product.size),
          color: text(product.color),
          colorNumber: text(product.colorNumber),
          shiftId,
          shiftName: text(byId.get(shiftId)?.data.name),
          pairs: 0,
          firstPairs: 0,
          secondPairs: 0,
          dozens: 0,
          remainderPairs: 0,
          batchIds: [],
          sources: [],
        };
        current.firstPairs += first;
        current.secondPairs += second;
        current.pairs += first + second;
        current.dozens = Math.floor(current.pairs / 12);
        current.remainderPairs = current.pairs % 12;
        if (!current.batchIds.includes(f.record.id))
          current.batchIds.push(f.record.id);
        current.sources.push(source(f.record, f.date!, f.event));
        groups.set(key, current);
      }
    if (!groups.size)
      allMachines.push({
        machineId: machine.id,
        machineName: text(machine.data.name || machine.reference),
        machineStatus: "idle",
        status: "لم تعمل",
        name: "",
        size: "",
        color: "",
        shiftId: filters.shiftId ?? "",
        shiftName: text(byId.get(filters.shiftId ?? "")?.data.name),
        pairs: 0,
        firstPairs: 0,
        secondPairs: 0,
        dozens: 0,
        remainderPairs: 0,
        batchIds: [],
        sources: [source(machine, from)],
      });
    else allMachines.push(...groups.values());
  }
  const sections: ReportSection[] = [];
  const notes = [
    "الأرقام من السجلات المخوّل بها فقط. غياب المصدر يعني عدم وجود نشاط مسجل، وليس إثباتًا على توقف المصنع.",
    "الورديّة والأسبوع: الأسبوع آخر سبعة أيام، والشهر من بدايته إلى اليوم؛ الفترة المخصصة شاملة ليومي البداية والنهاية.",
    "المخزون الافتتاحي قبل يوم البداية والختامي حتى نهاية يوم النهاية من الحركات، لا من الرصيد الحالي.",
    "خيوط الإنتاج والمواد الخام والمراحل من أحداث الاستلام والصرف والتسليم وصورها؛ كميات الجولة فروق العدادات التراكمية، والنواقص آخر صورة وليست جمعًا مكررًا. لا تجمع جرامات الخيوط مع وحدات المواد المختلفة.",
    "شروط طلب المواد: توفير الكمية خلال 8 ساعات عمل، وتأمين النواقص بواسطة نموذج أمر الشراء المعتمد. الدوام الأحد–الخميس 10:00–19:00 Asia/Riyadh؛ الجمعة والسبت خارج الدوام. الموعد الأساسي ثابت والوعد مستقل، وتقييم التأخر من وقت لقطة الخادم فقط.",
    "الأصل المالي محفوظ في تاريخه؛ أثر التصحيح المالي الموقع في تاريخ التصحيح، والبديل مستقل في تاريخ أعماله. حركات التعويض لا تُعد بيعًا أو مرتجعًا جديدًا.",
    "رقم الطلب وتاريخه هوية أصلية للعرض فقط؛ اختيار الفترة يبقى بتاريخ الإجراء الفعلي. إنشاء الملصق أو إعادة طباعته ليس دخولًا للمخزون.",
    "حذف أمر الإنتاج الكامل يزيل عملياته وتخصيصاته المرتبطة من التقارير والمجاميع، ويبقى شاهد إداري فقط. حذف الأعمال الأخرى يستبعد غير المنفذ مع حفظ تدقيقه. التعطيل وإعادة التفعيل لا يغيران الإنتاج أو المال أو حركات المخزون أو تواريخها الأصلية.",
    "مدة التشغيل هي الفرق بين البدء والإنهاء المسجلين وليست قياس حركة لحظيًا، ولا تستبعد استراحات غير مسجلة. ملخص كل ماكينة يدمج الفترات المتداخلة ويقتصر على تقاطعها مع الفترة المختارة؛ النواقص معلنة ولا تتحول إلى أصفار.",
    "أوزان مكونات المنتج واستهلاكها مشتقة من صورة التشغيل المحفوظة والنخبين الفعليين، دون قراءة أحدث ملف منتج. الهدر وإجمالي الخيوط المسجلان للدفعة يحتسبان مرة واحدة، ولا يوزع الهدر على أنواع الخيوط أو المنتجات تخمينيًا.",
  ];
  if (filtered)
    notes.push(
      "المرشحات تطبق على المصادر المرتبطة بماكينة/وردية؛ المستندات التجارية غير المرتبطة لا تُنسب إلى ماكينة تخمينيًا.",
    );
  const section = (
    id: string,
    title: string,
    columns: string[],
    rows: ReportRow[],
    totals: ReportSection["totals"] = {},
  ) => {
    const lifecycleColumns = new Set<string>();
    rows = rows.map((entry) => {
      // Historical timeline decisions must not acquire a later/current administrative reason.
      if (id === "orderTimeline") return entry;
      const annotations = entry.sources.flatMap((s) => {
        const record = byId.get(s.recordId);
        return record ? [adminLifecycleRecordValues(record)] : [];
      });
      const values: ReportRow["values"] = {};
      for (const annotation of annotations)
        for (const [key, value] of Object.entries(annotation)) {
          lifecycleColumns.add(key);
          const previous = values[key];
          values[key] =
            previous != null && previous !== value
              ? `${previous} | ${value ?? "غير مسجل"}`
              : value;
        }
      return { ...entry, values: { ...entry.values, ...values } };
    });
    columns = [...new Set([...columns, ...lifecycleColumns])];
    const result: ReportSection = { id, title, columns, rows, totals };
    sections.push(result);
    return result;
  };
  const orders = state.records.filter(
    (r) => r.kind === "production_order" && matchesRecord(r),
  );
  const orderRows: ReportRow[] = [];
  for (const r of orders) {
    const operationalEvents = recordEvents(state, r.id).filter(
      (e) => !ADMIN_LIFECYCLE_ACTION_NAMES[e.action],
    );
    const events = operationalEvents.filter((e) =>
      inPeriod(operationsBusinessDate(e.at), from, to),
    );
    if (events.length)
      for (const e of events)
        orderRows.push(
          row(
            e.id,
            {
              المرجع: r.reference,
              التاريخ: operationsBusinessDate(e.at)!,
              ...orderValues(r),
              الحالة: orderLifecycleStatusLabel(
                text(e.snapshot._status) ||
                  (e.action === "order.return"
                    ? "returned"
                    : e.action === "order.file"
                      ? "filed"
                      : e.action === "order.receive"
                        ? "sent"
                        : r.status),
                e.snapshot,
              ),
              "المخزن (زوج)":
                r.data.storedPairs == null
                  ? null
                  : nonnegative(r.data.storedPairs),
              "المتبقي للتخزين (زوج)":
                r.data.remainingPairs == null
                  ? null
                  : nonnegative(r.data.remainingPairs),
              "تاريخ الإكمال": operationsBusinessDate(r.data.completedAt),
              "وقت الإكمال": text(r.data.completedAt) || null,
              "مسؤول الإكمال": r.data.completedBy ?? null,
              "نوع الأمر": e.snapshot.orderKind === "sample" ? "عينة" : "منتج",
              المنتج: text(e.snapshot.name),
              المقاس: text(e.snapshot.size),
              اللون: text(e.snapshot.color),
              "اسم اللون": text(e.snapshot.color),
              "رقم اللون": text(e.snapshot.colorNumber) || null,
              ...orderRequesterValues(e.snapshot),
              ...orderTimelineProductValues(e.snapshot),
              ...orderTimelineDecisionValues(e),
              "وقت استلام المدير الفعلي":
                e.action === "order.receive" ? e.at : null,
              "مستلم الأمر": e.action === "order.receive" ? e.actorName : null,
              "عدد الإرسالات": e.snapshot.sendCount ?? null,
              "تعليمات التنفيذ": text(e.snapshot.instructions),
              "المطلوب (زوج)": nonnegative(e.snapshot.pairs),
              "المطلوب (درزن)":
                e.snapshot.pairs == null
                  ? null
                  : Math.floor(nonnegative(e.snapshot.pairs) / 12),
              "باقي المطلوب (زوج)":
                e.snapshot.pairs == null
                  ? null
                  : nonnegative(e.snapshot.pairs) % 12,
              الإجراء: e.action,
              المسؤول: e.actorName,
              الإصدار: e.version,
              التوقيع: e.signature ? "موثق" : "غير مسجل",
            },
            [source(r, operationsBusinessDate(e.at)!, e)],
          ),
        );
    else if (
      !operationalEvents.length &&
      inPeriod(operationsBusinessDate(r.createdAt), from, to)
    )
      orderRows.push(
        row(
          r.id,
          {
            المرجع: r.reference,
            التاريخ: operationsBusinessDate(r.createdAt)!,
            ...orderValues(r),
            الحالة: orderLifecycleStatusLabel(r.status, r.data),
            "المخزن (زوج)":
              r.data.storedPairs == null
                ? null
                : nonnegative(r.data.storedPairs),
            "المتبقي للتخزين (زوج)":
              r.data.remainingPairs == null
                ? null
                : nonnegative(r.data.remainingPairs),
            "تاريخ الإكمال": operationsBusinessDate(r.data.completedAt),
            "وقت الإكمال": text(r.data.completedAt) || null,
            "مسؤول الإكمال": r.data.completedBy ?? null,
            "نوع الأمر": r.data.orderKind === "sample" ? "عينة" : "منتج",
            المنتج: text(r.data.name),
            المقاس: text(r.data.size),
            اللون: text(r.data.color),
            "اسم اللون": text(r.data.color),
            "رقم اللون": text(r.data.colorNumber) || null,
            ...orderRequesterValues(r.data),
            ...orderTimelineProductValues(r.data),
            "وقت استلام المدير الفعلي": null,
            "مستلم الأمر": null,
            "عدد الإرسالات": r.data.sendCount ?? null,
            "تعليمات التنفيذ": text(r.data.instructions),
            "المطلوب (زوج)": nonnegative(r.data.pairs),
            "المطلوب (درزن)":
              r.data.pairs == null
                ? null
                : Math.floor(nonnegative(r.data.pairs) / 12),
            "باقي المطلوب (زوج)":
              r.data.pairs == null ? null : nonnegative(r.data.pairs) % 12,
            الإجراء: orderLifecycleStatusLabel(r.status, r.data),
            المسؤول: r.ownerId,
            الإصدار: r.version,
            التوقيع: "لا حدث توقيع مسجل",
          },
          [source(r, operationsBusinessDate(r.createdAt)!)],
        ),
      );
  }
  section(
    "orders",
    "أوامر الإنتاج",
    [
      "المرجع",
      "التاريخ",
      ...orderColumns,
      "الحالة",
      "نوع الأمر",
      "المنتج",
      "المقاس",
      "اسم اللون",
      "رقم اللون",
      "المواصفات الفنية",
      "المرفقات الفنية",
      "العميل طالب الإنتاج",
      "الشخص المسؤول",
      "جوال العميل",
      "موعد الاستلام المطلوب",
      "تعليمات التنفيذ",
      "المطلوب (زوج)",
      "المطلوب (درزن)",
      "باقي المطلوب (زوج)",
      ...Object.keys(
        orderTimelineDecisionValues({ action: "", snapshot: {} } as OpEvent),
      ),
      "المخزن (زوج)",
      "المتبقي للتخزين (زوج)",
      "تاريخ الإكمال",
      "وقت الإكمال",
      "مسؤول الإكمال",
      "وقت استلام المدير الفعلي",
      "مستلم الأمر",
      "عدد الإرسالات",
      "معرّف المنتج",
      "إصدار المنتج",
      "مكونات الزوج المحفوظة",
      "وزن الزوج (جم)",
      "تكلفة التصنيع للزوج (ر.س)",
      "تكلفة الخيوط للزوج (ر.س)",
      "التكلفة الإجمالية للزوج (ر.س)",
      "العملة",
      "الإجراء",
      "المسؤول",
      "الإصدار",
      "التوقيع",
    ],
    orderRows,
  );
  const timelineRows = buildProductionOrderTimeline(state)
    .filter(
      (entry) =>
        inPeriod(operationsBusinessDate(entry.at), from, to) &&
        matchesRecord(byId.get(entry.recordId)) &&
        (entry.action !== "yarn.consume" ||
          !filtered ||
          matchesRecord(byId.get(entry.batchId ?? ""))),
    )
    .map((entry) => {
      const record = byId.get(entry.recordId)!;
      const event = state.events.find((e) => e.id === entry.eventId)!;
      const date = operationsBusinessDate(entry.at)!;
      const identity = entry.order ?? {};
      const sources = entry.movementIds.length
        ? entry.movementIds.map((id) => ({
            ...source(
              record,
              date,
              event,
              state.movements.find((m) => m.id === id),
            ),
            ...identity,
          }))
        : [{ ...source(record, date, event), ...identity }];
      return row(
        entry.id,
        {
          المرجع: entry.reference,
          "التاريخ الفعلي": date,
          "وقت الإجراء الفعلي": entry.at,
          ...identityValues(entry.order),
          "معرّف الطلب": entry.order?.orderId ?? null,
          "معرّف الدفعة": entry.batchId,
          الدفعة: entry.batchReference,
          المرحلة: entry.stageLabel,
          الإجراء: entry.actionLabel,
          "رمز الإجراء": entry.action,
          المسؤول: entry.actorName,
          "معرّف المسؤول": entry.actorId,
          الإصدار: entry.version,
          "عدد الإرسالات": entry.sendCount,
          "إصدار الأمر المستلم": entry.receivedVersion,
          "المطلوب (زوج)": entry.requestedPairs,
          "المطلوب (درزن)":
            entry.requestedPairs === null
              ? null
              : Math.floor(entry.requestedPairs / 12),
          "باقي المطلوب (زوج)":
            entry.requestedPairs === null ? null : entry.requestedPairs % 12,
          "أول (زوج)": entry.firstPairs,
          "ثانٍ (زوج)": entry.secondPairs,
          "المخزن فعليًا (زوج)": entry.storedPairs,
          "حركات المخزون": entry.movementIds.join("، ") || null,
          ...entry.productValues,
          ...entry.decisionValues,
          "بنود المواد وكميات الجولة":
            entry.materialsLines
              ?.map(
                (line) =>
                  `${line.section === "threads" ? "خيط" : "مادة خام"}: ${line.name ?? "غير مسجل"} · رقم ${line.number ?? "غير مسجل"}${line.color ? ` · اللون ${line.color}` : ""}${line.colorNumber ? ` · رقم اللون ${line.colorNumber}` : ""} · المطلوب ${line.requested ?? "غير مسجل"} ${line.unit} · المصروف التراكمي ${line.issued ?? "غير مسجل"} · المستلم التراكمي ${line.received ?? "غير مسجل"} · صرف الجولة ${line.issueDelta} · استلام الجولة ${line.receiveDelta} · الناقص ${line.missing ?? "غير مسجل"}`,
              )
              .join(" | ") ?? null,
          التوقيع: entry.signature ? "موثق" : "غير مسجل",
        },
        sources,
      );
    });
  section(
    "orderTimeline",
    "تتبع أوامر الإنتاج",
    [
      "المرجع",
      "التاريخ الفعلي",
      "وقت الإجراء الفعلي",
      ...orderColumns,
      "معرّف الطلب",
      "معرّف الدفعة",
      "الدفعة",
      "المرحلة",
      "الإجراء",
      "رمز الإجراء",
      "المسؤول",
      "معرّف المسؤول",
      "الإصدار",
      "عدد الإرسالات",
      "إصدار الأمر المستلم",
      "المطلوب (زوج)",
      "المطلوب (درزن)",
      "باقي المطلوب (زوج)",
      "أول (زوج)",
      "ثانٍ (زوج)",
      "المخزن فعليًا (زوج)",
      "حركات المخزون",
      ...Object.keys(orderTimelineProductValues({})),
      ...Object.keys(
        orderTimelineDecisionValues({ action: "", snapshot: {} } as OpEvent),
      ),
      ...Object.keys(materialsWorkflowValues({})),
      ...Object.keys(productionExecutionValues({})),
      "بنود المواد وكميات الجولة",
      "التوقيع",
    ],
    timelineRows,
  );
  let yarnIssuedGrams = 0,
    yarnReceivedGrams = 0,
    yarnDeficitGrams = 0;
  const yarnRows: ReportRow[] = [];
  const yarnSources: ReportSource[] = [];
  const materialTotals: Record<string, number> = {};
  const materialAdd = (left: number, right: number) =>
    Number((left + right).toFixed(12));
  const latestDeficits = new Map<
    string,
    { grams: number; materials: Map<string, number> }
  >();
  const history = buildMaterialsRequestHistory({
    ...state,
    serverTime: (snapshot as OpState & { serverTime?: string }).serverTime,
  });
  const custodyBefore = new Map<
    string,
    {
      received: number | null;
      consumed: number | null;
      remaining: number | null;
    }
  >();
  const custodyAtEnd = new Map<
    string,
    {
      received: number | null;
      consumed: number | null;
      remaining: number | null;
    }
  >();
  const optionalNumber = (value: unknown) =>
    value != null && value !== "" && Number.isFinite(Number(value))
      ? Number(value)
      : null;
  for (const entry of history) {
    const day = operationsBusinessDate(entry.at);
    if (
      !day ||
      day > to ||
      entry.recordKind !== "yarn_request" ||
      !matchesRecord(byId.get(entry.recordId))
    )
      continue;
    const previous = custodyAtEnd.get(entry.recordId) ?? {
      received: null,
      consumed: null,
      remaining: null,
    };
    let balance = previous;
    if (entry.action === "yarn.consume") {
      balance = {
        received: optionalNumber(
          entry.values["المستلم التراكمي من العهدة (جم)"],
        ),
        consumed: optionalNumber(
          entry.values["المستهلك التراكمي من العهدة (جم)"],
        ),
        remaining: optionalNumber(entry.values["المتبقي من العهدة (جم)"]),
      };
    } else if (entry.action === "yarn.receive") {
      const threads = entry.lines.filter((line) => line.section === "threads");
      if (!threads.length) continue;
      const received =
        threads.length && threads.every((line) => line.received !== null)
          ? sum(threads, (line) => line.received!)
          : null;
      balance = {
        received,
        consumed: previous.consumed,
        remaining:
          received !== null && previous.consumed !== null
            ? materialAdd(received, -previous.consumed)
            : null,
      };
    } else continue;
    custodyAtEnd.set(entry.recordId, balance);
    if (day < from) custodyBefore.set(entry.recordId, balance);
  }
  let custodyDelta = 0;
  let custodyDeltaKnown = true;
  const materialHistoryRows = (entry: MaterialsRequestHistoryEntry) => {
    const r = byId.get(entry.recordId)!;
    if (
      !matchesRecord(r) ||
      (entry.action === "yarn.consume" &&
        filtered &&
        !matchesRecord(
          byId.get(String(entry.values["معرّف دفعة الخصم"] ?? "")),
        )) ||
      !inPeriod(operationsBusinessDate(entry.at), from, to)
    )
      return;
    const date = operationsBusinessDate(entry.at)!;
    const purchase = entry.recordKind === "purchase_request";
    const administrative = !!ADMIN_LIFECYCLE_ACTION_NAMES[entry.action];
    const s: ReportSource = {
      ...source(
        r,
        date,
        state.events.find((event) => event.id === entry.eventId),
      ),
      ...(entry.order ?? {}),
      at: entry.at,
      actorName: entry.actorName,
      actorId: entry.actorId,
      signature: entry.signature,
    };
    if (entry.action === "yarn.consume") {
      const delta = optionalNumber(entry.values["دلتا خصم العهدة (جم)"]);
      if (delta !== null) custodyDelta = materialAdd(custodyDelta, delta);
      else custodyDeltaKnown = false;
      const opening = custodyBefore.get(r.id);
      yarnRows.push(
        row(
          entry.id,
          {
            المرجع: r.reference,
            التاريخ: date,
            "وقت الإجراء الفعلي": entry.at,
            ...identityValues(entry.order),
            ...entry.productValues,
            ...entry.values,
            "رصيد العهدة قبل الفترة (جم)": opening?.remaining ?? null,
            "المستهلك قبل الفترة (جم)": opening?.consumed ?? null,
            القسم: "استهلاك عهدة خيوط الإنتاج",
            الوحدة: "جم",
            الإجراء: entry.actionLabel,
            "رمز الإجراء": entry.action,
            المسؤول: entry.actorName,
            الإصدار: entry.version,
            التوقيع: entry.signature ? "موثق" : "غير مسجل",
          },
          [s],
        ),
      );
      return;
    }
    if (!administrative && !purchase) {
      const deficits = { grams: 0, materials: new Map<string, number>() };
      for (const line of entry.lines) {
        if (line.section === "threads")
          deficits.grams = materialAdd(deficits.grams, line.missing ?? 0);
        else
          deficits.materials.set(
            line.unit,
            materialAdd(
              deficits.materials.get(line.unit) ?? 0,
              line.missing ?? 0,
            ),
          );
      }
      latestDeficits.set(r.id, deficits);
    }
    // Even a malformed/legacy no-line event remains auditable without fabricated quantities.
    for (const line of entry.lines.length ? entry.lines : [null]) {
      const thread = line?.section === "threads";
      if (!purchase && !administrative && line) {
        if (thread) {
          yarnIssuedGrams = materialAdd(yarnIssuedGrams, line.issueDelta);
          yarnReceivedGrams = materialAdd(yarnReceivedGrams, line.receiveDelta);
          if (["yarn.issue", "yarn.receive"].includes(entry.action))
            yarnSources.push(s);
        } else {
          const issueKey = `المواد الخام المصروفة (${line.unit})`,
            receiveKey = `المواد الخام المستلمة (${line.unit})`;
          materialTotals[issueKey] = materialAdd(
            materialTotals[issueKey] ?? 0,
            line.issueDelta,
          );
          materialTotals[receiveKey] = materialAdd(
            materialTotals[receiveKey] ?? 0,
            line.receiveDelta,
          );
        }
      }
      yarnRows.push(
        row(
          `${entry.id}:${line?.section ?? "event"}:${line?.index ?? 0}`,
          {
            المرجع: r.reference,
            التاريخ: date,
            "وقت الإجراء الفعلي": entry.at,
            ...identityValues(entry.order),
            "معرّف الطلب": entry.order?.orderId ?? null,
            ...entry.productValues,
            "كمية منتج الأمر (زوج)": entry.requestedPairs,
            "كمية منتج الأمر (درزن)":
              entry.requestedPairs === null
                ? null
                : Math.floor(entry.requestedPairs / 12),
            "باقي منتج الأمر (زوج)":
              entry.requestedPairs === null ? null : entry.requestedPairs % 12,
            القسم: line ? (thread ? "خيوط الإنتاج" : "مواد خام") : null,
            الصنف: line?.name ?? null,
            الرقم: line?.number ?? null,
            اللون: line?.color ?? null,
            "رقم لون الصنف": line?.colorNumber ?? null,
            الوحدة: line?.unit ?? null,
            "المطلوب بوحدة البند": line?.requested ?? null,
            "المصروف التراكمي بوحدة البند": line?.issued ?? null,
            "المستلم التراكمي بوحدة البند": line?.received ?? null,
            "الصرف الفعلي بوحدة البند": line ? line.issueDelta : null,
            "الاستلام الفعلي بوحدة البند": line ? line.receiveDelta : null,
            "الناقص عند الحدث بوحدة البند": line?.missing ?? null,
            "المتبقي للاستلام بوحدة البند": line?.awaitingReceipt ?? null,
            // Existing gram-only columns retain their contract, never include raw-material units.
            "المطلوب (جم)": thread ? (line?.requested ?? null) : null,
            "الصرف الفعلي (جم)": thread ? (line?.issueDelta ?? null) : null,
            "الاستلام (جم)": thread ? (line?.receiveDelta ?? null) : null,
            "الناقص عند الحدث (جم)": thread ? (line?.missing ?? null) : null,
            ...entry.values,
            الإجراء: entry.actionLabel,
            "رمز الإجراء": entry.action,
            المسؤول: entry.actorName,
            الإصدار: entry.version,
            "مرجع طلب المواد": purchase
              ? text(
                  state.events.find((event) => event.id === entry.eventId)
                    ?.snapshot.yarnRequestId,
                ) || null
              : r.reference,
            التوقيع: entry.signature ? "موثق" : "غير مسجل",
          },
          [s],
        ),
      );
    }
  };
  for (const entry of history) materialHistoryRows(entry);
  // Old purchases have no immutable event. Use actual creation/preparation only, never updatedAt.
  for (const r of state.records.filter(
    (r) => r.kind === "purchase_request" && matchesRecord(r),
  )) {
    if (history.some((entry) => entry.recordId === r.id)) continue;
    const at = text(r.data.preparedAt) || r.createdAt;
    if (!inPeriod(operationsBusinessDate(at), from, to)) continue;
    const d = r.data;
    const lines = [
      ...(Array.isArray(d.lines) ? d.lines : d.name ? [d] : []).map(
        (line: OpData, index: number) => ({
          section: "threads" as const,
          index,
          name: text(line.name) || null,
          number: text(line.number) || null,
          color: text(line.color) || null,
          colorNumber: text(line.colorNumber) || null,
          unit: "جم",
          requested: nonnegative(
            line.missingGrams ??
              nonnegative(line.grams) - nonnegative(line.issuedGrams),
          ),
          issued: null,
          received: null,
          issueDelta: 0,
          receiveDelta: 0,
          missing: nonnegative(
            line.missingGrams ??
              nonnegative(line.grams) - nonnegative(line.issuedGrams),
          ),
          awaitingReceipt: null,
        }),
      ),
      ...(Array.isArray(d.materials) ? d.materials : []).map(
        (line: OpData, index: number) => ({
          section: "materials" as const,
          index,
          name: text(line.name) || null,
          number: text(line.number) || null,
          color: null,
          colorNumber: null,
          unit: materialsUnitLabel(line),
          requested: nonnegative(line.missingQuantity ?? line.quantity),
          issued: null,
          received: null,
          issueDelta: 0,
          receiveDelta: 0,
          missing: nonnegative(line.missingQuantity ?? line.quantity),
          awaitingReceipt: null,
        }),
      ),
    ];
    materialHistoryRows({
      id: r.id,
      eventId: "",
      recordId: r.id,
      recordKind: "purchase_request",
      reference: r.reference,
      action: "purchase.prepare",
      actionLabel: "طلب شراء للنواقص — لا حدث إعداد متاح",
      at,
      actorId: number(d.preparedBy),
      actorName: text(d.preparedByName) || "المُعد غير مسجل",
      version: r.version,
      signature: d.signature,
      order: productionOrderIdentity(state.records, r),
      productValues: orderTimelineProductValues(d),
      requestedPairs: d.pairs == null ? null : nonnegative(d.pairs),
      values: materialsWorkflowValues(
        d,
        "purchase.prepare",
        (snapshot as OpState & { serverTime?: string }).serverTime,
      ),
      lines,
    });
  }
  for (const deficit of latestDeficits.values()) {
    yarnDeficitGrams = materialAdd(yarnDeficitGrams, deficit.grams);
    for (const [unit, quantity] of deficit.materials)
      materialTotals[`آخر نقص مواد خام (${unit})`] = materialAdd(
        materialTotals[`آخر نقص مواد خام (${unit})`] ?? 0,
        quantity,
      );
  }
  section(
    "yarn",
    "خيوط الإنتاج والمواد الخام والصرف والاستلام ونماذج النواقص",
    [
      "المرجع",
      "التاريخ",
      "وقت الإجراء الفعلي",
      ...orderColumns,
      "معرّف الطلب",
      "المنتج",
      "المقاس",
      "اسم اللون",
      "رقم اللون",
      "كمية منتج الأمر (زوج)",
      "كمية منتج الأمر (درزن)",
      "باقي منتج الأمر (زوج)",
      "القسم",
      "الصنف",
      "الرقم",
      "اللون",
      "رقم لون الصنف",
      "الوحدة",
      "المطلوب بوحدة البند",
      "المصروف التراكمي بوحدة البند",
      "المستلم التراكمي بوحدة البند",
      "الصرف الفعلي بوحدة البند",
      "الاستلام الفعلي بوحدة البند",
      "الناقص عند الحدث بوحدة البند",
      "المتبقي للاستلام بوحدة البند",
      "المطلوب (جم)",
      "الصرف الفعلي (جم)",
      "الاستلام (جم)",
      "الناقص عند الحدث (جم)",
      "رصيد العهدة قبل الفترة (جم)",
      "المستهلك قبل الفترة (جم)",
      ...Object.keys(materialsWorkflowValues({})),
      ...Object.keys(
        adminLifecycleEventValues({ action: "", snapshot: {} } as OpEvent),
      ),
      "مرجع طلب المواد",
      "الإجراء",
      "رمز الإجراء",
      "المسؤول",
      "الإصدار",
      "التوقيع",
    ],
    yarnRows,
    {
      "المصروف (جم)": yarnIssuedGrams,
      "المستلم (جم)": yarnReceivedGrams,
      "آخر نقص للعهد النشطة بالفترة (جم)": yarnDeficitGrams,
      "دلتا خصم العهدة خلال الفترة (جم)": custodyDeltaKnown
        ? custodyDelta
        : null,
      "رصيد العهد قبل الفترة (جم)":
        custodyBefore.size &&
        [...custodyBefore.values()].every((value) => value.remaining !== null)
          ? sum([...custodyBefore.values()], (value) => value.remaining!)
          : null,
      "رصيد العهد حتى نهاية الفترة (جم)":
        custodyAtEnd.size &&
        [...custodyAtEnd.values()].every((value) => value.remaining !== null)
          ? sum([...custodyAtEnd.values()], (value) => value.remaining!)
          : null,
      ...materialTotals,
    },
  );
  let firstPairs = 0,
    secondPairs = 0,
    wasteGrams = 0,
    yarnUsedGrams = 0;
  const productionSources: ReportSource[] = [];
  const productionRows: ReportRow[] = [];
  for (const f of facts) {
    const s = source(f.record, f.date!, f.event);
    productionSources.push(s);
    wasteGrams += nonnegative(f.data.wasteGrams);
    yarnUsedGrams += nonnegative(f.data.yarnUsedGrams);
    batchProducts(f.data).forEach((p, index) => {
      const first = nonnegative(p.firstPairs),
        second = nonnegative(p.secondPairs);
      firstPairs += first;
      secondPairs += second;
      productionRows.push(
        row(
          `${f.record.id}:${index}`,
          {
            المرجع: f.record.reference,
            "تاريخ الإنهاء": f.date!,
            ...orderValues(f.record, f.data),
            الماكينة: text(
              byId.get(f.data.machineId)?.data.name || f.data.machineId,
            ),
            الوردية: text(
              byId.get(f.data.shiftId)?.data.name || f.data.shiftId,
            ),
            المنتج: text(p.name),
            المقاس: text(p.size),
            اللون: text(p.color),
            ...orderTimelineProductValues({ ...f.data, ...p }),
            "أول (زوج)": first,
            "ثانٍ (زوج)": second,
            "المجموع (زوج)": first + second,
            ...productionExecutionValues(f.data),
            الباركود: text(p.barcode ?? f.data.barcode),
            "أمر الإنتاج": orderValues(f.record, f.data)["رقم الطلب"],
            التوقيع: s.signature ? "موثق" : "غير مسجل",
          },
          [s],
        ),
      );
      // The execution photo is not the older catalogue/order photo.
      productionRows[productionRows.length - 1].image =
        typeof f.data.image === "string" &&
        (/^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp)$/i.test(
          f.data.image,
        ) ||
          /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
            f.data.image,
          ))
          ? f.data.image
          : undefined;
    });
  }
  const productionPairs = firstPairs + secondPairs;
  const wastePercent =
    yarnUsedGrams > 0 ? (wasteGrams / yarnUsedGrams) * 100 : null;
  section(
    "production",
    "الإنتاج الفعلي",
    [
      "المرجع",
      "تاريخ الإنهاء",
      ...orderColumns,
      "الماكينة",
      "الوردية",
      "المنتج",
      "المقاس",
      "اللون",
      "معرّف المنتج",
      "إصدار المنتج",
      "المواصفات الفنية",
      "مكونات الزوج المحفوظة",
      "وزن الزوج (جم)",
      "تكلفة التصنيع للزوج (ر.س)",
      "تكلفة الخيوط للزوج (ر.س)",
      "التكلفة الإجمالية للزوج (ر.س)",
      "العملة",
      "أول (زوج)",
      "ثانٍ (زوج)",
      "المجموع (زوج)",
      "إبر تالفة أثناء الإنتاج",
      "عدد الإبر المستخدمة في الإنتاج",
      "صورة المنتج الفعلية",
      "الباركود",
      "أمر الإنتاج",
      "التوقيع",
    ],
    productionRows,
    {
      "أول (زوج)": firstPairs,
      "ثانٍ (زوج)": secondPairs,
      "المجموع (زوج)": productionPairs,
    },
  );
  let stageReceivedPairs = 0,
    stageDeliveredPairs = 0,
    damagedPairs = 0,
    convertedPairs = 0;
  const stageRows: ReportRow[] = [];
  const stageSources: ReportSource[] = [];
  for (const r of state.records.filter(
    (r) => r.kind === "stage" && matchesRecord(r),
  )) {
    const previous: Record<string, number> = {};
    let received = false;
    for (const e of recordEvents(state, r.id)) {
      if (!["stage.receive", "stage.deliver"].includes(e.action)) continue;
      const d = e.snapshot;
      const date = operationsBusinessDate(
        e.action === "stage.receive"
          ? (d.receivedAt ?? e.at)
          : (d.deliveredAt ?? e.at),
      );
      const delta = (key: string) => {
        const value = nonnegative(d[key]);
        const result = Math.max(0, value - (previous[key] ?? 0));
        previous[key] = value;
        return result;
      };
      const incoming =
        e.action === "stage.receive" && !received
          ? nonnegative(d.firstPairs) + nonnegative(d.secondPairs)
          : 0;
      if (e.action === "stage.receive") received = true;
      const delivered =
        e.action === "stage.deliver"
          ? delta("deliveredFirstPairs") + delta("deliveredSecondPairs")
          : 0;
      const damaged =
        e.action === "stage.deliver"
          ? d.damagedPairs != null
            ? delta("damagedPairs")
            : delta("damagedFirstPairs") + delta("damagedSecondPairs")
          : 0;
      const converted =
        e.action === "stage.deliver" ? delta("convertedPairs") : 0;
      if (!inPeriod(date, from, to)) continue;
      stageReceivedPairs += incoming;
      stageDeliveredPairs += delivered;
      damagedPairs += damaged;
      convertedPairs += converted;
      const s = source(r, date!, e);
      stageSources.push(s);
      stageRows.push(
        row(
          e.id,
          {
            المرجع: r.reference,
            "التاريخ الفعلي": date!,
            ...orderValues(r, d),
            المرحلة:
              STAGE_NAMES[text(d.stage ?? r.data.stage)] ??
              text(d.stage ?? r.data.stage),
            المنتج: text(d.name ?? r.data.name),
            الباركود: text(d.barcode ?? r.data.barcode),
            الإجراء: e.action === "stage.receive" ? "استلام" : "تسليم",
            "المستلم (زوج)": incoming,
            "المسلم (زوج)": delivered,
            "التالف (زوج)": damaged,
            "المحول لثانٍ (زوج)": converted,
            "المتبقي عند الحدث (زوج)":
              nonnegative(d.remainingFirstPairs) +
              nonnegative(d.remainingSecondPairs),
            المسؤول: e.actorName,
            التوقيع: e.signature ? "موثق" : "غير مسجل",
          },
          [s],
        ),
      );
    }
  }
  // Storage and label actions are trace rows, not additional manufacturing receipts/deliveries.
  for (const r of state.records.filter(
    (r) =>
      ((r.kind === "stage" && r.data.stage === "storage") ||
        r.kind === "label") &&
      matchesRecord(r),
  )) {
    const actions = recordEvents(state, r.id).filter((e) =>
      r.kind === "label"
        ? ["label.create", "label.print", "stock.transfer"].includes(e.action)
        : e.action === "stock.transfer",
    );
    for (const e of actions) {
      const date = operationsBusinessDate(e.at);
      if (!inPeriod(date, from, to)) continue;
      const d = { ...r.data, ...e.snapshot };
      const stored =
        r.kind === "stage"
          ? sum(
              state.movements.filter(
                (m) =>
                  m.type === "in" &&
                  movementCreatingEvent(snapshot, m)?.id === e.id,
              ),
              (m) => nonnegative(m.pairs),
            )
          : 0;
      stageRows.push(
        row(
          e.id,
          {
            المرجع: r.reference,
            "التاريخ الفعلي": date!,
            ...orderValues(r, d),
            المرحلة: STAGE_NAMES.storage,
            المنتج: text(d.name),
            الباركود: text(d.barcode),
            الإجراء:
              e.action === "label.create"
                ? "إنشاء ملصق"
                : e.action === "label.print"
                  ? "طباعة ملصق"
                  : r.kind === "label"
                    ? "تركيب ملصق ودخول المستودع"
                    : "دخول المستودع",
            "المخزن (زوج)": stored,
            "رقم الملصق":
              r.kind === "label"
                ? text(d.labelBarcode ?? d.labelId ?? r.reference)
                : null,
            "حجم العبوة (زوج)":
              r.kind === "label" ? nonnegative(d.packPairs) : null,
            "السعر شامل الضريبة": r.kind === "label" ? number(d.price) : null,
            النخب:
              r.kind === "label"
                ? d.grade === "second"
                  ? "ثانٍ"
                  : "أول"
                : null,
            "المتبقي عند الحدث (زوج)":
              r.kind === "stage"
                ? nonnegative(d.remainingFirstPairs) +
                  nonnegative(d.remainingSecondPairs)
                : null,
            المسؤول: e.actorName,
            التوقيع: e.signature ? "موثق" : "غير مسجل",
          },
          [source(r, date!, e)],
        ),
      );
    }
  }
  section(
    "stages",
    "مراحل التصنيع والاستلام والتسليم والتخزين والملصقات",
    [
      "المرجع",
      "التاريخ الفعلي",
      ...orderColumns,
      "المرحلة",
      "المنتج",
      "الباركود",
      "الإجراء",
      "المستلم (زوج)",
      "المسلم (زوج)",
      "التالف (زوج)",
      "المحول لثانٍ (زوج)",
      "المتبقي عند الحدث (زوج)",
      "المخزن (زوج)",
      "رقم الملصق",
      "حجم العبوة (زوج)",
      "السعر شامل الضريبة",
      "النخب",
      "المسؤول",
      "التوقيع",
    ],
    stageRows,
    {
      "المستلم (زوج)": stageReceivedPairs,
      "المسلم (زوج)": stageDeliveredPairs,
      "التالف (زوج)": damagedPairs,
      "المحول لثانٍ (زوج)": convertedPairs,
    },
  );
  const workedMachines = new Set(
    allMachines
      .filter((m) => m.machineStatus === "worked")
      .map((m) => m.machineId),
  ).size;
  const idleMachines = new Set(
    allMachines
      .filter((m) => m.machineStatus === "idle")
      .map((m) => m.machineId),
  ).size;
  const machineSummary = section(
    "machines",
    "جميع المكائن المسجلة",
    [
      "الماكينة",
      "الحالة",
      "المنتج",
      "المقاس",
      "اللون",
      "رقم اللون",
      "الوردية",
      "أول (زوج)",
      "ثانٍ (زوج)",
      "المجموع (زوج)",
      "درزن كامل",
      "باقي (زوج)",
    ],
    allMachines.map((m, i) =>
      row(
        `${m.machineId}:${i}`,
        {
          الماكينة: m.machineName,
          الحالة: m.status,
          المنتج: m.name,
          المقاس: m.size,
          اللون: m.color,
          "رقم اللون": m.colorNumber || null,
          الوردية: m.shiftName,
          "أول (زوج)": m.firstPairs,
          "ثانٍ (زوج)": m.secondPairs,
          "المجموع (زوج)": m.pairs,
          "درزن كامل": m.dozens,
          "باقي (زوج)": m.remainderPairs,
        },
        m.sources,
      ),
    ),
    {
      "المجموع (زوج)": sum(allMachines, (m) => m.pairs),
      عملت: workedMachines,
      "لم تعمل": idleMachines,
    },
  );
  type MachineRun = {
    record: OpRecord;
    event?: OpEvent;
    data: OpData;
    date: string;
    completed: boolean;
  };
  const machineRuns: MachineRun[] = facts.map((f) => ({
    ...f,
    date: f.date!,
    completed: true,
  }));
  // Starts are separate activity, never zero-output finishes. A later completion
  // must not backfill quantities, weights or end time into a historical period.
  for (const record of state.records.filter((r) => r.kind === "batch")) {
    if (machineRuns.some((run) => run.record.id === record.id)) continue;
    const finished = batchFact(state, record, to);
    if (finished.date && finished.date <= to) continue;
    const starts = recordEvents(state, record.id, "batch.start");
    const event = starts
      .filter((entry) => inPeriod(operationsBusinessDate(entry.at), from, to))
      .at(-1);
    if (starts.length && !event) continue;
    const date = event
      ? operationsBusinessDate(event.at)
      : operationsBusinessDate(record.data.startedAt);
    if (!inPeriod(date, from, to)) continue;
    const d = event?.snapshot ?? record.data;
    if (
      !allowedIds.has(text(d.machineId)) ||
      (filters.shiftId && d.shiftId !== filters.shiftId)
    )
      continue;
    // Whitelist identity only for event-less legacy starts; mutable finish data
    // is deliberately not used as evidence of production or material usage.
    const data = event
      ? d
      : Object.fromEntries(
          [
            "machineId",
            "shiftId",
            "orderId",
            "orderNumber",
            "orderDate",
            "orderKind",
            "name",
            "size",
            "color",
            "colorNumber",
            "barcode",
            "startedAt",
          ].map((key) => [key, d[key]]),
        );
    machineRuns.push({ record, event, data, date: date!, completed: false });
  }
  const quantityText = (pairs: number | null) =>
    pairs === null ? null : `${Math.floor(pairs / 12)} درزن و${pairs % 12} زوج`;
  const runSource = (run: MachineRun) =>
    source(run.record, run.date, run.event);
  const runValues = (run: MachineRun): ReportRow["values"] => {
    const d = run.data,
      interval = run.completed ? savedInterval(d) : null;
    const used = run.completed ? savedAmount(d.yarnUsedGrams) : null,
      waste = run.completed ? savedAmount(d.wasteGrams) : null;
    const execution = productionExecutionValues(d);
    const ratio =
      used !== null && used > 0 && waste !== null ? (waste / used) * 100 : null;
    return {
      الدفعة: run.record.reference,
      "تاريخ الحدث الفعلي": run.date,
      "وقت الحدث الفعلي": riyadhTime(
        run.event?.at ??
          (run.completed ? (d.endedAt ?? d.finishedAt) : d.startedAt),
      ),
      ...identityValues(
        productionOrderIdentity(state.records, { ...run.record, data: d }),
      ),
      الماكينة: text(byId.get(d.machineId)?.data.name || d.machineId) || null,
      الوردية: text(byId.get(d.shiftId)?.data.name || d.shiftId) || null,
      المسؤول: run.event?.actorName || run.event?.actorId || null,
      الحالة: run.completed
        ? "إنهاء مسجل"
        : "بدء مسجل — لا إنهاء مسجل حتى نهاية الفترة",
      "بدء التشغيل": riyadhTime(d.startedAt),
      "إنهاء التشغيل": run.completed
        ? riyadhTime(d.endedAt ?? d.finishedAt)
        : null,
      "مدة الفترة المسجلة (ساعة)": interval
        ? precise((interval[1] - interval[0]) / 3_600_000)
        : null,
      "حالة الوقت": interval
        ? "بدء ونهاية مسجلان؛ لا استبعاد لاستراحات غير مسجلة"
        : "غير محسوب — وقت ناقص أو غير صالح؛ لا قياس لحظي مفترض",
      "حصة الماكينة المعتمدة (زوج)":
        execution["حصة الماكينة المعتمدة (زوج)"],
      "حصة الماكينة (درزن وباقي)": quantityText(
        execution["حصة الماكينة المعتمدة (زوج)"] as number | null,
      ),
      "فرق الإنتاج عن الحصة (زوج)": run.completed
        ? execution["فرق الإنتاج عن الحصة (زوج)"]
        : null,
      "عدد الإبر المستخدمة في الإنتاج": run.completed
        ? savedAmount(d.needlesUsed, true)
        : null,
      "إبر تالفة أثناء الإنتاج": run.completed
        ? savedAmount(d.needles, true)
        : null,
      "الخيوط المستخدمة للدفعة (جم)": used,
      "هدر الدفعة (جم)": waste,
      "نسبة هدر الدفعة %": ratio,
      "حالة الهدر":
        ratio === null
          ? "غير محسوب — الوزن أو المقام غير مسجل"
          : ratio > 5
            ? "تحذير: تجاوز 5%"
            : ratio === 5
              ? "تنبيه: يساوي 5%"
              : "ضمن الحد: أقل من 5%",
      "إسناد الهدر":
        "إجمالي الدفعة مرة واحدة؛ لا توزيع تخميني على الأنواع أو المنتجات",
      التوقيع: run.event?.signature ? "موثق" : "غير مسجل",
    };
  };
  const productDetails = (run: MachineRun): ReportDetail[] =>
    batchProducts(run.data).map((p, index, products) => {
      const d = products.length === 1 ? { ...run.data, ...p } : p;
      const identity = orderTimelineProductValues(d);
      const first = run.completed ? savedAmount(p.firstPairs, true) : null,
        second = run.completed ? savedAmount(p.secondPairs, true) : null,
        pairs = savedSum([first, second]);
      const components = savedComponents(d);
      const snapshot = d.productSnapshot?.data ?? d.productSnapshot ?? {};
      const composition: OpData[] = Array.isArray(snapshot.yarnComposition)
        ? snapshot.yarnComposition
        : Array.isArray(d.yarnComposition)
          ? d.yarnComposition
          : [];
      const allRequiredWeighted = composition.every((c) =>
        components.some(
          (component) =>
            component.name === c.name && savedAmount(component.grams) !== null,
        ),
      );
      const pairWeight = allRequiredWeighted
        ? savedSum(components.map((c) => savedAmount(c.grams)))
        : null;
      const productWeight =
        pairs !== null && pairWeight !== null
          ? precise(pairs * pairWeight)
          : null;
      const matched = new Set<string>();
      const componentDetails: ReportDetail[] = components.map(
        (c, componentIndex) => {
          const name = text(c.name),
            grams = savedAmount(c.grams);
          matched.add(name);
          const required = composition.find((line) => line.name === name);
          return {
            id: `${run.record.id}:${index}:component:${componentIndex}`,
            title: `خيط ${componentIndex + 1} — ${name || "نوع غير مسجل"}`,
            sources: [runSource(run)],
            values: {
              "نوع الخيط": name || null,
              "النسبة المطلوبة في التركيبة %": savedAmount(
                required?.percentage,
              ),
              "وزن المكون لكل زوج (جم)": grams,
              "نسبة الوزن الفعلية %":
                grams !== null && pairWeight !== null && pairWeight > 0
                  ? precise((grams / pairWeight) * 100)
                  : null,
              "استهلاك المكون في المنتج دون الهدر (جم)":
                pairs !== null && grams !== null
                  ? precise(pairs * grams)
                  : null,
              "هدر هذا النوع (جم)": null,
              "إسناد الاستهلاك":
                "أزواج النخبين × وزن المكون المحفوظ؛ لا يشمل توزيع الهدر",
            },
          };
        },
      );
      for (const [index, c] of composition.entries())
        if (!matched.has(text(c.name)))
          componentDetails.push({
            id: `${run.record.id}:${index}:composition:${text(c.name)}`,
            title: `خيط مطلوب — ${text(c.name) || "غير مسجل"}`,
            sources: [runSource(run)],
            values: {
              "نوع الخيط": text(c.name) || null,
              "النسبة المطلوبة في التركيبة %": savedAmount(c.percentage),
              "وزن المكون لكل زوج (جم)": null,
              "استهلاك المكون في المنتج دون الهدر (جم)": null,
              "حالة الوزن": "نوع مسجل في التركيبة دون وزن مكون مسجل",
            },
          });
      return {
        id: `${run.record.id}:product:${index}`,
        title: `المنتج ${index + 1} — ${identity["المنتج"] || text(p.name) || "غير مسجل"}`,
        sources: [runSource(run)],
        values: {
          المنتج: identity["المنتج"],
          المقاس: identity["المقاس"],
          "اسم اللون": identity["اسم اللون"],
          "رقم اللون": identity["رقم اللون"],
          "معرّف المنتج": identity["معرّف المنتج"],
          "إصدار المنتج": identity["إصدار المنتج"],
          الباركود: text(p.barcode ?? run.data.barcode) || null,
          "المواصفات الفنية": identity["المواصفات الفنية"],
          "أول (زوج)": first,
          "أول (درزن وباقي)": quantityText(first),
          "ثانٍ (زوج)": second,
          "ثانٍ (درزن وباقي)": quantityText(second),
          "المجموع (زوج)": pairs,
          "المجموع (درزن وباقي)": quantityText(pairs),
          "وزن الزوج من المكونات (جم)": pairWeight,
          "وزن المنتج دون الهدر (جم)": productWeight,
          "حالة المكونات": components.length
            ? "أوزان محفوظة في صورة التشغيل؛ ليست ملف الكتالوج الحالي"
            : "أوزان المكونات غير مسجلة",
        },
        children: componentDetails,
      };
    });
  machineSummary.details = allowedMachines.map((machine) => {
    const runs = machineRuns.filter((run) => run.data.machineId === machine.id),
      completed = runs.filter((run) => run.completed);
    const intervals = completed
      .map((run) => savedInterval(run.data))
      .filter((value): value is [number, number] => value !== null);
    const total = (key: string, integer = false) =>
      completed.length
        ? savedSum(completed.map((run) => savedAmount(run.data[key], integer)))
        : null;
    const qty = (key: string) =>
      completed.length
        ? savedSum(
            completed.flatMap((run) =>
              batchProducts(run.data).map((p) => savedAmount(p[key], true)),
            ),
          )
        : runs.length
          ? null
          : 0;
    const first = qty("firstPairs"),
      second = qty("secondPairs"),
      pairs = savedSum([first, second]),
      used = total("yarnUsedGrams"),
      waste = total("wasteGrams");
    return {
      id: `machine-summary:${machine.id}`,
      title: text(machine.data.name || machine.reference),
      sources: sourcesUnique(runs.map(runSource)),
      values: {
        الماكينة: text(machine.data.name || machine.reference),
        الحالة: machineWorked(machine.id)
          ? "عملت — إنتاج فعلي مسجل"
          : runs.length
            ? "لا إنتاج موجب مسجل؛ توجد تفاصيل تشغيل"
            : "لا نشاط تشغيل مسجل في الفترة",
        "تشغيلات بإنهاء مسجل": completed.length,
        "بدايات دون إنهاء مسجل في الفترة": runs.length - completed.length,
        "أول (زوج)": first,
        "أول (درزن وباقي)": quantityText(first),
        "ثانٍ (زوج)": second,
        "ثانٍ (درزن وباقي)": quantityText(second),
        "المجموع (زوج)": pairs,
        "المجموع (درزن وباقي)": quantityText(pairs),
        "اتحاد المدة المسجلة داخل الفترة (ساعة)": intervalUnionHours(
          intervals,
          from,
          to,
        ),
        "حالة تغطية الوقت": `${intervals.length} من ${runs.length} تشغيل بوقت مكتمل؛ الفترات المتداخلة لا تجمع مرتين؛ لا استبعاد لاستراحات غير مسجلة`,
        "عدد الإبر المستخدمة في الإنتاج": total("needlesUsed", true),
        "إبر تالفة أثناء الإنتاج": total("needles", true),
        "الخيوط المستخدمة (جم)": used,
        "الهدر (جم)": waste,
        "نسبة الهدر %":
          used !== null && used > 0 && waste !== null
            ? (waste / used) * 100
            : null,
        "نطاق الإجماليات":
          "للإنهاءات المسجلة فقط؛ البدء غير المنتهي ليس إنتاجًا صفريًا ولا استهلاكًا مفترضًا",
      },
      children: runs.map((run) => ({
        id: `machine-run:${run.record.id}`,
        title: `تشغيل — ${run.record.reference}`,
        values: runValues(run),
        sources: [runSource(run)],
        children: productDetails(run),
      })),
    };
  });
  for (const summary of machineSummary.details) {
    if (summary.values["المجموع (زوج)"] !== null) continue;
    const machineId = summary.id.slice("machine-summary:".length);
    for (const entry of machineSummary.rows.filter((entry) =>
      entry.sources.some(
        (s) => s.kind === "machine" && s.recordId === machineId,
      ),
    )) {
      entry.values["الحالة"] = "بدء مسجل — الإنتاج غير مسجل حتى نهاية الفترة";
      for (const key of [
        "أول (زوج)",
        "ثانٍ (زوج)",
        "المجموع (زوج)",
        "درزن كامل",
        "باقي (زوج)",
      ])
        entry.values[key] = null;
      entry.sources = summary.sources;
    }
  }
  const stockGroups = new Map<
    string,
    {
      name: string;
      size: string;
      color: string;
      grade: string;
      barcode: string;
      opening: number;
      incoming: number;
      sales: number;
      returns: number;
      correctionIn: number;
      correctionOut: number;
      closing: number;
      sources: ReportSource[];
      orders: Map<string, ProductionOrderIdentity>;
    }
  >();
  let openingStockPairs = 0,
    closingStockPairs = 0,
    stockInPairs = 0,
    soldPairs = 0,
    returnedPairs = 0,
    stockCorrectionInPairs = 0,
    stockCorrectionOutPairs = 0;
  for (const m of state.movements) {
    const date = operationsBusinessDate(m.at);
    if (!date || date > to) continue;
    if (
      filtered &&
      !matchesRecord(byId.get(m.batchId ?? "") ?? byId.get(m.recordId))
    )
      continue;
    const quantity = nonnegative(m.pairs);
    const signed =
      m.type === "sale" || m.type === "correction_out" ? -quantity : quantity;
    const key = JSON.stringify([m.barcode, m.name, m.size, m.color, m.grade]);
    const g = stockGroups.get(key) ?? {
      name: m.name,
      size: m.size,
      color: m.color,
      grade: m.grade === "first" ? "أول" : "ثانٍ",
      barcode: m.barcode,
      opening: 0,
      incoming: 0,
      sales: 0,
      returns: 0,
      correctionIn: 0,
      correctionOut: 0,
      closing: 0,
      sources: [],
      orders: new Map<string, ProductionOrderIdentity>(),
    };
    g.closing += signed;
    closingStockPairs += signed;
    if (date < from) {
      g.opening += signed;
      openingStockPairs += signed;
    } else if (m.type === "sale") {
      g.sales += quantity;
      soldPairs += quantity;
    } else if (m.type === "return") {
      g.returns += quantity;
      returnedPairs += quantity;
    } else if (m.type === "correction_in") {
      g.correctionIn += quantity;
      stockCorrectionInPairs += quantity;
    } else if (m.type === "correction_out") {
      g.correctionOut += quantity;
      stockCorrectionOutPairs += quantity;
    } else if (m.type === "in") {
      g.incoming += quantity;
      stockInPairs += quantity;
    }
    const r = byId.get(m.recordId);
    const batch = byId.get(m.batchId ?? "");
    const identity =
      (r ? productionOrderIdentity(state.records, r) : null) ??
      (batch ? productionOrderIdentity(state.records, batch) : null) ??
      (m.orderId &&
      typeof m.orderNumber === "string" &&
      typeof m.orderDate === "string"
        ? {
            orderId: m.orderId,
            orderNumber: m.orderNumber,
            orderDate: m.orderDate,
            orderKind: m.orderKind ?? "product",
          }
        : null);
    if (identity) g.orders.set(identity.orderId, identity);
    const movementSource: ReportSource = r
      ? source(r, date, movementCreatingEvent(snapshot, m), m)
      : {
          recordId: m.recordId,
          reference: m.recordId,
          kind: "movement",
          date,
          movementId: m.id,
          actorId: m.actorId,
        };
    g.sources.push({ ...movementSource, ...identity });
    stockGroups.set(key, g);
  }
  const stockRows = [...stockGroups].map(([id, g]) =>
    row(
      id,
      {
        "رقم الطلب":
          [...g.orders.values()].map((o) => o.orderNumber).join("، ") || null,
        "تاريخ الطلب":
          [...g.orders.values()]
            .map((o) => operationsBusinessDate(o.orderDate) ?? "غير مسجل")
            .join("، ") || null,
        "نوع الطلب":
          [...g.orders.values()]
            .map((o) => (o.orderKind === "sample" ? "عينة" : "منتج"))
            .join("، ") || null,
        المنتج: g.name,
        المقاس: g.size,
        اللون: g.color,
        النخب: g.grade,
        الباركود: g.barcode,
        "افتتاحي (زوج)": g.opening,
        "وارد (زوج)": g.incoming,
        "مبيعات (زوج)": g.sales,
        "مرتجع (زوج)": g.returns,
        "تصحيح وارد (زوج)": g.correctionIn,
        "تصحيح صادر (زوج)": g.correctionOut,
        "ختامي (زوج)": g.closing,
      },
      g.sources,
    ),
  );
  section(
    "stock",
    "المخزون وحركات الفترة",
    [
      ...orderColumns,
      "المنتج",
      "المقاس",
      "اللون",
      "النخب",
      "الباركود",
      "افتتاحي (زوج)",
      "وارد (زوج)",
      "مبيعات (زوج)",
      "مرتجع (زوج)",
      "تصحيح وارد (زوج)",
      "تصحيح صادر (زوج)",
      "ختامي (زوج)",
    ],
    stockRows,
    {
      "افتتاحي (زوج)": openingStockPairs,
      "ختامي (زوج)": closingStockPairs,
      "وارد (زوج)": stockInPairs,
      "مبيعات (زوج)": soldPairs,
      "مرتجع (زوج)": returnedPairs,
      "تصحيح وارد (زوج)": stockCorrectionInPairs,
      "تصحيح صادر (زوج)": stockCorrectionOutPairs,
    },
  );
  let invoiceAmount = 0,
    returnAmount = 0,
    collectionAmount = 0;
  const commercialRows: ReportRow[] = [];
  const invoiceSources: ReportSource[] = [],
    returnSources: ReportSource[] = [],
    collectionSources: ReportSource[] = [];
  for (const r of historicalFinancialRecords(state).filter(
    (r) =>
      ["invoice", "collection", "return", "sales_order"].includes(r.kind) &&
      matchesRecord(r),
  )) {
    let date: string | null;
    let event: OpEvent | undefined;
    let amount = 0;
    let kind: string;
    if (r.kind === "invoice") {
      if (!issuedInvoice(r)) continue;
      date = operationsBusinessDate(r.data.invoiceDate);
      kind = "فاتورة صادرة";
      amount = nonnegative(r.data.amount);
      event = financialEvent(state, r, "sales.deliver");
    } else if (r.kind === "return") {
      if (!receivedReturn(r, state)) continue;
      date = operationsBusinessDate(r.data.invoiceDate);
      kind = "مرتجع مستلم نهائي";
      amount = nonnegative(r.data.amount);
      event = financialEvent(state, r, "return.receive");
    } else if (r.kind === "collection") {
      if (["draft", "rejected", "cancelled"].includes(r.status)) continue;
      event = financialEvent(state, r, "collection.save");
      date = commercialReceiptDate(r, state);
      kind = "تحصيل";
      amount = nonnegative(r.data.amount);
    } else {
      date =
        recordActionDate(state, r, "sales.approve") ??
        operationsBusinessDate(r.data.approvedAt) ??
        operationsBusinessDate(r.createdAt);
      kind = "طلب عميل (لا قيمة مبيعات قبل الفوترة)";
    }
    if (!inPeriod(date, from, to)) continue;
    const s = source(r, date!, event);
    if (r.kind === "invoice") {
      invoiceAmount += amount;
      invoiceSources.push(s);
    }
    if (r.kind === "return") {
      returnAmount += amount;
      returnSources.push(s);
    }
    if (r.kind === "collection") {
      collectionAmount += amount;
      collectionSources.push(s);
    }
    commercialRows.push(
      row(
        r.id,
        {
          المرجع: r.reference,
          "تاريخ العمل": date!,
          النوع: kind,
          العميل: text(r.data.customer?.name),
          "رقم الفاتورة": text(r.data.invoiceNumber),
          "المبلغ (ريال)": r.kind === "sales_order" ? null : amount,
          الأزواج: r.kind === "return" ? nonnegative(r.data.pairs) : null,
          الحالة: r.status,
          المسؤول: r.assigneeId ?? r.ownerId,
          الأصل: text(
            r.data.originalInvoiceId ??
              r.data.invoiceId ??
              r.data.saleId ??
              r.data.salesOrderId,
          ),
          التوقيع: s.signature ? "موثق" : "غير مسجل",
        },
        [s],
      ),
    );
  }
  for (const correction of correctionFacts(state)) {
    if (
      !inPeriod(correction.date, from, to) ||
      !matchesRecord(correction.record)
    )
      continue;
    const s = source(correction.record, correction.date!, correction.event);
    correction.effects.forEach((effect, index) => {
      const amount = number(effect.amount);
      if (effect.account === "sales") {
        invoiceAmount += amount;
        invoiceSources.push(s);
      } else if (effect.account === "returns") {
        returnAmount += amount;
        returnSources.push(s);
      } else if (effect.account === "collections") {
        collectionAmount += amount;
        collectionSources.push(s);
      } else return;
      commercialRows.push(
        row(
          `${correction.record.id}:financial:${index}`,
          {
            المرجع: correction.record.reference,
            "تاريخ العمل": correction.date!,
            النوع: `تصحيح ${effect.account === "sales" ? "فاتورة" : effect.account === "returns" ? "مرتجع" : "تحصيل"} — ${correction.data.mode === "replace" ? "استبدال" : "إلغاء"}`,
            العميل: text(correction.data.originalSnapshot?.data.customer?.name),
            "رقم الفاتورة": text(
              correction.data.originalSnapshot?.data.invoiceNumber,
            ),
            "المبلغ (ريال)": amount,
            الحالة: correction.record.status,
            المسؤول:
              correction.event?.actorName ??
              correction.data.correctedBy ??
              correction.record.ownerId,
            الأصل: text(effect.originalRecordId),
            البديل: text(
              effect.replacementRecordId ?? correction.data.replacementId,
            ),
            السبب: text(correction.data.reason),
            التوقيع: s.signature ? "موثق" : "غير مسجل",
          },
          [s],
        ),
      );
    });
  }
  const netSalesAmount = invoiceAmount - returnAmount;
  section(
    "commercial",
    "الفواتير والمبيعات والتحصيل والمرتجعات",
    [
      "المرجع",
      "تاريخ العمل",
      "النوع",
      "العميل",
      "رقم الفاتورة",
      "المبلغ (ريال)",
      "الأزواج",
      "الحالة",
      "المسؤول",
      "الأصل",
      "البديل",
      "السبب",
      "التوقيع",
    ],
    commercialRows,
    {
      "المفوتر (ريال)": invoiceAmount,
      "المرتجع النهائي (ريال)": returnAmount,
      "صافي المبيعات (ريال)": netSalesAmount,
      "التحصيل (ريال)": collectionAmount,
    },
  );
  const goalRows: ReportRow[] = [];
  for (const goal of state.records.filter((r) => {
    if (r.kind !== "goal") return false;
    if (r.data.goalWorkflowVersion === 2) {
      const a = goalTimestamp(r.data.startAt), b = goalTimestamp(r.data.endAt);
      return a !== null && b !== null && a <= Date.parse(`${to}T23:59:59.999+03:00`) && b >= Date.parse(`${from}T00:00:00+03:00`);
    }
    return validDay(text(r.data.startDate)) && validDay(text(r.data.endDate)) && r.data.startDate <= to && r.data.endDate >= from;
  })) {
    if (goal.data.goalWorkflowVersion === 2) {
      const lower = Math.max(goalTimestamp(goal.data.startAt)!, Date.parse(`${from}T00:00:00+03:00`));
      const upper = Math.min(goalTimestamp(goal.data.endAt)!, Date.parse(`${to}T23:59:59.999+03:00`));
      const clipped = { ...goal, data: { ...goal.data, startAt: new Date(lower).toISOString(), endAt: new Date(upper).toISOString() } };
      const scopedState = filtered ? { ...state, records: state.records.filter(r => matchesRecord(r) || r.kind === "goal") } : state;
      const serverAt = goalTimestamp((snapshot as OpState & { serverTime?: string }).serverTime);
      const progress = calculateGoalProgress(clipped, scopedState, new Date(Math.min(upper, serverAt ?? upper)));
      if (filtered && !progress.sources.length) continue;
      const actions = recordEvents(state, goal.id).filter(e => inPeriod(operationsBusinessDate(e.at), from, to));
      const statuses: Record<string, string> = {
        pending_general_approval: "بانتظار اعتماد المدير العام", pending_executor_receipt: "بانتظار استلام مسؤول التنفيذ",
        returned_to_preparer: "معاد إلى المعدّ", pending_general_resolution: "اعتراض ينتظر حسم المدير العام", received: "مستلم للتنفيذ",
      };
      const values: ReportRow["values"] = {
        المرجع: goal.reference, النوع: ({ production: "إنتاج", custom: "تصنيع خاص", sales: "مبيعات", collection: "تحصيل" } as Record<string, string>)[goal.data.goalType],
        المسؤول: goal.data.executionName ?? goal.data.executorId ?? goal.data.assigneeId ?? goal.assigneeId,
        "بداية الهدف": riyadhTime(goal.data.startAt), "نهاية الهدف": riyadhTime(goal.data.endAt),
        "بداية الحساب": riyadhTime(progress.from), "نهاية الحساب": riyadhTime(progress.to),
        "المستهدف الأصلي": progress.target, "المتحقق بفترة التقرير": progress.achieved,
        المتبقي: progress.remaining, التجاوز: progress.excess ?? 0, "الفرق (المتحقق − المستهدف)": progress.difference ?? 0,
        "النسبة %": progress.percent, "نسبة التجاوز %": progress.excessPercent ?? null, الوحدة: progress.unit,
        الحالة: statuses[goal.status] ?? goal.status,
        "المعدّ": goal.data.preparerId ?? goal.ownerId, "المدير العام المعين": goal.data.generalManagerId ?? null,
        "إصدار محتوى الهدف": goal.data.contentVersion ?? null,
        "اعتماد المدير العام": goal.data.generalApprovedContentVersion === goal.data.contentVersion ? riyadhTime(goal.data.generalApprovedAt) : "لم يعتمد النسخة الحالية",
        "استلام مسؤول التنفيذ": goal.data.receiptContentVersion === goal.data.contentVersion ? riyadhTime(goal.data.receivedAt) : "لم يستلم النسخة الحالية",
        "نطاق الحساب": lower === goalTimestamp(goal.data.startAt) && upper === goalTimestamp(goal.data.endAt) ? "فترة الهدف كاملة" : "أحداث الفترة المختارة فقط مقابل كامل المستهدف دون توزيع نسبي",
        الملاحظات: progress.notes.join(" ؛ "),
      };
      const entries = [...(progress.metrics ?? []), ...(progress.items ?? [])];
      for (const metric of entries) {
        const label = `${metric.label}${metric.key.startsWith("line:") ? ` — بند ${metric.key.slice(5)}` : ""}`;
        for (const [suffix, value] of Object.entries({ "المستهدف": metric.target, "المتحقق": metric.achieved, "المتبقي": metric.remaining,
          "التجاوز": metric.excess, "الفرق": metric.difference, "التحقيق %": metric.percent, "التجاوز %": metric.excessPercent }))
          values[`${label} — ${suffix}${suffix.includes("%") ? "" : ` (${metric.unit})`}`] = value;
      }
      if (progress.evidenceComplete === false) {
        for (const key of Object.keys(values)) if (["المتحقق بفترة التقرير", "المتبقي", "التجاوز", "الفرق (المتحقق − المستهدف)", "النسبة %", "نسبة التجاوز %"].includes(key) ||
          (key.includes(" — ") && !key.includes("المستهدف"))) values[key] = null;
      }
      goalRows.push({ ...row(goal.id, values, [...actions.map(e => ({ ...source(goal, operationsBusinessDate(e.at)!, e), at: e.at })), ...progress.sources]),
        ...(progress.evidenceComplete === false ? {} : { goalProgress: progress }) });
      for (const item of progress.items ?? []) goalRows.push(row(`${goal.id}:line:${item.id}`, {
        المرجع: goal.reference, النوع: "بند هدف شهري", المسؤول: values["المسؤول"], الصنف: item.name,
        "نوع البند": item.kind === "custom" ? "تصنيع خاص مجمل" : "منتج محفوظ", "نوع المنتج": item.type,
        المقاس: item.size, اللون: item.color, "رقم اللون": item.colorNumber || "بدون رقم", "معرّف المنتج": item.productId ?? null,
        "المستهدف الأصلي": item.target, "المتحقق بفترة التقرير": progress.evidenceComplete === false ? null : item.achieved,
        المتبقي: progress.evidenceComplete === false ? null : item.remaining,
        التجاوز: progress.evidenceComplete === false ? null : item.excess, "الفرق (المتحقق − المستهدف)": progress.evidenceComplete === false ? null : item.difference,
        "النسبة %": progress.evidenceComplete === false ? null : item.percent, "نسبة التجاوز %": progress.evidenceComplete === false ? null : item.excessPercent,
        الوحدة: item.unit, ...(progress.evidenceComplete === false ? { الملاحظات: "أدلة الفترة الجزئية غير مكتملة ضمن صلاحية اللقطة؛ لم يفترض صفر." } : {}),
        "الكمية المستهدفة (درزن وباقي)": `${Math.floor(item.target / 12)} درزن و${item.target % 12} زوج`,
      }, item.sources));
      for (const e of actions) goalRows.push(row(`${goal.id}:event:${e.id}`, {
        المرجع: goal.reference, النوع: "إجراء هدف شهري", "تاريخ العمل": operationsBusinessDate(e.at),
        "وقت الإجراء — الرياض": riyadhTime(e.at), الإجراء: ({ "goal.save": "إعداد وإرسال للمدير العام", "goal.approve": "اعتماد المدير العام",
          "goal.receive": "استلام مسؤول التنفيذ", "goal.return": "إعادة إلى المعدّ", "goal.dispute": "اعتراض مدير التسويق والمبيعات", "goal.resolve": "حسم المدير العام" } as Record<string,string>)[e.action] ?? e.action,
        المسؤول: e.actorName || e.actorId, "إصدار الحدث": e.version,
        الملاحظات: text(e.snapshot.notes ?? (e.action === "goal.return" ? e.snapshot.returnNotes : e.action === "goal.dispute" ? e.snapshot.disputeNotes :
          e.action === "goal.resolve" ? e.snapshot.resolutionNotes : e.action === "goal.approve" ? e.snapshot.generalApprovalNotes :
          e.action === "goal.receive" ? e.snapshot.receiptNotes : e.snapshot.correctionReason) ?? e.snapshot.reason) || null,
        القرار: text(e.snapshot.decision ?? e.snapshot.resolutionDecision) || null, التوقيع: e.signature ? "موثق في الحدث" : "غير مسجل",
      }, [{ ...source(goal, operationsBusinessDate(e.at)!, e), at: e.at }]));
      continue;
    }
    const scopedGoal = {
      ...goal,
      data: {
        ...goal.data,
        startDate: goal.data.startDate > from ? goal.data.startDate : from,
        endDate: goal.data.endDate < to ? goal.data.endDate : to,
      },
    };
    const scopedState = filtered
      ? {
          ...state,
          records: state.records.filter(
            (r) => matchesRecord(r) || r.kind === "goal",
          ),
        }
      : state;
    const progress = calculateGoalProgress(
      scopedGoal,
      scopedState,
      new Date(`${to}T20:59:59Z`),
    );
    if (filtered && !progress.sources.length) continue;
    const completeGoalPeriod =
      !filtered && from <= goal.data.startDate && to >= goal.data.endDate;
    // Never pro-rate a target or leak attainment before the selected report period.
    goalRows.push(
      row(
        goal.id,
        {
          المرجع: goal.reference,
          النوع:
            (
              {
                production: "إنتاج",
                sales: "مبيعات",
                collection: "تحصيل",
                custom: "تصنيع خاص",
              } as Record<string, string>
            )[text(goal.data.goalType)] ?? "نوع غير مدعوم",
          المسؤول: goal.data.assigneeId ?? goal.assigneeId ?? goal.ownerId,
          "بداية الهدف": text(goal.data.startDate),
          "نهاية الهدف": text(goal.data.endDate),
          "المستهدف الأصلي": progress.target,
          "المتحقق بفترة التقرير": progress.achieved,
          المتبقي: completeGoalPeriod ? progress.remaining : null,
          "النسبة %": completeGoalPeriod ? progress.percent : null,
          الوحدة: progress.unit,
          الحالة: completeGoalPeriod
            ? "فترة الهدف كاملة"
            : "فترة جزئية: لا توزيع تخميني للمستهدف",
        },
        [source(goal, from), ...progress.sources],
      ),
    );
  }
  const qualityRows = facts.map((f) =>
    row(
      `quality:${f.record.id}`,
      {
        المرجع: f.record.reference,
        النوع: "جودة التشغيل",
        المستهدف: null,
        "المتحقق بفترة الهدف": null,
        الوحدة: "جم",
        "الخيوط المستخدمة (جم)": nonnegative(f.data.yarnUsedGrams),
        "الهدر (جم)": nonnegative(f.data.wasteGrams),
        "النسبة %":
          nonnegative(f.data.yarnUsedGrams) > 0
            ? (nonnegative(f.data.wasteGrams) /
                nonnegative(f.data.yarnUsedGrams)) *
              100
            : null,
        الحالة:
          nonnegative(f.data.yarnUsedGrams) > 0 &&
          nonnegative(f.data.wasteGrams) / nonnegative(f.data.yarnUsedGrams) >
            0.05
            ? "تحذير: تجاوز 5%"
            : nonnegative(f.data.yarnUsedGrams) === 0
              ? "المقام غير مسجل"
              : nonnegative(f.data.wasteGrams) /
                    nonnegative(f.data.yarnUsedGrams) ===
                  0.05
                ? "تنبيه: يساوي 5%"
                : "ضمن الحد: أقل من 5%",
      },
      [source(f.record, f.date!, f.event)],
    ),
  );
  const correctionRows = correctionFacts(state)
    .filter((c) => inPeriod(c.date, from, to) && matchesRecord(c.record))
    .map((c) =>
      row(
        `correction:${c.record.id}`,
        {
          المرجع: c.record.reference,
          النوع: "تصحيح موثق",
          "تاريخ العمل": c.date!,
          المسؤول: c.event?.actorName ?? c.data.correctedBy ?? c.record.ownerId,
          الأصل: text(c.data.originalId),
          البديل: text(c.data.replacementId),
          السبب: text(c.data.reason),
          الحالة:
            c.data.mode === "replace"
              ? "استبدال مع حفظ الأصل"
              : "إلغاء مع حفظ الأصل",
          التوقيع: c.event?.signature ? "موثق" : "غير مسجل",
        },
        [source(c.record, c.date!, c.event)],
      ),
    );
  section(
    "plansQuality",
    "الأهداف الشهرية والجودة والتصحيحات",
    [
      "المرجع",
      "النوع",
      "المسؤول",
      "بداية الهدف",
      "نهاية الهدف",
      "المستهدف الأصلي",
      "المتحقق بفترة التقرير",
      "المتبقي",
      "النسبة %",
      "الوحدة",
      "الخيوط المستخدمة (جم)",
      "الهدر (جم)",
      "الحالة",
      "تاريخ العمل",
      "الأصل",
      "البديل",
      "السبب",
      "التوقيع",
    ],
    [...goalRows, ...qualityRows, ...correctionRows],
    {
      "الهدر (جم)": wasteGrams,
      "الخيوط المستخدمة (جم)": yarnUsedGrams,
      "نسبة الهدر %": wastePercent,
    },
  );
  const goalsSection = sections.find(s => s.id === "plansQuality")!;
  goalsSection.columns = [...new Set([...goalsSection.columns, ...goalRows.flatMap(r => Object.keys(r.values))])];
  const metrics = {
    productionPairs,
    firstPairs,
    secondPairs,
    dozens: Math.floor(productionPairs / 12),
    remainderPairs: productionPairs % 12,
    workedMachines,
    idleMachines,
    yarnIssuedGrams,
    yarnReceivedGrams,
    yarnDeficitGrams,
    wasteGrams,
    yarnUsedGrams,
    wastePercent,
    openingStockPairs,
    closingStockPairs,
    stockInPairs,
    soldPairs,
    returnedPairs,
    stockCorrectionInPairs,
    stockCorrectionOutPairs,
    invoiceAmount,
    returnAmount,
    netSalesAmount,
    collectionAmount,
    stageReceivedPairs,
    stageDeliveredPairs,
    damagedPairs,
    convertedPairs,
  };
  const metricCards: ReportMetric[] = [
    {
      id: "productionPairs",
      label: "الإنتاج الفعلي",
      value: productionPairs,
      unit: "زوج",
      sectionId: "production",
      sources: productionSources,
    },
    {
      id: "workedMachines",
      label: "مكائن عملت",
      value: workedMachines,
      unit: "ماكينة",
      sectionId: "machines",
      sources: allMachines
        .filter((m) => m.machineStatus === "worked")
        .flatMap((m) => m.sources),
    },
    {
      id: "idleMachines",
      label: "مكائن لم تعمل",
      value: idleMachines,
      unit: "ماكينة",
      sectionId: "machines",
      sources: allMachines
        .filter((m) => m.machineStatus === "idle")
        .flatMap((m) => m.sources),
    },
    {
      id: "netSalesAmount",
      label: "صافي المبيعات",
      value: netSalesAmount,
      unit: "ريال",
      sectionId: "commercial",
      sources: [...invoiceSources, ...returnSources],
    },
    {
      id: "collectionAmount",
      label: "التحصيل",
      value: collectionAmount,
      unit: "ريال",
      sectionId: "commercial",
      sources: collectionSources,
    },
    {
      id: "yarnIssuedGrams",
      label: "الخيوط المصروفة",
      value: yarnIssuedGrams,
      unit: "جم",
      sectionId: "yarn",
      sources: yarnSources,
    },
    {
      id: "stageDeliveredPairs",
      label: "تسليمات المراحل (ليست إنتاجًا إضافيًا)",
      value: stageDeliveredPairs,
      unit: "زوج",
      sectionId: "stages",
      sources: stageSources,
    },
    {
      id: "closingStockPairs",
      label: "المخزون الختامي",
      value: closingStockPairs,
      unit: "زوج",
      sectionId: "stock",
      sources: stockRows.flatMap((r) => r.sources),
    },
    {
      id: "wastePercent",
      label: "نسبة الهدر",
      value: wastePercent,
      unit: "%",
      sectionId: "plansQuality",
      sources: productionSources,
    },
  ].map((m) => ({ ...m, sources: sourcesUnique(m.sources) }));
  const signedDocuments = snapshot.events
    .filter(
      (e) =>
        byId.has(e.recordId) &&
        // Retained replay-key stubs on the root witness are not old receipts,
        // deliveries or production. Only the actual deletion is administrative audit.
        (!isProductionOrderCascadeDeleted(byId.get(e.recordId)!) ||
          e.action === "order.deleteCascade") &&
        (e.signature || ADMIN_LIFECYCLE_ACTION_NAMES[e.action]) &&
        inPeriod(operationsBusinessDate(e.at), from, to) &&
        matchesRecord(byId.get(e.recordId)),
    )
    .map((e) => {
      const r = byId.get(e.recordId);
      return r
        ? source(r, operationsBusinessDate(e.at)!, e)
        : {
            recordId: e.recordId,
            reference: e.recordId,
            kind: e.recordKind,
            date: operationsBusinessDate(e.at)!,
            eventId: e.id,
            actorId: e.actorId,
            signature: e.signature,
            version: e.version,
          };
    });
  // Existing machine/shift filters never assign independent commercial documents
  // to a machine. The full unfiltered report includes the same read-only sections
  // as the sales workspace, including cumulative debt as of the selected end day.
  if (!filtered && state.records.some((r) =>
    ["sales_order", "sales_dispatch", "invoice", "collection", "return"].includes(r.kind) ||
    (r.kind === "goal" && ["sales", "collection"].includes(r.data.goalType)),
  )) {
    const commercial = buildCommercialReports(state, from, to, {
      asOf: to,
      month: to.slice(0, 7),
      now: new Date((snapshot as OpState & { serverTime?: string }).serverTime ?? `${to}T20:59:59Z`),
    });
    sections.push(...commercial.sections);
    notes.push(...commercial.notes);
  }
  return {
    from,
    to,
    filters: { ...filters },
    filterLabels: {
      machine: text(
        byId.get(filters.machineId ?? "")?.data.name ||
          filters.machineId ||
          "جميع المكائن",
      ),
      shift: text(
        byId.get(filters.shiftId ?? "")?.data.name ||
          filters.shiftId ||
          "جميع الورديات",
      ),
      status:
        !statusFilter || statusFilter === "all"
          ? "جميع الحالات"
          : ["worked", "working", "عملت"].includes(statusFilter)
            ? "عملت"
            : "لم تعمل",
    },
    sections,
    allMachines,
    metrics,
    metricCards,
    signedDocuments,
    notes,
  };
}
const escapeHtml = (value: unknown) =>
  text(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const display = (value: unknown) =>
  value == null ? "غير محسوب / غير مسجل" : text(value);
const printableSource = (s: ReportSource) =>
  `${s.reference} | ${s.date}${s.orderNumber ? ` | رقم الطلب ${s.orderNumber}` : ""}${s.orderDate ? ` | تاريخ الطلب ${operationsBusinessDate(s.orderDate) ?? "غير مسجل"}` : ""}${s.orderKind ? ` | نوع الطلب ${s.orderKind === "sample" ? "عينة" : "منتج"}` : ""}${s.eventId ? ` | حدث ${s.eventId}` : ""}${s.movementId ? ` | حركة ${s.movementId}` : ""}${s.version ? ` | إصدار ${s.version}` : ""}${s.at ? ` | وقت الحدث ${s.at}` : ""}${s.actorName ? ` | المسؤول ${s.actorName}` : ""}${s.actorId ? ` | منفذ ${s.actorId}` : ""}${s.action === "record.correct" ? " | تصحيح موثق" : ""}${ADMIN_LIFECYCLE_ACTION_NAMES[s.action ?? ""] ? ` | ${ADMIN_LIFECYCLE_ACTION_NAMES[s.action!]} | ${s.at ?? ""} | ${s.actorName ?? ""} | السبب ${s.reason || "غير مسجل"}${s.notes ? ` | الملاحظات ${s.notes}` : ""}` : ""}${s.signature ? " | توقيع موثق" : ""}`;
const printableReportCell = (
  reportRow: ReportRow,
  column: string,
  section: string,
  authorizedImages: ReadonlyMap<string, string>,
) => {
  if (column === "صورة المنتج الفعلية" && section === "production") {
    const image = reportRow.image;
    const resolved = isOrderSignatureImage(image)
      ? image
      : image &&
          /^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp)$/i.test(
            image,
          )
        ? authorizedImages.get(image)
        : undefined;
    return resolved &&
      (isOrderSignatureImage(resolved) || /^https?:\/\//.test(resolved))
      ? `<img alt="صورة المنتج الفعلية" src="${escapeHtml(resolved)}" style="width:90px;height:90px;object-fit:contain" />`
      : image
        ? "صورة خاصة — تُفتح بصلاحية قبل الطباعة"
        : "غير مسجلة";
  }
  return column === "التوقيع" &&
    ["orders", "orderTimeline", "yarn", "production"].includes(section)
    ? orderSignatureHtml(reportRow.sources.find((s) => s.eventId)?.signature)
    : escapeHtml(display(reportRow.values[column]));
};
const printableReportDetail = (detail: ReportDetail, depth = 0): string =>
  `<div class="report-detail depth-${depth}"><h3>${escapeHtml(detail.title)}</h3><table><tbody>${Object.entries(
    detail.values,
  )
    .map(
      ([label, value]) =>
        `<tr><th style="width:32%">${escapeHtml(label)}</th><td>${
          label === "التوقيع"
            ? orderSignatureHtml(
                detail.sources.find((s) => s.eventId)?.signature,
              )
            : escapeHtml(display(value))
        }</td></tr>`,
    )
    .join(
      "",
    )}</tbody></table><p class="sources">${detail.sources.map((s) => escapeHtml(printableSource(s))).join("<br>")}</p>${
    detail.children
      ?.map((child) => printableReportDetail(child, depth + 1))
      .join("") ?? ""
  }</div>`;
/** Text-based print document; includes every row, period, filters, totals and trace references. */
export function renderOperationsReportHtml(
  report: OperationsReport,
  sectionId?: string,
  authorizedImages: ReadonlyMap<string, string> = new Map(),
): string {
  const sections = sectionId
    ? report.sections.filter(
        (s) =>
          s.id === sectionId ||
          (["orders", "production"].includes(sectionId) &&
            s.id === "orderTimeline"),
      )
    : report.sections;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تقارير العمليات</title><style>@page{size:A4 landscape;margin:12mm}body{font-family:Arial,sans-serif;color:#123D32;font-size:11px}h1{font-size:20px}h2{font-size:16px}table{width:100%;border-collapse:collapse;margin:10px 0}th,td{border:1px solid #bbb;padding:5px;text-align:right;overflow-wrap:anywhere}thead{display:table-header-group}tr{break-inside:avoid}section{margin-bottom:20px}.sources{font-size:9px;color:#444}.totals{font-weight:bold}</style></head><body><h1>الأهداف وإجراءات التنفيذ والمراقبة — تقارير العمليات</h1><p>الفترة: ${escapeHtml(report.from)} إلى ${escapeHtml(report.to)}</p><p>الماكينة: ${escapeHtml(report.filterLabels.machine)} | الوردية: ${escapeHtml(report.filterLabels.shift)} | الحالة: ${escapeHtml(report.filterLabels.status)}</p>${report.metricCards.map((m) => `<span>${escapeHtml(m.label)}: ${escapeHtml(display(m.value))} ${escapeHtml(m.unit)} | </span>`).join("")}${sections
    .map(
      (s) =>
        `<section><h2>${escapeHtml(s.title)}</h2><table><thead><tr>${s.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}<th>مراجع المصدر</th></tr></thead><tbody>${s.rows.length ? s.rows.map((r) => `<tr>${s.columns.map((c) => `<td>${printableReportCell(r, c, s.id, authorizedImages)}</td>`).join("")}<td class="sources">${r.sources.map((x) => escapeHtml(printableSource(x))).join("<br>")}</td></tr>`).join("") : `<tr><td colspan="${s.columns.length + 1}">لا نشاط مسجل في الفترة والفلاتر المختارة.</td></tr>`}</tbody></table><p class="totals">${Object.entries(
          s.totals,
        )
          .map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(display(v))}`)
          .join(
            " | ",
          )}</p>${s.details?.length ? `<h2>ملخص كل ماكينة وتفاصيل التشغيل</h2>${s.details.map((detail) => printableReportDetail(detail)).join("")}` : ""}</section>`,
    )
    .join(
      "",
    )}<h2>سجل المستندات الموقعة</h2>${report.signedDocuments.map((s) => `<p>${escapeHtml(printableSource(s))}${ADMIN_LIFECYCLE_ACTION_NAMES[s.action ?? ""] ? ` | التوقيع: ${orderSignatureHtml(s.signature)}` : ""}</p>`).join("") || "<p>لا مستند موقع مسجل في الفترة.</p>"}<h2>أسس التقرير</h2>${report.notes.map((n) => `<p>${escapeHtml(n)}</p>`).join("")}</body></html>`;
}
