import type { OpData, OpEvent, OpRecord, OpState } from "./operations-model";
import { STAGE_NAMES } from "./operations-model";
import { orderTechnicalSpecifications } from "./operations-order-composition";
import { isProductionOrderCascadeDeleted } from "./operations-order-cascade";
import { orderReceiptIsCurrent } from "./operations-order-receipt";
import {
  productionOrderIdentity,
  type ProductionOrderIdentity,
} from "./operations-order-tracking";

export const ADMIN_LIFECYCLE_ACTION_NAMES: Record<string, string> = {
  "record.delete": "حذف العمل غير المنفذ",
  "record.disable": "تعطيل مع حفظ الآثار",
  "record.restore": "إعادة تفعيل السجل",
  "order.deleteCascade": "حذف أمر الإنتاج وجميع عملياته المرتبطة",
};

export const ORDER_TIMELINE_ACTION_NAMES: Record<string, string> = {
  ...ADMIN_LIFECYCLE_ACTION_NAMES,
  "order.submit": "إرسال أمر الإنتاج إلى المدير",
  "order.send": "إرسال / إعادة إرسال أمر الإنتاج",
  "order.approve": "تعميد التسويق والمبيعات وإرسال الأمر إلى الإنتاج",
  "order.reject": "رفض التسويق والمبيعات وإعادة الأمر للمرسل",
  "order.receive": "استلام مدير الإنتاج",
  "order.return": "إعادة أمر الإنتاج إلى منشئه للمعالجة",
  "order.file": "حفظ أمر الإنتاج دون تنفيذ",
  "batch.start": "بدء التنفيذ",
  "batch.finish": "إنهاء التنفيذ",
  "batch.send": "إرسال الدفعة إلى الروسو",
  "stage.receive": "استلام المرحلة",
  "stage.deliver": "تسليم المرحلة",
  "stock.transfer": "دخول فعلي إلى المخزون",
};

/** Missing optional values remain unavailable, never a fabricated zero. */
const numeric = (value: unknown): number | null =>
  (typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "")) &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;
const string = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;
const object = (value: unknown): OpData =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as OpData)
    : {};

/** Saved execution facts only: absent historical usage is unknown, not zero or damaged needles. */
export function productionExecutionValues(
  data: OpData,
): Record<string, string | number | null> {
  const savedPlan = numeric(data.plannedPairs);
  const planned =
    data.productionAllocationVersion === 1 &&
    typeof data.plannedPairs === "number" &&
    savedPlan !== null &&
    Number.isSafeInteger(savedPlan) &&
    savedPlan > 0
      ? savedPlan
      : null;
  const products =
    Array.isArray(data.products) && data.products.length
      ? data.products
      : [data];
  const counts: (number | null)[] = products.flatMap((product: unknown) => [
    numeric(object(product).firstPairs),
    numeric(object(product).secondPairs),
  ]);
  const actual = counts.every(
    (value: number | null) =>
      value !== null && Number.isSafeInteger(value) && value >= 0,
  )
    ? counts.reduce((sum: number, value: number | null) => sum + value!, 0)
    : null;
  return {
    "حصة الماكينة المعتمدة (زوج)": planned,
    "فرق الإنتاج عن الحصة (زوج)":
      planned !== null && actual !== null && Number.isSafeInteger(actual)
        ? actual - planned
        : null,
    "إبر تالفة أثناء الإنتاج": numeric(data.needles),
    "عدد الإبر المستخدمة في الإنتاج": numeric(data.needlesUsed),
  };
}

/** Whitelisted administrative annotation; the original operational status is independent. */
export function adminLifecycleRecordValues(
  record: Pick<OpRecord, "data">,
): Record<string, string | number | null> {
  const lifecycle = object(record.data.adminLifecycle);
  const label = { deleted: "محذوف", disabled: "معطل", active: "أعيد تفعيله" }[
    String(lifecycle.state)
  ];
  if (!label) return {};
  return {
    "الحالة الإدارية الحالية": label,
    "سبب الإجراء الإداري الحالي": string(lifecycle.reason),
    "وقت الإجراء الإداري الحالي": string(lifecycle.at),
    "منفذ الإجراء الإداري الحالي":
      string(lifecycle.byName) ?? numeric(lifecycle.by),
    "توقيع الإجراء الإداري الحالي": lifecycle.signature ? "موثق" : "غير مسجل",
  };
}

