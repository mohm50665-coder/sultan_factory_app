import type { OpData, OpEvent, OpRecord, OpState } from "./operations-model";
import { STAGE_NAMES } from "./operations-model";
import { orderTechnicalSpecifications } from "./operations-order-composition";
import {
  productionOrderIdentity,
  type ProductionOrderIdentity,
} from "./operations-order-tracking";

export const ADMIN_LIFECYCLE_ACTION_NAMES: Record<string, string> = {
  "record.delete": "حذف العمل غير المنفذ",
  "record.disable": "تعطيل مع حفظ الآثار",
  "record.restore": "إعادة تفعيل السجل",
};

export const ORDER_TIMELINE_ACTION_NAMES: Record<string, string> = {
  ...ADMIN_LIFECYCLE_ACTION_NAMES,
  "order.submit": "إرسال أمر الإنتاج إلى المدير",
  "order.send": "إرسال / إعادة إرسال أمر الإنتاج",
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
      ? string(data.reason ?? lifecycle.reason)
      : null,
    "ملاحظات الإجراء الإداري": administrative
      ? string(data.notes ?? lifecycle.notes)
      : null,
    "وقت الإجراء الإداري": administrative ? event.at : null,
    "منفذ الإجراء الإداري": administrative ? event.actorName : null,
    "معرّف منفذ الإجراء الإداري": administrative ? event.actorId : null,
  };
}

export function orderLifecycleStatusLabel(status: string): string {
  return (
    {
      returned: "معاد إلى منشئه للمعالجة",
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

/** Decision fields are whitelisted from this immutable event only, never current order data. */
export function orderTimelineDecisionValues(
  event: OpEvent,
): Record<string, string | number | null> {
  const data = event.snapshot;
  const returned = event.action === "order.return";
  const filed = event.action === "order.file";
  const received = event.action === "order.receive";
  const sent = ["order.submit", "order.send"].includes(event.action);
  return {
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
      actionLabel: ORDER_TIMELINE_ACTION_NAMES[event.action],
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
      decisionValues: orderTimelineDecisionValues(event),
    });
  }
  return entries;
}

/** The current receipt exists only after the latest send/edit and with an actual receive event. */
export function currentProductionOrderReceipt(
  state: Pick<OpState, "records" | "events" | "movements">,
  order: OpRecord,
): ProductionOrderTimelineEntry | null {
  if (
    order.kind !== "production_order" ||
    !order.data.receivedAt ||
    ["returned", "filed"].includes(order.status) ||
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
