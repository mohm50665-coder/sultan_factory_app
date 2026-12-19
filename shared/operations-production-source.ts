import { isGoalV2, goalReceiptIsCurrent, goalApprovalIsCurrent } from "./operations-goals";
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
  planLineId?: string;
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
  for (const field of ["orderId", "planId", "planLineId"])
    requireValue(data[field] === undefined || data[field] === null || data[field] === "" || validId(data[field]), "معرّف مصدر الإنتاج غير صالح");
  const orderId = validId(data.orderId) ? data.orderId : undefined;
  const planId = validId(data.planId) ? data.planId : undefined;
  requireValue(!(orderId && planId), "اختر مصدر إنتاج واحدًا فقط؛ لا تجمع أمر إنتاج وخطة إنتاج في بدء جديد");
  requireValue(orderId || planId, "مصدر الإنتاج المعتمد مطلوب؛ لا يسمح بإنتاج حر دون أمر أو خطة");
  const sourceKind = data.sourceKind ?? (orderId ? "order" : "plan");
  requireValue(sourceKind === "order" ? !!orderId && !planId : !!planId && !orderId, "نوع مصدر الإنتاج لا يطابق معرّفه");
  const sourceId = (sourceKind === "order" ? orderId : planId)!;
  if (data.sourceId !== undefined) requireValue(data.sourceId === sourceId, "معرّف مصدر الإنتاج لا يطابق المصدر المختار");
  requireValue(!data.planLineId || !!planId, "بند الخطة يتطلب مصدر خطة صريحًا");
  return { sourceKind, sourceId, ...(orderId ? { orderId } : { planId }), ...(validId(data.planLineId) ? { planLineId: data.planLineId } : {}) };
}