/** Never read the current record, a parent snapshot, or stale reasons from a different action. */
export function adminLifecycleEventValues(
  event: OpEvent,
): Record<string, string | number | null> {
  const administrative = !!ADMIN_LIFECYCLE_ACTION_NAMES[event.action];
  const lifecycle = object(event.snapshot.adminLifecycle);
  const deletion =
    event.action === "order.deleteCascade"
      ? object(event.snapshot.orderCascadeDeletion)
      : {};
  const command = object(event.snapshot._command);
  const data =
    command.action === event.action && command.id === event.recordId
      ? object(command.data)
      : {};
  return {
    "الإجراء الإداري": administrative
      ? ADMIN_LIFECYCLE_ACTION_NAMES[event.action]
      : null,
    "سبب الإجراء الإداري": administrative
      ? string(data.reason ?? deletion.reason ?? lifecycle.reason)
      : null,
    "ملاحظات الإجراء الإداري": administrative
      ? string(data.notes ?? lifecycle.notes)
      : null,
    "وقت الإجراء الإداري": administrative ? event.at : null,
    "منفذ الإجراء الإداري": administrative ? event.actorName : null,
    "معرّف منفذ الإجراء الإداري": administrative ? event.actorId : null,
  };
}

export function orderLifecycleStatusLabel(
  status: string,
  data?: OpData,
): string {
  if (status === "sent") {
    return orderReceiptIsCurrent({
      kind: "production_order",
      status,
      data: data ?? {},
    })
      ? "تم الاستلام والحفظ"
      : "مرسل — بانتظار الاستلام والموافقة";
  }
  return (
    {
      draft: "مسودة",
      pending_approval: "بانتظار تعميد مدير التسويق والمبيعات",
      approval_returned: "مرفوض من التسويق — معاد للمرسل دون تنفيذ",
      returned: "تم الحفظ بدون تنفيذ",
      filed: "محفوظ دون تنفيذ",
      completed: "منتهي",
    }[status] ?? status
  );
}

/** A signature image must be an inline raster, never a URL or executable markup. */
export function isOrderSignatureImage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

export function orderSignatureHtml(value: unknown): string {
  return isOrderSignatureImage(value)
    ? `<img alt="التوقيع الموثق" src="${value}" style="width:100px;height:50px;object-fit:contain" />`
    : value
      ? "موثق"
      : "غير مسجل";
}

/** Per-delivery quantities and defect reason come from the same immutable source event. */
export function stageSettlementEventValues(
  event: OpEvent,
): Record<string, string | number | null> {
  if (
    event.recordKind !== "stage" ||
    event.action !== "stage.deliver" ||
    event.snapshot._status === "pending"
  )
    return {};
  const command = object(event.snapshot._command);
  const input =
    command.action === event.action && command.id === event.recordId
      ? object(command.data)
      : {};
  const explicitlyUndamaged =
    Object.hasOwn(input, "damagedFirstPairs") &&
    Object.hasOwn(input, "damagedSecondPairs") &&
    numeric(input.damagedFirstPairs) === 0 &&
    numeric(input.damagedSecondPairs) === 0;
  return {
    "تسليم نخب أول (زوج)": numeric(input.firstPairs),
    "تسليم نخب ثاني (زوج)": numeric(input.secondPairs),
    "تالف نخب أول (زوج)": numeric(input.damagedFirstPairs),
    "تالف نخب ثاني (زوج)": numeric(input.damagedSecondPairs),
    "تحويل نخب أول إلى نخب ثاني (زوج)": numeric(input.convertPairs),
    "سبب التالف": explicitlyUndamaged
      ? null
      : (string(input.damageReason) ?? string(event.snapshot.damageReason)),
    "إجمالي التالف التراكمي (زوج)": numeric(event.snapshot.damagedPairs),
  };
}

/** Decision fields are whitelisted from this immutable event only, never current order data. */
export function orderTimelineDecisionValues(
  event: OpEvent,
): Record<string, string | number | null> {
  const data = event.snapshot;
  const returned = event.action === "order.return";
  const filed = event.action === "order.file";
  const received = event.action === "order.receive";
  const sent = ["order.submit", "order.send"].includes(event.action);
  const submittedForApproval = sent && data.approvalWorkflowVersion === 1;
  const approved = event.action === "order.approve";
  const rejected = event.action === "order.reject";
  return {
    "جهة الإرسال": submittedForApproval
      ? "مدير التسويق والمبيعات للتعميد"
      : approved
        ? "مدير الإنتاج بعد التعميد"
        : null,
    "دورة التعميد":
      data.approvalWorkflowVersion === 1 ? numeric(data.approvalCycle) : null,
    "وقت الإرسال للتعميد": submittedForApproval ? event.at : null,
    "المرسل للتعميد": submittedForApproval ? event.actorName : null,
    "مدير التعميد المعيّن": submittedForApproval
      ? numeric(data.approvalManagerId)
      : null,
    "وقت التعميد": approved ? event.at : null,
    "مسؤول التعميد": approved ? event.actorName : null,
    "إصدار الأمر المعتمد": approved ? numeric(data.approvedVersion) : null,
    "ملاحظات التعميد": approved ? string(data.approvalNotes) : null,
    "سبب رفض التسويق والمبيعات": rejected
      ? string(data.approvalReturnReason)
      : null,
    "ملاحظات رفض التسويق": rejected ? string(data.approvalReturnNotes) : null,
    "وقت رفض التسويق": rejected ? event.at : null,
    "المعيد من التسويق": rejected ? event.actorName : null,
    "سبب الإعادة": returned ? string(data.returnReason) : null,
    "ملاحظات الإعادة": returned ? string(data.returnNotes) : null,
    المعيد: returned ? event.actorName : null,
    "وقت الإعادة": returned ? event.at : null,
    "معاد إلى": returned ? numeric(data.returnedTo) : null,
    "رقم الإرسال المعاد": returned ? numeric(data.returnedSendCount) : null,
    "عدد الإعادات": returned ? numeric(data.returnCount) : null,
    "بيان المعالجة": sent ? string(data.resolutionNotes) : null,
    "وقت المعالجة":
      sent && string(data.resolutionNotes) ? string(data.resolvedAt) : null,
    "مسؤول المعالجة":
      sent && string(data.resolutionNotes) ? numeric(data.resolvedBy) : null,
    "سبب الحفظ دون تنفيذ": filed ? string(data.filingReason) : null,
    "وقت الحفظ دون تنفيذ": filed ? event.at : null,
    "مسؤول الحفظ دون تنفيذ": filed ? event.actorName : null,
    "ملاحظات الاستلام": received ? string(data.receiptNotes) : null,
    ...stageSettlementEventValues(event),
    ...adminLifecycleEventValues(event),
  };
}

