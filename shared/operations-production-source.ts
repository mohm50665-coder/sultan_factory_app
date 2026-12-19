import type { OpActor, OpData, OpRecord, OpState } from "./operations-model";
import { operationalBlockers } from "./operations-admin-lifecycle";
import { operationsSignatureError, productionOrderApprovalIsCurrent } from "./operations-order-approval";
import { orderReceiptIsCurrent } from "./operations-order-receipt";
import { normalizeProductBasics, sameProductIdentity, sameYarnComposition } from "./operations-products";

export type ProductionSourceKind = "order" | "plan";
export type ProductionSourceInput = {
  sourceKind: ProductionSourceKind;
  sourceId: string;
  orderId?: string;
  planId?: string;
};
const validId = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const positiveId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const timestamp = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value));
function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** New starts only. Historical order.planId links remain reporting links, not a second source. */
export function normalizeProductionSourceInput(data: OpData): ProductionSourceInput {
  requireValue(data.sourceKind === undefined || data.sourceKind === "order" || data.sourceKind === "plan", "نوع مصدر الإنتاج غير صالح");
  for (const field of ["orderId", "planId"])
    requireValue(data[field] === undefined || data[field] === null || data[field] === "" || validId(data[field]), "معرّف مصدر الإنتاج غير صالح");
  const orderId = validId(data.orderId) ? data.orderId : undefined;
  const planId = validId(data.planId) ? data.planId : undefined;
  requireValue(!(orderId && planId), "اختر مصدر إنتاج واحدًا فقط؛ لا تجمع أمر إنتاج وخطة إنتاج في بدء جديد");
  requireValue(orderId || planId, "مصدر الإنتاج المعتمد مطلوب؛ لا يسمح بإنتاج حر دون أمر أو خطة");
  const sourceKind = data.sourceKind ?? (orderId ? "order" : "plan");
  requireValue(sourceKind === "order" ? !!orderId && !planId : !!planId && !orderId, "نوع مصدر الإنتاج لا يطابق معرّفه");
  const sourceId = (sourceKind === "order" ? orderId : planId)!;
  if (data.sourceId !== undefined) requireValue(data.sourceId === sourceId, "معرّف مصدر الإنتاج لا يطابق المصدر المختار");
  return { sourceKind, sourceId, ...(orderId ? { orderId } : { planId }) };
}

/** A text/image managerSignature alone was never an approval. Manager signing touches once. */
export function productionPlanApprovalIsCurrent(plan: OpRecord): boolean {
  const d = plan.data;
  return plan.kind === "goal" && plan.status === "active" && d.goalType === "production" &&
    positiveId(d.signatureActorId) && timestamp(d.signedAt) && positiveId(d.signedVersion) &&
    operationsSignatureError(d.signature) === null && positiveId(d.managerSignatureActorId) &&
    d.managerSignatureActorId !== d.signatureActorId && d.managerSignatureActorId !== plan.ownerId &&
    timestamp(d.managerSignedAt) && Date.parse(d.managerSignedAt) >= Date.parse(d.signedAt) &&
    d.managerSignedVersion === plan.version && d.signedVersion === plan.version - 1 &&
    operationsSignatureError(d.managerSignature) === null;
}

/** Server-owned on goal.save. Never pick a product by a name/size/color match. */
export function productionPlanProductBinding(data: OpData, catalog: readonly OpRecord[]): OpData {
  requireValue(validId(data.productId), "اختر منتجًا محفوظًا صراحةً لاستكمال خطة الإنتاج كمصدر");
  const product = catalog.find(row => row.kind === "product" && row.id === data.productId && row.status === "active");
  requireValue(product && operationalBlockers([...catalog], product).length === 0, "منتج خطة الإنتاج غير موجود أو غير نشط");
  const basics = normalizeProductBasics(product.data);
  for (const field of ["name", "size", "color", "colorNumber", "type"])
    if (data[field] !== undefined) requireValue(String(data[field] ?? "").trim() === String(basics[field] ?? ""), "بيانات خطة الإنتاج لا تطابق المنتج المحفوظ");
  if (data.productVersion !== undefined) requireValue(data.productVersion === product.version, "تغير إصدار المنتج؛ حدّث المنتج وراجع الخطة قبل توقيعها");
  if (data.yarnComposition !== undefined) requireValue(sameYarnComposition(data.yarnComposition, basics.yarnComposition), "تركيبة الخطة لا تطابق المنتج المحفوظ");
  const snapshot = { ...structuredClone(product.data), ...basics, id: product.id, reference: product.reference, version: product.version };
  return { ...basics, productId: product.id, productVersion: product.version, productSnapshot: snapshot };
}

/** Existing plans without explicit complete binding remain valid tracking goals only. */
export function productionPlanProductIsComplete(plan: OpRecord): boolean {
  const d = plan.data, saved = d.productSnapshot;
  if (!validId(d.productId) || !positiveId(d.productVersion) || !saved || saved.id !== d.productId || saved.version !== d.productVersion) return false;
  try {
    const basics = normalizeProductBasics(saved);
    return sameProductIdentity(d, basics) && sameYarnComposition(d.yarnComposition, basics.yarnComposition);
  } catch { return false; }
}

/** Permission is supplied by permissionsFor/snapshot; do not infer permission from a job title. */
export function canUseProductionPlan(plan: OpRecord, actor: OpActor | null | undefined, productionAllowed: boolean): boolean {
  if (!actor || actor.isActive === 0 || !productionAllowed) return false;
  if (actor.role === "admin") return true;
  return ["production", "الإنتاج", "machines", "المكائن"].includes(String(actor.department ?? "").trim()) &&
    plan.assigneeId === actor.id && plan.data.assigneeId === actor.id;
}