/** A text/image managerSignature alone was never an approval. Manager signing touches once. */
export function productionPlanApprovalIsCurrent(plan: OpRecord): boolean {
  const d = plan.data;
  if (isGoalV2(plan)) return d.goalType === "production" && goalApprovalIsCurrent(plan) && goalReceiptIsCurrent(plan);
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


/** Projection retains plan identity/approval while exposing exactly one approved product and quota. */
export function productionPlanLineRecord(plan: OpRecord, planLineId?: string): OpRecord {
  if (!isGoalV2(plan)) { requireValue(!planLineId, "الخطة التاريخية لا تحتوي بنودًا"); return plan; }
  const lines = plan.data.lines;
  requireValue(Array.isArray(lines) && lines.length > 0, "الخطة لا تحتوي بنود إنتاج");
  const selected = planLineId ?? plan.data.planLineId ?? (lines.length === 1 ? lines[0].id : undefined);
  requireValue(validId(selected), "اختر بند الخطة صراحة عند وجود عدة أصناف");
  const line = lines.find(row => row?.id === selected);
  requireValue(line, "بند الخطة غير موجود");
  requireValue(line.kind === "regular", "بند التصنيع الخاص المجمل ليس مصدر تشغيل مباشرًا؛ يلزم أمر معتمد بمواصفات تنفيذ صريحة");
  return { ...plan, data: { ...plan.data, ...structuredClone(line), name: line.name, target: line.pairs, pairs: line.pairs, planLineId: line.id,
    planTarget: plan.data.planTarget ?? plan.data.target, planName: plan.data.planName ?? plan.data.name } };
}

/** Existing plans without explicit complete binding remain valid tracking goals only. */
export function productionPlanProductIsComplete(plan: OpRecord, planLineId?: string): boolean {
  if (isGoalV2(plan)) {
    try { plan = productionPlanLineRecord(plan, planLineId); } catch { return false; }
  }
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
  if (actor.role === "admin") return !isGoalV2(plan) || (plan.assigneeId === actor.id && plan.data.executorId === actor.id);
  return ["production", "الإنتاج", "machines", "المكائن"].includes(String(actor.department ?? "").trim()) &&
    plan.assigneeId === actor.id && plan.data.assigneeId === actor.id && (!isGoalV2(plan) || plan.data.executorId === actor.id);
}

/** Scope-safe read for the assigned production user even when planning/kpis is not granted. */
export function productionPlanIsAvailable(records: readonly OpRecord[], plan: OpRecord, actor: OpActor | null | undefined, productionAllowed: boolean, planLineId?: string): boolean {
  if (!productionPlanApprovalIsCurrent(plan) || !canUseProductionPlan(plan, actor, productionAllowed) || operationalBlockers([...records], plan).length) return false;
  if (isGoalV2(plan) && !planLineId && !plan.data.planLineId) {
    return Array.isArray(plan.data.lines) && plan.data.lines.some((line: OpData) => line.kind === "regular" && productionPlanIsAvailable(records, plan, actor, productionAllowed, line.id));
  }
  try {
    const selected = productionPlanLineRecord(plan, planLineId);
    return productionPlanProductIsComplete(selected) && operationalBlockers([...records], selected).length === 0 &&
      Number.isSafeInteger(selected.data.target) && selected.data.target > 0 && selected.data.target <= 2_147_483_647;
  } catch { return false; }
}

/** Use under the existing SQL scope lock in both single and grouped starts. */
export function resolveProductionSource(
  records: readonly OpRecord[], data: OpData, actor: OpActor,
  access: { productionAllowed: boolean; canSee: (record: OpRecord) => boolean },
): { input: ProductionSourceInput; record: OpRecord; pairs: number; plan?: OpRecord; line?: OpData } {
  const input = normalizeProductionSourceInput(data);
  let record = records.find(row => row.id === input.sourceId && row.kind === (input.sourceKind === "order" ? "production_order" : "goal"));
  requireValue(record, "مصدر الإنتاج غير موجود");
  requireValue(access.productionAllowed && actor.isActive !== 0 && access.canSee(record), "مصدر الإنتاج غير مخوّل لهذا المستخدم");
  requireValue(operationalBlockers([...records], record).length === 0, "مصدر الإنتاج أو منتجه محذوف أو معطل");
  if (input.sourceKind === "order") {
    requireValue(record.status === "sent" && productionOrderApprovalIsCurrent(record) && orderReceiptIsCurrent(record), "يجب اعتماد أمر الإنتاج واستلام إرساله الحالي قبل البدء");
    if (record.data.planId) {
      const linked = records.find(row => row.kind === "goal" && row.id === record!.data.planId);
      if (linked && isGoalV2(linked)) {
        requireValue(goalReceiptIsCurrent(linked), "الهدف المرتبط يحتاج اعتماد المدير العام وقبول مسؤول التنفيذ لنسخته الحالية");
        if (["production", "custom"].includes(linked.data.goalType)) {
          const lines = linked.data.lines;
          const selected = record.data.planLineId ?? (Array.isArray(lines) && lines.length === 1 ? lines[0].id : undefined);
          requireValue(Array.isArray(lines) && validId(selected) && lines.some((line: OpData) => line.id === selected), "اختر بند الهدف المرتبط صراحة قبل التنفيذ");
        }
      }
    }
  } else {
    requireValue(canUseProductionPlan(record, actor, access.productionAllowed), "خطة الإنتاج غير معيّنة للمستخدم المخوّل");
    requireValue(productionPlanApprovalIsCurrent(record), "خطة الإنتاج تحتاج توقيع إعداد واعتماد مدير مستقل للنسخة الحالية");
    requireValue(isGoalV2(record) || productionPlanProductIsComplete(record), "استكمل ربط منتج محفوظ وتركيبته في الخطة ثم أعد اعتمادها");
  }
  const plan = input.sourceKind === "plan" ? record : undefined;
  if (plan && isGoalV2(plan)) {
    record = productionPlanLineRecord(plan, input.planLineId);
    input.planLineId = record.data.planLineId;
    requireValue(productionPlanProductIsComplete(record), "مواصفات بند الخطة غير مكتملة");
    requireValue(operationalBlockers([...records], record).length === 0, "منتج بند الخطة غير نشط");
  }
  const pairs = input.sourceKind === "order" ? record.data.pairs : record.data.target;
  requireValue(Number.isSafeInteger(pairs) && pairs > 0 && pairs <= 2_147_483_647, "كمية مصدر الإنتاج يجب أن تكون أزواجًا صحيحة موجبة");
  for (const field of ["name", "size", "color", "colorNumber", "type", "productId", "productVersion"])
    if (data[field] !== undefined) requireValue(data[field] === record.data[field], "بيانات المنتج لا تطابق مصدر الإنتاج المعتمد");
  for (const field of ["pairs", "target", "quantity"])
    if (data[field] !== undefined) requireValue(data[field] === pairs, "الكمية لا تطابق مصدر الإنتاج المعتمد");
  if (data.yarnComposition !== undefined) requireValue(sameYarnComposition(data.yarnComposition, record.data.yarnComposition), "تركيبة المنتج لا تطابق مصدر الإنتاج المعتمد");
  return { input, record, pairs, ...(plan ? { plan, ...(input.planLineId ? { line: plan.data.lines.find((line: OpData) => line.id === input.planLineId) } : {}) } : {}) };
}

/** Immutable metadata copied to batch, stage, label and stock JSON; never fake order identity. */
export function productionSourceIdentity(source: OpRecord, records: readonly OpRecord[] = []): OpData {
  const plan = source.kind === "goal";
  const linked = !plan && source.data.planId ? records.find(row => row.kind === "goal" && row.id === source.data.planId) : undefined;
  const tracking = linked && isGoalV2(linked) ? productionGoalTrackingIdentity(linked, source.data.planLineId) : {};

  return { sourceKind: plan ? "plan" : "order", productionSourceId: source.id, sourceReference: source.reference,
    sourceDate: source.createdAt, sourceVersion: source.version, sourcePairs: plan ? source.data.target : source.data.pairs,
    ...(plan ? { planId: source.id, ...(source.data.planLineId ? { planLineId: source.data.planLineId, planLineSnapshot: structuredClone(source.data.lines?.find((line: OpData) => line.id === source.data.planLineId)), planContentVersion: source.data.contentVersion, planReceiptContentVersion: source.data.receiptContentVersion } : {}), planApprovedVersion: isGoalV2(source) ? source.data.generalApprovedContentVersion : source.data.managerSignedVersion,
      planApprovalSnapshot: { ...(isGoalV2(source) ? { generalManagerSignatureActorId: source.data.generalManagerSignatureActorId, generalApprovedAt: source.data.generalApprovedAt, generalApprovedContentVersion: source.data.generalApprovedContentVersion, generalManagerSignature: source.data.generalManagerSignature, receiptActorId: source.data.receiptActorId, receivedAt: source.data.receivedAt, receiptContentVersion: source.data.receiptContentVersion, receiptSignature: source.data.receiptSignature } : {}), signatureActorId: source.data.signatureActorId, signedAt: source.data.signedAt,
        signedVersion: source.data.signedVersion, signature: source.data.signature,
        managerSignatureActorId: source.data.managerSignatureActorId, managerSignedAt: source.data.managerSignedAt,
        managerSignedVersion: source.data.managerSignedVersion, managerSignature: source.data.managerSignature } }
      : { ...tracking, orderId: source.id }) };
}

/** Link-only metadata for detailed approved orders; never consumes the goal's direct-source quota. */
export function productionGoalTrackingIdentity(plan: OpRecord, lineId?: string): OpData {
  if (!isGoalV2(plan)) return {};
  const lines = plan.data.lines;
  const selected = lineId ?? (Array.isArray(lines) && lines.length === 1 ? lines[0].id : undefined);
  const line = Array.isArray(lines) ? lines.find((line: OpData) => line.id === selected) : undefined;
  return { planId: plan.id, planReference: plan.reference, planDate: plan.createdAt,
    planApprovedVersion: plan.data.generalApprovedContentVersion, planContentVersion: plan.data.contentVersion,
    planReceiptContentVersion: plan.data.receiptContentVersion,
    planApprovalSnapshot: { generalManagerSignatureActorId: plan.data.generalManagerSignatureActorId, generalApprovedAt: plan.data.generalApprovedAt,
      generalApprovedContentVersion: plan.data.generalApprovedContentVersion, generalManagerSignature: plan.data.generalManagerSignature,
      receiptActorId: plan.data.receiptActorId, receivedAt: plan.data.receivedAt, receiptContentVersion: plan.data.receiptContentVersion, receiptSignature: plan.data.receiptSignature },
    ...(line ? { planLineId: line.id, planLineSnapshot: structuredClone(line) } : {}) };
}

/** A historical order.planId link is tracking-only. Reserve it against the order, never twice. */
export function batchUsesProductionSource(batch: OpRecord, source: OpRecord): boolean {
  if (batch.kind !== "batch") return false;
  if (source.kind === "production_order") return batch.data.sourceKind !== "plan" && batch.data.orderId === source.id;
  return source.kind === "goal" && batch.data.planId === source.id &&
    (!source.data.planLineId || batch.data.planLineId === source.data.planLineId) &&
    (batch.data.sourceKind === "plan" || !batch.data.orderId);
}

/** Once any production effect exists, neither identity/target edits nor a fresh approval are safe. */
export function productionPlanHasEffects(state: Pick<OpState, "records" | "movements" | "events">, plan: OpRecord): boolean {
  if (plan.kind !== "goal") return false;
  const batchIds = new Set(state.records.filter(row => row.kind === "batch" && row.data.planId === plan.id).map(row => row.id));
  return batchIds.size > 0 || state.records.some(row => row.id !== plan.id && row.data.planId === plan.id &&
    ["stage", "label", "yarn_request", "purchase_request", "invoice", "collection", "sales_dispatch"].includes(row.kind)) ||
    state.movements.some(row => row.recordId === plan.id || (row.batchId != null && batchIds.has(row.batchId))) ||
    state.events.some(event => event.recordId !== plan.id && event.snapshot.planId === plan.id &&
      ["batch", "stage", "label"].includes(event.recordKind));
}