/** Read saved identity/profile only, never the live product catalogue or a private parent. */
export function orderTimelineProductValues(
  data: OpData,
): Record<string, string | number | null> {
  const saved = object(data.productSnapshot);
  const product = Object.keys(object(saved.data)).length
    ? object(saved.data)
    : saved;
  const profile = object(
    Object.prototype.hasOwnProperty.call(data, "technicalProfile")
      ? data.technicalProfile
      : product.technicalProfile,
  );
  const costing = object(data.costing);
  const field = (key: string) =>
    key in profile
      ? profile[key]
      : key in costing
        ? costing[key]
        : key in data
          ? data[key]
          : product[key];
  const components = Array.isArray(profile.components)
    ? profile.components
    : Array.isArray(data.components)
      ? data.components
      : [];
  return {
    "معرّف المنتج": string(data.productId ?? saved.id ?? product.productId),
    "إصدار المنتج": numeric(
      data.productVersion ?? saved.version ?? product.productVersion,
    ),
    المنتج: string(product.name ?? data.name),
    المقاس: string(product.size ?? data.size),
    "اسم اللون": string(product.color ?? data.color),
    "رقم اللون": string(product.colorNumber ?? data.colorNumber),
    "المواصفات الفنية":
      orderTechnicalSpecifications(
        product.yarnComposition ?? data.yarnComposition,
      ) || null,
    "المرفقات الفنية": Array.isArray(data.attachments)
      ? data.attachments
          .map((file: OpData) => string(file?.name) ?? "مرفق فني")
          .join("، ") || null
      : null,
    "مكونات الزوج المحفوظة": components.length
      ? components
          .map((component: OpData) => {
            const grams = numeric(component.grams),
              price = numeric(component.unitPricePerKg);
            return `${string(component.name) ?? "غير مسجل"}: ${grams === null ? "وزن غير مسجل" : `${grams} جم`}، ${price === null ? "سعر غير مسجل" : `${price} ر.س/كجم`}`;
          })
          .join(" | ")
      : null,
    "وزن الزوج (جم)": numeric(field("pairWeightGrams")),
    "تكلفة التصنيع للزوج (ر.س)": numeric(field("manufacturingCostPerPair")),
    "تكلفة الخيوط للزوج (ر.س)": numeric(field("yarnCostPerPair")),
    "التكلفة الإجمالية للزوج (ر.س)": numeric(field("totalCostPerPair")),
    العملة: string(field("currency")),
  };
}

export interface ProductionOrderTimelineEntry {
  id: string;
  eventId: string;
  recordId: string;
  recordKind: OpRecord["kind"];
  reference: string;
  action: string;
  actionLabel: string;
  at: string;
  actorId: number;
  actorName: string;
  version: number;
  signature?: string;
  order: ProductionOrderIdentity | null;
  batchId: string | null;
  batchReference: string | null;
  stage: string | null;
  stageLabel: string | null;
  requestedPairs: number | null;
  firstPairs: number | null;
  secondPairs: number | null;
  storedPairs: number | null;
  movementIds: string[];
  sendCount: number | null;
  receivedVersion: number | null;
  productValues: Record<string, string | number | null>;
  decisionValues: Record<string, string | number | null>;
  materialsLines?: MaterialsHistoryLine[];
}

const expectedKind = (action: string): OpRecord["kind"] | null =>
  action.startsWith("order.")
    ? "production_order"
    : action.startsWith("batch.")
      ? "batch"
      : action.startsWith("stage.") || action === "stock.transfer"
        ? "stage"
        : null;

/**
 * The supplied state is the authorization boundary. Events for absent records and
 * secondary order/label snapshots of a stock command cannot become timeline rows.
 * All timestamps/actors come verbatim from the immutable event; creation is identity only.
 */
