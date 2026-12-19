import type { OpActor, OpData, OpRecord } from "./operations-model";
import { riyadhDate, PRODUCT_TYPES } from "./operations-model";
import { operationsSignatureError, SALES_APPROVAL_DEPARTMENT_ALIASES } from "./operations-order-approval";
import { operationalBlockers } from "./operations-admin-lifecycle";
import { normalizeProductBasics, sameYarnComposition } from "./operations-products";
import { validateOrderReceiptAt } from "./operations-order-input";

export const GOAL_TYPES = ["production", "custom", "sales", "collection"] as const;
export const GOAL_LINE_KINDS = ["regular", "custom"] as const;
export type MonthlyGoalType = typeof GOAL_TYPES[number];
export type MonthlyGoalLine = { id: string; kind: typeof GOAL_LINE_KINDS[number]; name: string; type: string; size: string; color: string; colorNumber: string; pairs: number; productId?: string; productVersion?: number; productSnapshot?: OpData; yarnComposition?: OpData[] };
export const MONTHLY_GOAL_ACTIONS = ["goal.approve", "goal.return", "goal.dispute", "goal.resolve", "goal.receive"] as const;
export class MonthlyGoalError extends Error {
  constructor(public code: "BAD_REQUEST" | "FORBIDDEN" | "CONFLICT", message: string) { super(message); }
}
function ensure(value: unknown, message: string, code: MonthlyGoalError["code"] = "BAD_REQUEST"): asserts value {
  if (!value) throw new MonthlyGoalError(code, message);
}
const id = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0;
const time = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const active = (a: OpActor | null | undefined): a is OpActor => !!a && a.isActive === 1 && id(a.id);
const department = (a: OpActor) => String(a.department ?? "").trim();
function tools(a: OpActor): OpData {
  let value = a.toolPermissions;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { return {}; } }
  return value && typeof value === "object" && !Array.isArray(value) ? value as OpData : {};
}
/** Authorization uses original directory claims, never the derived read-only snapshot permission. */
export function monthlyGoalWriter(a: OpActor | null | undefined): boolean {
  if (!active(a)) return false;
  if (a.role === "admin") return true;
  if (["upper_management", "board_representative", "board_chair", "executive_management"].includes(department(a))) return false;
  const configured = tools(a);
  if (configured.operations_configured === true && configured.planning !== true) return false;
  return ["manager", "supervisor"].includes(a.role) || ["planning", "التخطيط"].includes(department(a));
}
export function isGoalGeneralManager(a: OpActor | null | undefined): boolean {
  if (!active(a)) return false;
  if (a.role === "admin") return true; // Only an explicitly assigned admin may act.
  const canonical = (s: unknown) => String(s ?? "").trim().toLowerCase().replace(/[_\s-]+/g, " ");
  return ["general manager", "general management", "المدير العام", "مدير عام", "الإدارة العامة", "الادارة العامة"].some(title => [canonical(a.position), canonical(a.department)].includes(title));
}
export function isGoalMarketingManager(a: OpActor | null | undefined): boolean {
  return active(a) && ["manager", "supervisor"].includes(a.role) && SALES_APPROVAL_DEPARTMENT_ALIASES[department(a)] === "sales" && monthlyGoalWriter(a);
}
export const isGoalV2 = (r: Pick<OpRecord, "kind" | "data"> | null | undefined): boolean => r?.kind === "goal" && r.data.goalWorkflowVersion === 2;
export const isMonthlyGoal = isGoalV2;
export function goalApprovalIsCurrent(r: OpRecord): boolean {
  if (!isGoalV2(r)) return false;
  const d = r.data;
  return id(d.contentVersion) && d.generalApprovedContentVersion === d.contentVersion &&
    id(d.preparerId) && d.preparerId === r.ownerId && d.signatureActorId === d.preparerId &&
    operationsSignatureError(d.preparerSignature) === null && time(d.preparedAt) &&
    d.preparedContentVersion === d.contentVersion && id(d.generalManagerId) && d.generalManagerId !== d.executorId && d.generalManagerSignatureActorId === d.generalManagerId && d.generalManagerId !== d.preparerId &&
    operationsSignatureError(d.generalManagerSignature) === null && time(d.generalApprovedAt) && Date.parse(d.generalApprovedAt) >= Date.parse(d.preparedAt);
}
export function goalReceiptIsCurrent(r: OpRecord): boolean {
  const d = r.data;
  return goalApprovalIsCurrent(r) && r.status === "received" && d.receiptContentVersion === d.contentVersion &&
    id(d.executorId) && d.executorId === r.assigneeId && d.assigneeId === d.executorId && d.executorId !== d.preparerId &&
    d.receiptActorId === d.executorId && operationsSignatureError(d.receiptSignature) === null && time(d.receivedAt) &&
    Date.parse(d.receivedAt) >= Date.parse(d.generalApprovedAt) && d.finalSavedAt === d.receivedAt;
}
/** Shared by financial editors and the reducer; an old day-only document needs a fully covered day. */
export function monthlyFinancialGoalMatches(goal: OpRecord, type: "sales" | "collection", businessDay: string,
  at: string, salespersonId: number, records: OpRecord[]): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDay) || !Number.isFinite(Date.parse(at)) ||
      goal.kind !== "goal" || goal.assigneeId !== salespersonId || goal.data.goalType !== type ||
      operationalBlockers(records, goal).length || records.some(row => row.kind === "correction" &&
        row.status === "applied" && row.data.targetId === goal.id && row.data.effect === "void")) return false;
  if (isGoalV2(goal)) {
    if (!goalReceiptIsCurrent(goal)) return false;
    const lower = Math.max(Date.parse(goal.data.startAt), Date.parse(goal.data.receivedAt));
    const upper = Date.parse(goal.data.endAt);
    if (businessDay === riyadhDate(at)) return Date.parse(at) >= lower && Date.parse(at) <= upper;
    const start = Date.parse(`${businessDay}T00:00:00+03:00`);
    return start >= lower && start + 86_400_000 - 1 <= upper;
  }
  const month = riyadhDate(at).slice(0, 7);
  return goal.status === "active" && /^\d{4}-\d{2}-\d{2}$/.test(goal.data.startDate) &&
    /^\d{4}-\d{2}-\d{2}$/.test(goal.data.endDate) && goal.data.startDate.slice(0, 7) === month &&
    goal.data.endDate.slice(0, 7) === month && goal.data.startDate <= businessDay && goal.data.endDate >= businessDay;
}
export function monthlyGoalCanRead(r: OpRecord, a: OpActor): boolean {
  if (!active(a) || !isGoalV2(r)) return false;
  return a.role === "admin" || [r.ownerId, r.assigneeId, r.data.preparerId, r.data.generalManagerId].includes(a.id) || isGoalMarketingManager(a);
}
export function monthlyGoalExecutorEligible(a: OpActor | null | undefined, goalType: string): boolean {
  if (!active(a)) return false;
  if (!["production", "custom"].includes(goalType)) return true;
  const configured = tools(a);
  return a.role === "admin" || (["manager", "supervisor"].includes(a.role) && ["production", "الإنتاج", "machines", "المكائن"].includes(department(a)) && (configured.operations_configured !== true || configured.production === true));
}
export function monthlyGoalActions(r: OpRecord, a: OpActor | null | undefined, staff: readonly OpActor[] = []): string[] {
  if (!active(a) || !isGoalV2(r) || !monthlyGoalCanRead(r, a)) return [];
  if (staff.length && !staff.some(person => person.id === a.id && person.isActive !== 0)) return [];
  const actions: string[] = [];
  if (a.id === r.data.preparerId && a.id === r.ownerId && monthlyGoalWriter(a) && ["pending_general_approval", "pending_executor_receipt", "returned_to_preparer", "received"].includes(r.status)) actions.push("goal.save");
  if (r.status === "pending_general_approval" && a.id === r.data.generalManagerId && isGoalGeneralManager(a)) actions.push("goal.approve");
  if (r.status === "pending_executor_receipt" && a.id === r.data.executorId && a.id === r.assigneeId && a.id !== r.data.preparerId && monthlyGoalExecutorEligible(a, r.data.goalType) && goalApprovalIsCurrent(r)) actions.push("goal.receive", "goal.return");
  if (r.status === "returned_to_preparer" && isGoalMarketingManager(a)) actions.push("goal.dispute");
  if (r.status === "pending_general_resolution" && a.id === r.data.generalManagerId && isGoalGeneralManager(a)) actions.push("goal.resolve");
  return actions;
}
export function monthlyGoalStatusLabel(status: string): string {
  return ({ pending_general_approval: "بانتظار اعتماد المدير العام", pending_executor_receipt: "بانتظار قبول مسؤول التنفيذ", returned_to_preparer: "معاد إلى المعدّ للمعالجة", pending_general_resolution: "بانتظار حسم المدير العام", received: "تم الاستلام والحفظ النهائي" } as Record<string, string>)[status] ?? status;
}
export const goalV2StatusLabel = monthlyGoalStatusLabel;
function text(value: unknown, label: string, max = 255): string {
  ensure(typeof value === "string" && !!value.trim() && value.length <= max, `حقل ${label} مطلوب وغير صالح`);
  return value.trim();
}
function number(value: unknown, label: string, integer = false): number {
  ensure(typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 2_147_483_647 && (!integer || Number.isSafeInteger(value)), `${label} يجب أن يكون رقمًا ${integer ? "صحيحًا " : ""}غير سالب`);
  return value;
}
function notes(value: unknown, required: boolean): string {
  if (value === undefined && !required) return "";
  ensure(typeof value === "string" && value.length <= 4000 && (!required || !!value.trim()), "الملاحظات مطلوبة ولا تتجاوز 4000 حرف");
  return value.trim();
}
function signature(value: unknown): string {
  ensure(operationsSignatureError(value) === null, operationsSignatureError(value) ?? "التوقيع مطلوب");
  return String(value).trim();
}
function staffPerson(staff: readonly OpActor[], value: unknown, label: string): OpActor {
  ensure(id(value), `اختر ${label} من الموظفين المسجلين`);
  const person = staff.find(row => row.id === value && row.isActive === 1);
  ensure(person, `${label} غير موجود أو غير مفعّل`);
  return person;
}
function instant(value: unknown): string {
  ensure(typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value), "الفترة تتطلب تاريخًا ووقتًا صريحين والمنطقة الزمنية");
  return new Date(validateOrderReceiptAt(value)).toISOString();
}
const CONTENT_FIELDS = ["goalWorkflowVersion", "goalType", "name", "startAt", "endAt", "preparerId", "generalManagerId", "assigneeId", "executorId", "executionName", "executionContact", "lines", "targetPairs", "cashSalesAmount", "creditSalesAmount", "targetSalesAmount", "cashCollectionAmount", "transferCollectionAmount", "targetCollectionAmount", "target"];
function stable(value: any): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
function content(data: OpData): OpData { return Object.fromEntries(CONTENT_FIELDS.filter(field => data[field] !== undefined).map(field => [field, data[field]])); }
export function normalizeMonthlyGoal(input: OpData, actor: OpActor, staff: readonly OpActor[], catalog: readonly OpRecord[]): OpData {
  ensure(input.goalWorkflowVersion === 2, "إصدار دورة الأهداف غير صالح");
  ensure((GOAL_TYPES as readonly unknown[]).includes(input.goalType), "نوع الهدف غير صالح");
  const preparer = staffPerson(staff, input.preparerId, "المعدّ");
  ensure(preparer.id === actor.id && monthlyGoalWriter(actor), "الإعداد والتوقيع من حساب المعدّ المخوّل نفسه فقط", "FORBIDDEN");
  const gm = staffPerson(staff, input.generalManagerId, "المدير العام");
  ensure(isGoalGeneralManager(gm) && gm.id !== preparer.id, "اختر مديرًا عامًا مؤهلًا مستقلًا أو أدمن معيّنًا صراحة");
  const executor = staffPerson(staff, input.assigneeId, "مسؤول التنفيذ");
  ensure(input.executorId === undefined || input.executorId === executor.id, "مسؤول التنفيذ لا يطابق المستلم");
  ensure(executor.id !== preparer.id, "لا يجوز للمعدّ تسليم الهدف لنفسه");
  ensure(executor.id !== gm.id, "المدير العام يجب أن يكون مستقلًا عن مسؤول التنفيذ");
  ensure(monthlyGoalExecutorEligible(executor, input.goalType), "اختر مدير إنتاج مفعّلًا ومخوّلًا للتنفيذ");
  const contact = input.executionContact;
  ensure(contact && typeof contact === "object" && !Array.isArray(contact), "جوال ومنصب مسؤول التنفيذ مطلوبان");
  const startAt = instant(input.startAt), endAt = instant(input.endAt);
  ensure(Date.parse(endAt) > Date.parse(startAt), "نهاية الفترة يجب أن تلي بدايتها");
  const d: OpData = { goalWorkflowVersion: 2, goalType: input.goalType, name: text(input.name, "اسم الهدف"), startAt, endAt,
    startDate: riyadhDate(startAt), endDate: riyadhDate(endAt), preparerId: preparer.id, generalManagerId: gm.id,
    assigneeId: executor.id, executorId: executor.id, executionName: executor.name,
    executionContact: { phone: text(executor.phone?.trim() || contact.phone, "جوال مسؤول التنفيذ", 50), position: text(executor.position?.trim() || contact.position, "منصب مسؤول التنفيذ", 255) } };
  if (["production", "custom"].includes(d.goalType)) {
    ensure(Array.isArray(input.lines) && input.lines.length > 0 && input.lines.length <= 200, "أضف بند إنتاج واحدًا على الأقل وبحد أقصى 200");
    const ids = new Set<string>();
    d.lines = input.lines.map((row: OpData) => {
      ensure(row && typeof row === "object" && !Array.isArray(row), "بند الهدف غير صالح");
      const lineId = text(row.id, "معرّف البند", 100);
      ensure(!ids.has(lineId), "لا تكرر معرّف بند الهدف"); ids.add(lineId);
      const kind = row.kind ?? (d.goalType === "custom" ? "custom" : "regular");
      ensure((GOAL_LINE_KINDS as readonly unknown[]).includes(kind), "تصنيف بند الهدف غير صالح");
      ensure(d.goalType !== "custom" || kind === "custom", "هدف التصنيع الخاص يقبل بنودًا خاصة فقط");
      const pairs = number(row.pairs, "كمية بند الهدف", true); ensure(pairs > 0, "كمية بند الهدف يجب أن تكون موجبة");
      if (kind === "custom") {
        ensure(row.productId === undefined && row.productSnapshot === undefined && row.productVersion === undefined && row.yarnComposition === undefined, "التصنيع الخاص المجمل لا يرتبط بمنتج أو تركيبة مخترعة");
        ensure((row.size === undefined || row.size === "مقاسات مختلفة") && (row.color === undefined || row.color === "ألوان مختلفة") && (row.colorNumber === undefined || row.colorNumber === ""), "بند التصنيع الخاص يعرض مقاسات وألوانًا مختلفة وبدون رقم");
        const type = text(row.type, "نوع المنتج");
        ensure(PRODUCT_TYPES.includes(type), "نوع المنتج غير صالح");
        return { id: lineId, kind, name: text(row.name, "اسم الصنف"), type, size: "مقاسات مختلفة", color: "ألوان مختلفة", colorNumber: "", pairs };
      }
      const product = catalog.find(p => p.kind === "product" && p.id === row.productId && p.status === "active");
      ensure(product && operationalBlockers([...catalog], product).length === 0, "اختر منتجًا محفوظًا نشطًا صراحة للبند العادي");
      const basics = normalizeProductBasics(product.data);
      ensure(row.productVersion === undefined || row.productVersion === product.version, "تغير إصدار المنتج؛ راجع بند الهدف");
      for (const field of ["name", "type", "size", "color", "colorNumber"])
        if (row[field] !== undefined) ensure(String(row[field] ?? "").trim() === String(basics[field] ?? ""), "بيانات البند لا تطابق المنتج المحفوظ");
      if (row.yarnComposition !== undefined) ensure(sameYarnComposition(row.yarnComposition, basics.yarnComposition), "تركيبة البند لا تطابق المنتج المحفوظ");
      return { id: lineId, kind, ...basics, colorNumber: basics.colorNumber ?? "", pairs, productId: product.id, productVersion: product.version,
        productSnapshot: { ...structuredClone(product.data), ...basics, id: product.id, reference: product.reference, version: product.version } };
    });
    d.target = d.lines.reduce((sum: number, line: MonthlyGoalLine) => sum + line.pairs, 0);
    number(d.target, "إجمالي الهدف", true);
  } else if (d.goalType === "sales") {
    d.targetPairs = number(input.targetPairs, "كمية المبيعات", true);
    d.cashSalesAmount = number(input.cashSalesAmount, "قيمة المبيعات النقدية");
    d.creditSalesAmount = number(input.creditSalesAmount, "قيمة المبيعات الآجلة");
    d.targetSalesAmount = number(input.targetSalesAmount, "إجمالي قيمة المبيعات");
    ensure(Math.abs(d.targetSalesAmount - d.cashSalesAmount - d.creditSalesAmount) < 0.000001, "إجمالي المبيعات يجب أن يساوي النقدي والآجل");
    d.target = d.targetSalesAmount;
  } else {
    d.cashCollectionAmount = number(input.cashCollectionAmount, "التحصيل النقدي");
    d.transferCollectionAmount = number(input.transferCollectionAmount, "التحصيل بالتحويل");
    d.targetCollectionAmount = number(input.targetCollectionAmount, "إجمالي التحصيل");
    ensure(Math.abs(d.targetCollectionAmount - d.cashCollectionAmount - d.transferCollectionAmount) < 0.000001, "إجمالي التحصيل يجب أن يساوي النقدي والتحويل");
    d.target = d.targetCollectionAmount;
  }
  ensure(d.target > 0, "إجمالي الهدف يجب أن يكون موجبًا");
  if (input.target !== undefined) ensure(input.target === d.target, "المستهدف المشتق لا يطابق التفاصيل");
  return d;
}