/** Scope-safe read for the assigned production user even when planning/kpis is not granted. */
export function productionPlanIsAvailable(records: readonly OpRecord[], plan: OpRecord, actor: OpActor | null | undefined, productionAllowed: boolean): boolean {
  return productionPlanApprovalIsCurrent(plan) && productionPlanProductIsComplete(plan) &&
    canUseProductionPlan(plan, actor, productionAllowed) && operationalBlockers([...records], plan).length === 0 &&
    Number.isSafeInteger(plan.data.target) && plan.data.target > 0 && plan.data.target <= 2_147_483_647;
}

/** Use under the existing SQL scope lock in both single and grouped starts. */
export function resolveProductionSource(
  records: readonly OpRecord[], data: OpData, actor: OpActor,
  access: { productionAllowed: boolean; canSee: (record: OpRecord) => boolean },
): { input: ProductionSourceInput; record: OpRecord; pairs: number } {
  const input = normalizeProductionSourceInput(data);
  const record = records.find(row => row.id === input.sourceId && row.kind === (input.sourceKind === "order" ? "production_order" : "goal"));
  requireValue(record, "مصدر الإنتاج غير موجود");
  requireValue(access.productionAllowed && actor.isActive !== 0 && access.canSee(record), "مصدر الإنتاج غير مخوّل لهذا المستخدم");
  requireValue(operationalBlockers([...records], record).length === 0, "مصدر الإنتاج أو منتجه محذوف أو معطل");
  if (input.sourceKind === "order") {
    requireValue(record.status === "sent" && productionOrderApprovalIsCurrent(record) && orderReceiptIsCurrent(record), "يجب اعتماد أمر الإنتاج واستلام إرساله الحالي قبل البدء");
  } else {
    requireValue(canUseProductionPlan(record, actor, access.productionAllowed), "خطة الإنتاج غير معيّنة للمستخدم المخوّل");
    requireValue(productionPlanApprovalIsCurrent(record), "خطة الإنتاج تحتاج توقيع إعداد واعتماد مدير مستقل للنسخة الحالية");
    requireValue(productionPlanProductIsComplete(record), "استكمل ربط منتج محفوظ وتركيبته في الخطة ثم أعد اعتمادها");
  }
  const pairs = input.sourceKind === "order" ? record.data.pairs : record.data.target;
  requireValue(Number.isSafeInteger(pairs) && pairs > 0 && pairs <= 2_147_483_647, "كمية مصدر الإنتاج يجب أن تكون أزواجًا صحيحة موجبة");
  for (const field of ["name", "size", "color", "colorNumber", "type", "productId", "productVersion"])
    if (data[field] !== undefined) requireValue(data[field] === record.data[field], "بيانات المنتج لا تطابق مصدر الإنتاج المعتمد");
  for (const field of ["pairs", "target", "quantity"])
    if (data[field] !== undefined) requireValue(data[field] === pairs, "الكمية لا تطابق مصدر الإنتاج المعتمد");
  if (data.yarnComposition !== undefined) requireValue(sameYarnComposition(data.yarnComposition, record.data.yarnComposition), "تركيبة المنتج لا تطابق مصدر الإنتاج المعتمد");
  return { input, record, pairs };
}

/** Immutable metadata copied to batch, stage, label and stock JSON; never fake order identity. */
export function productionSourceIdentity(source: OpRecord): OpData {
  const plan = source.kind === "goal";
  return { sourceKind: plan ? "plan" : "order", productionSourceId: source.id, sourceReference: source.reference,
    sourceDate: source.createdAt, sourceVersion: source.version, sourcePairs: plan ? source.data.target : source.data.pairs,
    ...(plan ? { planId: source.id, planApprovedVersion: source.data.managerSignedVersion,
      planApprovalSnapshot: { signatureActorId: source.data.signatureActorId, signedAt: source.data.signedAt,
        signedVersion: source.data.signedVersion, signature: source.data.signature,
        managerSignatureActorId: source.data.managerSignatureActorId, managerSignedAt: source.data.managerSignedAt,
        managerSignedVersion: source.data.managerSignedVersion, managerSignature: source.data.managerSignature } }
      : { orderId: source.id }) };
}

/** A historical order.planId link is tracking-only. Reserve it against the order, never twice. */
export function batchUsesProductionSource(batch: OpRecord, source: OpRecord): boolean {
  if (batch.kind !== "batch") return false;
  if (source.kind === "production_order") return batch.data.sourceKind !== "plan" && batch.data.orderId === source.id;
  return source.kind === "goal" && batch.data.planId === source.id &&
    (batch.data.sourceKind === "plan" || !batch.data.orderId);
}

/** Once any production effect exists, neither identity/target edits nor a fresh approval are safe. */
export function productionPlanHasEffects(state: Pick<OpState, "records" | "movements" | "events">, plan: OpRecord): boolean {
  if (plan.kind !== "goal" || plan.data.goalType !== "production") return false;
  const batchIds = new Set(state.records.filter(row => row.kind === "batch" && row.data.planId === plan.id).map(row => row.id));
  return batchIds.size > 0 || state.records.some(row => row.id !== plan.id && row.data.planId === plan.id &&
    ["stage", "label", "yarn_request", "purchase_request"].includes(row.kind)) ||
    state.movements.some(row => row.recordId === plan.id || (row.batchId != null && batchIds.has(row.batchId))) ||
    state.events.some(event => event.recordId !== plan.id && event.snapshot.planId === plan.id &&
      ["batch", "stage", "label"].includes(event.recordKind));
}