export function buildProductionOrderTimeline(
  state: Pick<OpState, "records" | "events" | "movements">,
  options: { orderId?: string } = {},
): ProductionOrderTimelineEntry[] {
  const records = new Map(state.records.map((record) => [record.id, record]));
  const seen = new Set<string>();
  const cumulative = new Map<string, number>();
  const entries: ProductionOrderTimelineEntry[] = [];
  const events = [
    ...new Map(state.events.map((event) => [event.id, event])).values(),
  ].sort(
    (a, b) =>
      a.at.localeCompare(b.at) ||
      a.version - b.version ||
      a.id.localeCompare(b.id),
  );
  const delta = (event: OpEvent, key: string): number | null => {
    const current = numeric(event.snapshot[key]);
    if (current === null) return null;
    const id = `${event.recordId}:${key}`;
    const value = Math.max(0, current - (cumulative.get(id) ?? 0));
    cumulative.set(id, current);
    return value;
  };
  for (const event of events) {
    const record = records.get(event.recordId);
    const administrative = !!ADMIN_LIFECYCLE_ACTION_NAMES[event.action];
    if (
      !record ||
      isProductionOrderCascadeDeleted(record) ||
      event.action === "order.deleteCascade" ||
      seen.has(event.id) ||
      !ORDER_TIMELINE_ACTION_NAMES[event.action] ||
      (administrative
        ? !["production_order", "batch", "stage"].includes(record.kind)
        : record.kind !== expectedKind(event.action)) ||
      event.recordKind !== record.kind
    )
      continue;
    seen.add(event.id);
    const data = event.snapshot;
    // The same delivery command also creates a pending next-stage snapshot.
    // It is not a delivery by that next stage and must not be shown as one.
    if (event.action === "stage.deliver" && data._status === "pending")
      continue;
    const identityRecord = { ...record, data: { ...record.data, ...data } };
    const order = productionOrderIdentity(state.records, identityRecord);
    const root = order ? records.get(order.orderId) : undefined;
    if (root && isProductionOrderCascadeDeleted(root)) continue;
    const batchId =
      record.kind === "batch"
        ? record.id
        : string(data.batchId ?? record.data.batchId);
    const batch = batchId ? records.get(batchId) : undefined;
    const stage =
      record.kind === "stage" ? string(data.stage ?? record.data.stage) : null;
    let firstPairs: number | null = null,
      secondPairs: number | null = null;
    let storedPairs: number | null = null;
    const movementIds: string[] = [];
    if (
      ["batch.finish", "batch.send", "stage.receive"].includes(event.action)
    ) {
      firstPairs = numeric(data.firstPairs);
      secondPairs = numeric(data.secondPairs);
    } else if (event.action === "stage.deliver") {
      // Delivery counters are cumulative snapshots, not a new copy of the batch total.
      const deliveredFirst = delta(event, "deliveredFirstPairs");
      const deliveredSecond = delta(event, "deliveredSecondPairs");
      const command = object(data._command);
      const quantities =
        command.id === record.id && command.action === event.action
          ? object(command.data)
          : {};
      firstPairs = numeric(quantities.firstPairs) ?? deliveredFirst;
      secondPairs = numeric(quantities.secondPairs) ?? deliveredSecond;
    } else if (event.action === "stock.transfer") {
      const transferredFirst = delta(event, "transferredFirstPairs");
      const transferredSecond = delta(event, "transferredSecondPairs");
      const movements = [
        ...new Map(
          state.movements
            .filter((movement) => {
              if (
                movement.type !== "in" ||
                movement.recordId !== record.id ||
                movement.actorId !== event.actorId ||
                movement.at !== event.at ||
                (batchId && movement.batchId !== batchId)
              )
                return false;
              const commandKey = movement.key.replace(/#movement-\d+$/, "");
              const matching = events.filter(
                (candidate) =>
                  candidate.recordId === record.id &&
                  candidate.recordKind === "stage" &&
                  candidate.action === "stock.transfer" &&
                  candidate.actorId === movement.actorId &&
                  candidate.at === movement.at,
              );
              const keyed = matching.filter(
                (candidate) =>
                  candidate.key === commandKey ||
                  candidate.key.startsWith(`${commandKey}#`),
              );
              return keyed.length === 1
                ? keyed[0].id === event.id
                : movement.key === commandKey &&
                    matching.length === 1 &&
                    matching[0].id === event.id;
            })
            .map((movement) => [movement.id, movement]),
        ).values(),
      ];
      if (movements.length) {
        firstPairs = movements
          .filter((m) => m.grade === "first")
          .reduce((sum, m) => sum + m.pairs, 0);
        secondPairs = movements
          .filter((m) => m.grade === "second")
          .reduce((sum, m) => sum + m.pairs, 0);
        storedPairs = firstPairs + secondPairs;
        movementIds.push(...movements.map((m) => m.id));
      } else {
        firstPairs = transferredFirst;
        secondPairs = transferredSecond;
        storedPairs =
          firstPairs !== null && secondPairs !== null
            ? firstPairs + secondPairs
            : null;
      }
    }
    if (options.orderId && order?.orderId !== options.orderId) continue;
    entries.push({
      id: event.id,
      eventId: event.id,
      recordId: record.id,
      recordKind: record.kind,
      reference: record.reference,
      action: event.action,
      actionLabel:
        data.approvalWorkflowVersion === 1 &&
        ["order.submit", "order.send"].includes(event.action)
          ? "إرسال أمر الإنتاج إلى التسويق والمبيعات للتعميد"
          : ORDER_TIMELINE_ACTION_NAMES[event.action],
      at: event.at,
      actorId: event.actorId,
      actorName: event.actorName,
      version: event.version,
      signature: event.signature,
      order,
      batchId: batch?.kind === "batch" ? batchId : null,
      batchReference: batch?.kind === "batch" ? batch.reference : null,
      stage,
      stageLabel: stage ? (STAGE_NAMES[stage] ?? stage) : null,
      requestedPairs: administrative ? null : numeric(data.pairs),
      firstPairs,
      secondPairs,
      storedPairs,
      movementIds,
      sendCount: administrative
        ? null
        : numeric(
            event.action === "order.return"
              ? data.returnedSendCount
              : event.action === "order.receive"
                ? (data.receivedSendCount ?? data.sendCount)
                : data.sendCount,
          ),
      receivedVersion: administrative ? null : numeric(data.receivedVersion),
      productValues: orderTimelineProductValues(data),
      decisionValues: {
        ...orderTimelineDecisionValues(event),
        ...(["batch.finish", "batch.send"].includes(event.action)
          ? productionExecutionValues(data)
          : {}),
      },
    });
  }
  for (const material of buildMaterialsRequestHistory(state, options)) {
    entries.push({
      id: material.id,
      eventId: material.eventId,
      recordId: material.recordId,
      recordKind: material.recordKind,
      reference: material.reference,
      action: material.action,
      actionLabel: material.actionLabel,
      at: material.at,
      actorId: material.actorId,
      actorName: material.actorName,
      version: material.version,
      signature: material.signature,
      order: material.order,
      batchId:
        material.action === "yarn.consume"
          ? string(material.values["معرّف دفعة الخصم"])
          : null,
      batchReference:
        material.action === "yarn.consume"
          ? (records.get(String(material.values["معرّف دفعة الخصم"]))
              ?.reference ?? null)
          : null,
      stage: null,
      stageLabel: null,
      requestedPairs: material.requestedPairs,
      firstPairs: null,
      secondPairs: null,
      storedPairs: null,
      movementIds: [],
      sendCount: null,
      receivedVersion: null,
      productValues: material.productValues,
      decisionValues: material.values,
      materialsLines: material.lines,
    });
  }
  return entries.sort(
    (a, b) =>
      a.at.localeCompare(b.at) ||
      a.version - b.version ||
      a.id.localeCompare(b.id),
  );
}

/** The current receipt exists only after the latest send/edit and with an actual receive event. */
export function currentProductionOrderReceipt(
  state: Pick<OpState, "records" | "events" | "movements">,
  order: OpRecord,
): ProductionOrderTimelineEntry | null {
  if (
    order.kind !== "production_order" ||
    isProductionOrderCascadeDeleted(order) ||
    !order.data.receivedAt ||
    ["returned", "filed", "pending_approval", "approval_returned"].includes(
      order.status,
    ) ||
    order.data.returnPending === true
  )
    return null;
  const history = [...state.events]
    .filter((event) => event.recordId === order.id)
    .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version);
  const receipt = [...history]
    .reverse()
    .find((event) => event.action === "order.receive");
  if (
    !receipt ||
    history.some(
      (event) =>
        [
          "order.submit",
          "order.send",
          "order.approve",
          "order.reject",
          "order.save",
          "order.return",
          "order.file",
          "record.correct",
        ].includes(event.action) &&
        (event.at > receipt.at ||
          (event.at === receipt.at && event.version > receipt.version)),
    )
  )
    return null;
  if (
    order.data.receivedSendCount != null &&
    order.data.sendCount != null &&
    order.data.receivedSendCount !== order.data.sendCount
  )
    return null;
  return (
    buildProductionOrderTimeline(state, { orderId: order.id }).find(
      (entry) => entry.eventId === receipt.id,
    ) ?? null
  );
}