/** Pure decision; enclosing engine owns IDs, record-version, event history and SQL transaction. */
export function monthlyGoalTransition(action: string, record: OpRecord | undefined, input: OpData, actor: OpActor, at: string,
  staff: readonly OpActor[], catalog: readonly OpRecord[], hasEffects: boolean): { data: OpData; status: string; assigneeId: number } {
  ensure(active(actor), "الحساب غير مفعّل", "FORBIDDEN");
  ensure(!record || isGoalV2(record), "لا تحول هدفًا تاريخيًا إلى الدورة الجديدة ضمنيًا", "CONFLICT");
  ensure(!hasEffects, "لا يمكن تعديل أو إعادة توقيع هدف له آثار إنتاج أو تنفيذ", "CONFLICT");
  const signed = signature(input.signature);
  if (action === "goal.save") {
    ensure(!record || monthlyGoalActions(record, actor, staff).includes(action), "تعديل الهدف للمعدّ المعيّن في حالة المعالجة فقط", "FORBIDDEN");
    ensure(input.preparerId === actor.id && (!record || record.ownerId === actor.id), "لا يوقع أحد نيابة عن المعدّ", "FORBIDDEN");
    const normalized = normalizeMonthlyGoal(input, actor, staff, catalog);
    const changed = !record || stable(content(normalized)) !== stable(content(record.data));
    const contentVersion = record ? record.data.contentVersion + (changed ? 1 : 0) : 1;
    ensure(id(contentVersion), "نسخة محتوى الهدف غير صالحة", "CONFLICT");
    const data: OpData = { ...normalized, contentVersion, signature: signed, preparerSignature: signed, signatureActorId: actor.id, preparerName: actor.name,
      signedAt: at, preparedAt: at, signedVersion: (record?.version ?? 0) + 1, preparedContentVersion: contentVersion,
      submittedAt: at, pendingActorId: normalized.generalManagerId, correctionReason: record ? notes(input.correctionReason, true) : "",
      generalApprovedContentVersion: null, receiptContentVersion: null };
    return { data, status: "pending_general_approval", assigneeId: normalized.executorId };
  }
  ensure(record && isGoalV2(record), "الهدف الشهري غير موجود");
  ensure(monthlyGoalActions(record, actor, staff).includes(action), "لا تملك قرار الهدف أو لست المعيّن أو حالة الهدف لا تسمح", "FORBIDDEN");
  ensure(Object.keys(input).every(key => ["signature", "notes", ...(action === "goal.resolve" ? ["decision"] : [])].includes(key)), "قرار الهدف يقبل التوقيع والملاحظات والحسم فقط");
  const data = structuredClone(record.data), n = notes(input.notes, ["goal.return", "goal.dispute", "goal.resolve"].includes(action));
  let status = record.status;
  const approve = () => Object.assign(data, { generalManagerSignature: signed, generalManagerSignatureActorId: actor.id, generalManagerName: actor.name,
    generalApprovedAt: at, generalApprovedContentVersion: data.contentVersion, generalApprovalNotes: n, pendingActorId: data.executorId,
    receiptContentVersion: null, receiptSignature: null, receiptActorId: null, receivedAt: null, finalSavedAt: null });
  if (action === "goal.approve") { approve(); status = "pending_executor_receipt"; }
  else if (action === "goal.return") {
    Object.assign(data, { returnSignature: signed, returnedAt: at, returnedBy: actor.id, returnedByName: actor.name, returnNotes: n,
      returnedContentVersion: data.contentVersion, pendingActorId: data.preparerId, receiptContentVersion: null, receiptSignature: null, receiptActorId: null, receivedAt: null, finalSavedAt: null });
    status = "returned_to_preparer";
  } else if (action === "goal.dispute") {
    ensure(data.returnedContentVersion === data.contentVersion && time(data.returnedAt), "لا توجد ملاحظات إعادة للنسخة الحالية", "CONFLICT");
    Object.assign(data, { disputeSignature: signed, disputedAt: at, disputedBy: actor.id, disputedByName: actor.name, disputeNotes: n, disputedContentVersion: data.contentVersion, pendingActorId: data.generalManagerId });
    status = "pending_general_resolution";
  } else if (action === "goal.resolve") {
    ensure(data.disputedContentVersion === data.contentVersion && time(data.disputedAt), "الاعتراض لا يطابق النسخة الحالية", "CONFLICT");
    ensure(input.decision === "revise" || input.decision === "execute", "اختر إعادة المعالجة أو التنفيذ");
    Object.assign(data, { resolutionSignature: signed, resolvedAt: at, resolvedBy: actor.id, resolutionNotes: n, resolutionDecision: input.decision, resolvedContentVersion: data.contentVersion });
    if (input.decision === "execute") { approve(); status = "pending_executor_receipt"; }
    else { data.pendingActorId = data.preparerId; status = "returned_to_preparer"; }
  } else if (action === "goal.receive") {
    ensure(goalApprovalIsCurrent(record), "اعتماد المدير العام لا يطابق المحتوى الحالي", "CONFLICT");
    Object.assign(data, { receiptSignature: signed, receiptActorId: actor.id, receiptActorName: actor.name, receiptNotes: n,
      receivedAt: at, receiptContentVersion: data.contentVersion, finalSavedAt: at, pendingActorId: null });
    status = "received";
  } else ensure(false, "إجراء هدف غير صالح");
  return { data, status, assigneeId: data.executorId };
}