/** Shared read-only presentation contract for threads and raw materials. */
export const MATERIALS_ACTION_NAMES: Record<string, string> = {
  "yarn.save": "حفظ طلب خيوط الإنتاج والمواد الخام",
  "yarn.submit": "حفظ وإرسال طلب خيوط الإنتاج والمواد الخام",
  "yarn.send": "إرسال طلب خيوط الإنتاج والمواد الخام",
  "yarn.warehouseReceive": "استلام الطلب لدى المستودع",
  "yarn.issue": "صرف المواد وإرسال رد المستودع",
  "yarn.receive": "تم الاستلام لدى الإنتاج",
  "yarn.consume": "خصم استهلاك الإنتاج من عهدة الخيوط",
};

export { MATERIALS_REQUEST_TERMS } from "./operations-materials";

export function materialsUnitLabel(line: OpData): string {
  const unit = string(line.unit);
  if (unit === "أخرى" || unit === "other")
    return string(line.otherUnit) ?? "أخرى — اسم الوحدة غير مسجل";
  return (
    ({ piece: "حبة", carton: "كرتون", gallon: "جالون" }[unit ?? ""] ?? unit) ||
    "وحدة غير مسجلة"
  );
}

/** No client clock: a late label is relative to an explicit server snapshot only. */
export function materialsDeadlineLabel(
  deadline: unknown,
  serverTime?: string,
): string | null {
  const due = string(deadline);
  if (!due || !Number.isFinite(Date.parse(due))) return null;
  if (!serverTime || !Number.isFinite(Date.parse(serverTime)))
    return "موعد مسجل — تقييم التأخر غير متاح دون وقت الخادم";
  return Date.parse(serverTime) > Date.parse(due)
    ? `متأخر حسب لقطة الخادم ${serverTime}`
    : `ضمن الموعد حسب لقطة الخادم ${serverTime}`;
}

/** Backend yarn.consume contract: a finished edit can have a negative signed delta. */
export function yarnConsumptionValues(
  data: OpData,
): Record<string, string | number | null> {
  return {
    "معرّف دفعة الخصم": string(data.batchId),
    "استهلاك الدفعة السابق (جم)": numeric(data.previousBatchConsumedGrams),
    "استهلاك الدفعة المحفوظ (جم)": numeric(data.batchConsumedGrams),
    "دلتا خصم العهدة (جم)": numeric(data.deltaGrams),
    "المستلم التراكمي من العهدة (جم)": numeric(data.receivedGrams),
    "المستهلك التراكمي من العهدة (جم)": numeric(data.consumedGrams),
    "المتبقي من العهدة (جم)": numeric(data.remainingGrams),
  };
}

/** Only the note belonging to this action is exposed in historical rows. */
export function materialsWorkflowValues(
  data: OpData,
  action?: string,
  serverTime?: string,
): Record<string, string | number | null> {
  const send =
    !action || ["yarn.save", "yarn.submit", "yarn.send"].includes(action);
  const warehouse = !action || action === "yarn.warehouseReceive";
  const issue = !action || action === "yarn.issue";
  const receive = !action || action === "yarn.receive";
  const purchase = action === "purchase.prepare";
  const mode = string(
    data.issueMode ?? data.mode ?? object(data.lastResponse).mode,
  );
  const resend = action === "yarn.send" && !!string(data.resendAt);
  return {
    "إصدار دورة المواد": numeric(data.materialsWorkflowVersion),
    "مدير الإنتاج":
      string(data.productionManagerName) ?? numeric(data.productionManagerId),
    "معرّف مدير الإنتاج": numeric(data.productionManagerId),
    "مدير المستودعات":
      string(data.warehouseManagerName) ?? numeric(data.warehouseManagerId),
    "معرّف مدير المستودعات": numeric(data.warehouseManagerId),
    "ملاحظات الطلب والإجراءات":
      send && !resend ? string(data.requestNotes) : null,
    "ملاحظات إعادة الإرسال والإجراءات":
      resend || !action ? string(data.resendNotes) : null,
    "وقت إعادة الإرسال": resend || !action ? string(data.resendAt) : null,
    "معيد الإرسال":
      resend || !action
        ? (string(data.resendByName) ?? numeric(data.resendBy))
        : null,
    "عدد إعادات الإرسال": numeric(data.resendCount),
    "وقت إرسال الطلب": send ? string(data.sentAt) : null,
    "مرسل الطلب": send
      ? (string(data.sentByName) ?? numeric(data.sentBy))
      : null,
    "ملاحظات استلام المستودع والإجراءات": warehouse
      ? string(data.warehouseReceiptNotes)
      : null,
    "وقت استلام المستودع": warehouse ? string(data.warehouseReceivedAt) : null,
    "مستلم المستودع": warehouse
      ? (string(data.warehouseReceivedByName) ??
        numeric(data.warehouseReceivedBy))
      : null,
    "ملاحظات رد المستودع والإجراءات": issue
      ? string(data.warehouseNotes)
      : null,
    "وقت رد المستودع": issue ? string(data.respondedAt) : null,
    "مسؤول رد المستودع": issue
      ? (string(data.respondedByName) ?? numeric(data.respondedBy))
      : null,
    "وقت الصرف المسجل": issue ? string(data.issuedAt) : null,
    "نوع رد المستودع": issue
      ? mode === "full"
        ? "متوفر كامل"
        : mode === "partial"
          ? "متوفر جزئي"
          : mode
      : null,
    "رقم رد المستودع": numeric(data.responseCount),
    "رقم الرد المستلم": receive ? numeric(data.receivedResponseCount) : null,
    "ملاحظات استلام الإنتاج والإجراءات": receive
      ? string(data.receiptNotes)
      : null,
    "وقت استلام الإنتاج": receive ? string(data.receivedAt) : null,
    "مستلم الإنتاج": receive
      ? (string(data.receivedByName) ?? numeric(data.receivedBy))
      : null,
    "موعد التوفير الأساسي — 8 ساعات عمل": string(data.supplyDeadlineAt),
    "حالة موعد التوفير الأساسي": materialsDeadlineLabel(
      data.supplyDeadlineAt,
      serverTime,
    ),
    "موعد وعد توفير النواقص": string(data.shortageDueAt),
    "حالة موعد النواقص": materialsDeadlineLabel(data.shortageDueAt, serverTime),
    "مرجع نموذج شراء النواقص": string(
      data.purchaseRequestReference ?? data.purchaseRequestId,
    ),
    "ملاحظات إعداد نموذج النواقص": purchase
      ? string(data.warehouseNotes ?? data.notes)
      : null,
    "مُعد نموذج النواقص": purchase
      ? (string(data.preparedByName) ?? numeric(data.preparedBy))
      : null,
    "وقت إعداد نموذج النواقص": purchase ? string(data.preparedAt) : null,
    "حالة نموذج النواقص": purchase
      ? "نموذج نواقص للمتابعة — لا يمثل اعتماد مشتريات أو تنفيذ شراء"
      : null,
    ...yarnConsumptionValues(action === "yarn.consume" ? data : {}),
  };
}

export type MaterialsSection = "threads" | "materials";
export interface MaterialsHistoryLine {
  section: MaterialsSection;
  index: number;
  name: string | null;
  number: string | null;
  color: string | null;
  colorNumber: string | null;
  unit: string;
  requested: number | null;
  issued: number | null;
  received: number | null;
  issueDelta: number;
  receiveDelta: number;
  missing: number | null;
  awaitingReceipt: number | null;
}

/** Explicit per-line allowlist, suitable for current details and old immutable snapshots. */
export function materialsLineValues(
  line: OpData,
  section: MaterialsSection,
): Record<string, string | number | null> {
  const thread = section === "threads";
  const required = numeric(
    thread
      ? (line.grams ?? line.missingGrams)
      : (line.quantity ?? line.missingQuantity),
  );
  const issued = numeric(thread ? line.issuedGrams : line.issuedQuantity);
  const received = numeric(thread ? line.receivedGrams : line.receivedQuantity);
  return {
    القسم: thread ? "خيوط الإنتاج" : "مواد خام",
    الصنف: string(line.name),
    "رقم الصنف": string(line.number),
    "لون الصنف": thread ? string(line.color) : null,
    "رقم لون الصنف": thread ? string(line.colorNumber) : null,
    الوحدة: thread ? "جم" : materialsUnitLabel(line),
    "المطلوب بوحدة البند": required,
    "المصروف التراكمي بوحدة البند": issued,
    "المستلم التراكمي بوحدة البند": received,
    "المتبقي للصرف بوحدة البند":
      required !== null && issued !== null
        ? Math.max(0, Number((required - issued).toFixed(12)))
        : null,
    "المتبقي للاستلام بوحدة البند":
      required !== null && received !== null
        ? Math.max(0, Number((required - received).toFixed(12)))
        : null,
  };
}

export interface MaterialsRequestHistoryEntry {
  id: string;
  eventId: string;
  recordId: string;
  recordKind: "yarn_request" | "purchase_request";
  reference: string;
  action: string;
  actionLabel: string;
  at: string;
  actorId: number;
  actorName: string;
  version: number;
  signature?: string;
  order: ProductionOrderIdentity | null;
  productValues: Record<string, string | number | null>;
  requestedPairs: number | null;
  values: Record<string, string | number | null>;
  lines: MaterialsHistoryLine[];
}

/**
 * Replays all authorized immutable snapshots before any caller's period filter.
 * Cumulative issued/received counters are distinct; each ACK counts only its new
 * received counter. Legacy snapshots without receivedGrams may acknowledge their
 * issued counter; version 2 never invents a missing received counter. No ledger
 * is created, read or summed here. Purchase mirrors are preparation, not issues.
 */
export function buildMaterialsRequestHistory(
  state: Pick<OpState, "records" | "events"> & { serverTime?: string },
  options: { requestId?: string; orderId?: string } = {},
): MaterialsRequestHistoryEntry[] {
  const records = new Map(state.records.map((r) => [r.id, r]));
  const issuedBefore = new Map<string, number>();
  const receivedBefore = new Map<string, number>();
  const events = [...new Map(state.events.map((e) => [e.id, e])).values()].sort(
    (a, b) =>
      a.at.localeCompare(b.at) ||
      a.version - b.version ||
      a.id.localeCompare(b.id),
  );
  const history: MaterialsRequestHistoryEntry[] = [];
  for (const event of events) {
    const record = records.get(event.recordId);
    if (
      !record ||
      event.action === "order.deleteCascade" ||
      event.recordKind !== record.kind ||
      !["yarn_request", "purchase_request"].includes(record.kind)
    )
      continue;
    if (options.requestId && record.id !== options.requestId) continue;
    const administrative = !!ADMIN_LIFECYCLE_ACTION_NAMES[event.action];
    if (!MATERIALS_ACTION_NAMES[event.action] && !administrative) continue;
    const data = event.snapshot;
    // Identity fields alone may fall back to the authorized record, never notes or quantities.
    const order = productionOrderIdentity(state.records, {
      ...record,
      data: {
        orderId:
          data.orderId ??
          data.productionOrderId ??
          data.linkedProductionOrderId ??
          record.data.orderId ??
          record.data.productionOrderId ??
          record.data.linkedProductionOrderId,
        orderNumber: data.orderNumber ?? record.data.orderNumber,
        orderDate: data.orderDate ?? record.data.orderDate,
        orderKind: data.orderKind ?? record.data.orderKind,
      },
    });
    const root = order ? records.get(order.orderId) : undefined;
    if (root && isProductionOrderCascadeDeleted(root)) continue;
    const purchase = record.kind === "purchase_request";
    const lines: MaterialsHistoryLine[] = [];
    for (const section of ["threads", "materials"] as const) {
      // One gram-only custody fact, never another per-line material issue or ACK.
      if (event.action === "yarn.consume") continue;
      const saved = section === "threads" ? data.lines : data.materials;
      if (!Array.isArray(saved)) continue;
      saved.forEach((raw: OpData, index: number) => {
        const line = object(raw);
        const thread = section === "threads";
        const requested = numeric(
          purchase
            ? thread
              ? (line.missingGrams ?? line.grams)
              : (line.missingQuantity ?? line.quantity)
            : thread
              ? line.grams
              : line.quantity,
        );
        const issued = numeric(thread ? line.issuedGrams : line.issuedQuantity);
        const explicitReceived = numeric(
          thread ? line.receivedGrams : line.receivedQuantity,
        );
        const received =
          explicitReceived ??
          (!purchase &&
          data.materialsWorkflowVersion !== 2 &&
          event.action === "yarn.receive"
            ? issued
            : null);
        const difference = (left: number, right: number) =>
          Math.max(
            0,
            data.materialsWorkflowVersion === 2
              ? (Math.round(left * 1000) - Math.round(right * 1000)) / 1000
              : left - right,
          );
        const key = `${record.id}:${section}:${index}`;
        const issueDelta =
          !purchase && event.action === "yarn.issue" && issued !== null
            ? difference(issued, issuedBefore.get(key) ?? 0)
            : 0;
        const receiveDelta =
          !purchase && event.action === "yarn.receive" && received !== null
            ? difference(received, receivedBefore.get(key) ?? 0)
            : 0;
        if (!administrative && !purchase) {
          if (issued !== null)
            issuedBefore.set(key, Math.max(issued, issuedBefore.get(key) ?? 0));
          if (received !== null)
            receivedBefore.set(
              key,
              Math.max(received, receivedBefore.get(key) ?? 0),
            );
        }
        lines.push({
          section,
          index,
          name: string(line.name),
          number: string(line.number),
          color: thread ? string(line.color) : null,
          colorNumber: thread ? string(line.colorNumber) : null,
          unit: thread ? "جم" : materialsUnitLabel(line),
          requested,
          issued,
          received,
          issueDelta,
          receiveDelta,
          missing:
            requested === null
              ? null
              : purchase
                ? requested
                : issued === null
                  ? null
                  : difference(requested, issued),
          awaitingReceipt:
            requested !== null && received !== null
              ? difference(requested, received)
              : null,
        });
      });
    }
    if (options.orderId && order?.orderId !== options.orderId) continue;
    history.push({
      id: event.id,
      eventId: event.id,
      recordId: record.id,
      recordKind: record.kind as "yarn_request" | "purchase_request",
      reference: record.reference,
      action: event.action,
      actionLabel:
        ADMIN_LIFECYCLE_ACTION_NAMES[event.action] ??
        (purchase
          ? "إعداد / تحديث نموذج شراء النواقص"
          : MATERIALS_ACTION_NAMES[event.action]),
      at: event.at,
      actorId: event.actorId,
      actorName: event.actorName,
      version: event.version,
      signature: event.signature,
      order,
      productValues: orderTimelineProductValues(data),
      requestedPairs: administrative ? null : numeric(data.pairs),
      values: administrative
        ? adminLifecycleEventValues(event)
        : materialsWorkflowValues(
            data,
            purchase ? "purchase.prepare" : event.action,
            state.serverTime,
          ),
      lines,
    });
  }
  return history;
}
