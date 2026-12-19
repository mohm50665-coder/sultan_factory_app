import type { OpData, OpRecord, OpSnapshot } from "./operations-model";
import { orderKindLabel, pairsText, STAGE_NAMES } from "./operations-model";
import { productionOrderIdentity } from "./operations-order-tracking";
import { imageReference, orderMediaForRecord } from "./operations-order-media";
import {
  ADMIN_LIFECYCLE_ACTION_NAMES,
  ORDER_TIMELINE_ACTION_NAMES,
  adminLifecycleEventValues,
  adminLifecycleRecordValues,
  buildProductionOrderTimeline,
  isOrderSignatureImage,
  orderTimelineProductValues,
} from "./operations-order-timeline";

export type DetailFact = { label: string; value: string };
export type DetailReportImage = {
  id: string;
  role: "original" | "actual";
  value: unknown;
  label: string;
  sources: string[];
  legacy: boolean;
};
export type DetailReportEvent = {
  id: string;
  version: number;
  action: string;
  at: string;
  context: string;
  people: string[];
  quantity: string[];
  notes: DetailFact[];
  signature?: string;
};
export type DetailExecution = {
  reference: string;
  context: string;
  first: number | null;
  second: number | null;
  total: number | null;
  quota: number | null;
  difference: number | null;
  yarn: number | null;
  waste: number | null;
  wasteRate: number | null;
  damagedNeedles: number | null;
  usedNeedles: number | null;
};
export interface ProductionDetailReport {
  title: string;
  reference: string;
  status: string;
  responsible: string;
  asOf: string;
  identity: DetailFact[];
  summary: DetailFact[];
  executions: DetailExecution[];
  technical: DetailFact[];
  images: DetailReportImage[];
  documents: string[];
  events: DetailReportEvent[];
  currentSignature?: string;
  sourceNote?: string;
  includeCurrent: boolean;
}
const object = (value: unknown): OpData =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as OpData)
    : {};
const text = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value.trim() : "";
const numeric = (value: unknown): number | null =>
  (typeof value === "number" ||
    (typeof value === "string" && value.trim() !== "")) &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;
const count = (value: unknown): number | null => {
  const n = numeric(value);
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null;
};
const decimal = (value: number) =>
  new Intl.NumberFormat("en", { maximumFractionDigits: 6 }).format(value);
export const detailPairsText = (value: number) =>
  `${decimal(value)} زوج · ${pairsText(value)}`;
/** Stable Gregorian dates, with a named timezone and no browser/device timezone dependence. */
export function productionDetailTime(value: unknown): string {
  if (!text(value)) return "";
  const date = new Date(String(value));
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}
const states: Record<string, string> = {
  active: "نشط",
  draft: "مسودة",
  pending_approval: "بانتظار تعميد مدير التسويق والمبيعات",
  approval_returned: "مرفوض من التسويق — معاد للمرسل دون تنفيذ",
  sent: "مرسل",
  received: "مستلم",
  returned: "معاد للمعالجة — تم الحفظ بدون تنفيذ",
  filed: "محفوظ دون تنفيذ",
  running: "قيد الإنتاج",
  started: "بدأ التشغيل",
  finished: "منتهي",
  completed: "مكتمل",
  transferred: "محول للمخزون",
  delivered: "مسلّم",
  pending: "بانتظار الاستلام",
  partial: "تسليم جزئي",
  disabled: "معطل",
};
const actions: Record<string, string> = {
  ...ORDER_TIMELINE_ACTION_NAMES,
  "order.save": "حفظ أمر الإنتاج",
  "order.update": "تعديل أمر الإنتاج",
  "order.resend": "إعادة إرسال أمر الإنتاج",
  "batch.start": "بدء تشغيل الماكينة",
  "batch.startGroup": "توثيق مجموعة البدء — سجل مرتبط مستقل",
  "batch.finishAndSend": "توثيق الإنهاء والتحويل إلى الروسو",
  "batch.finish": "حفظ الكميات وإنهاء التشغيل",
  "batch.send": "تسليم الدفعة إلى الروسو",
  "batch.update": "تعديل بيانات الدفعة",
  "record.correct": "تصحيح موثق للسجل",
  "label.create": "إنشاء ملصقات التعبئة",
  "label.reprint": "إعادة طباعة الملصقات",
};
function statusLabel(record: OpRecord): string {
  if (record.kind === "production_order") {
    if (record.status === "completed") return "منتهي";
    if (record.status === "sent")
      return record.data.receivedAt && record.data.receiveSignature
        ? "تم الاستلام والحفظ"
        : "مرسل — بانتظار الاستلام";
  }
  return states[record.status] ?? "حالة تشغيلية محفوظة";
}
const fact = (label: string, value: unknown): DetailFact[] => {
  const v = typeof value === "number" ? decimal(value) : text(value);
  return v ? [{ label, value: v }] : [];
};
function savedProduct(data: OpData): OpData {
  const snapshot = object(data.productSnapshot);
  return Object.keys(object(snapshot.data)).length
    ? object(snapshot.data)
    : snapshot;
}
function productIdentity(data: OpData): DetailFact[] {
  const saved = savedProduct(data);
  return [
    ...fact("المنتج", saved.name ?? data.name),
    ...fact("المقاس", saved.size ?? data.size),
    ...fact("اسم اللون", saved.color ?? data.color),
    ...fact("رقم اللون", saved.colorNumber ?? data.colorNumber),
    ...fact("نوع المنتج", saved.type ?? data.type),
  ];
}
function technicalFacts(data: OpData): DetailFact[] {
  const values = orderTimelineProductValues(data);
  const profile = object(
    Object.hasOwn(data, "technicalProfile")
      ? data.technicalProfile
      : savedProduct(data).technicalProfile,
  );
  const components = Array.isArray(profile.components)
    ? profile.components
    : Array.isArray(data.components)
      ? data.components
      : [];
  const composition = components
    .map((input: unknown) => {
      const component = object(input);
      return [
        text(component.name),
        numeric(component.grams) === null
          ? ""
          : `${decimal(Number(component.grams))} جم`,
        numeric(component.unitPricePerKg) === null
          ? ""
          : `${decimal(Number(component.unitPricePerKg))} ر.س/كجم`,
      ]
        .filter(Boolean)
        .join(" · ");
    })
    .filter(Boolean)
    .join("؛ ");
  const labels = [
    "إصدار المنتج",
    "المواصفات الفنية",
    "وزن الزوج (جم)",
    "تكلفة التصنيع للزوج (ر.س)",
    "تكلفة الخيوط للزوج (ر.س)",
    "التكلفة الإجمالية للزوج (ر.س)",
  ];
  return [
    ...labels.flatMap((label) => fact(label, values[label])),
    ...fact("مكونات الزوج المحفوظة", composition),
  ];
}
function finishKnown(data: OpData, record?: OpRecord, action = ""): boolean {
  return (
    Boolean(productionDetailTime(data.endedAt)) ||
    ["batch.finish", "batch.send", "batch.finishAndSend"].includes(action) ||
    ["finished", "sent"].includes(String(data._status ?? record?.status ?? ""))
  );
}
function executionRow(
  record: OpRecord,
  data: OpData,
  context: string,
): DetailExecution {
  const known = record.kind !== "batch" || finishKnown(data, record);
  const first = known ? count(data.firstPairs) : null;
  const second = known ? count(data.secondPairs) : null;
  const total = first !== null && second !== null ? first + second : null;
  const quota =
    data.productionAllocationVersion === 1 &&
    count(data.plannedPairs) !== null &&
    Number(data.plannedPairs) > 0
      ? Number(data.plannedPairs)
      : null;
  const yarn = known ? numeric(data.yarnUsedGrams) : null;
  const waste = known ? numeric(data.wasteGrams) : null;
  return {
    reference: record.reference,
    context,
    first,
    second,
    total,
    quota,
    difference:
      quota !== null && total !== null && known ? total - quota : null,
    yarn,
    waste,
    wasteRate:
      yarn !== null && yarn > 0 && waste !== null && waste >= 0
        ? (waste / yarn) * 100
        : null,
    damagedNeedles: count(data.needles),
    usedNeedles: count(data.needlesUsed),
  };
}
/** Visible facts only. No repository access, file opening, catalogue lookup or data mutation. */
export function buildProductionDetailReport(
  snapshot: OpSnapshot,
  selected: OpRecord,
  options: {
    includeCurrent?: boolean;
    currentExecutionImage?: unknown;
    currentExecutionSource?: string;
    sourceNote?: string;
  } = {},
): ProductionDetailReport {
  const record = snapshot.records.find(
    (row) => row.id === selected.id && row.kind === selected.kind,
  );
  if (!record || !["production_order", "batch", "stage"].includes(record.kind))
    throw new Error("السجل غير متاح ضمن صلاحيات التقرير");
  const includeCurrent = options.includeCurrent !== false;
  const records = snapshot.records;
  const person = (value: unknown) =>
    snapshot.staff.find((row) => String(row.id) === String(value))?.name ?? "";
  const directoryName = (kind: "machine" | "shift", id: unknown) =>
    text(records.find((row) => row.kind === kind && row.id === id)?.data.name);
  const context = (data: OpData) =>
    [
      STAGE_NAMES[String(data.stage)] ?? "",
      text(data.machineName) || directoryName("machine", data.machineId),
      text(data.shiftName) || directoryName("shift", data.shiftId),
    ]
      .filter(Boolean)
      .join(" · ");
  const identity = productionOrderIdentity(records, record);
  const visibleOrder = identity
    ? records.find(
        (row) => row.kind === "production_order" && row.id === identity.orderId,
      )
    : undefined;
  const scoped =
    record.kind === "production_order"
      ? records.filter(
          (row) =>
            [
              "production_order",
              "batch",
              "stage",
              "yarn_request",
              "purchase_request",
            ].includes(row.kind) &&
            (row.id === record.id ||
              productionOrderIdentity(records, row)?.orderId === record.id),
        )
      : [record];
  const scope = new Map(scoped.map((row) => [row.id, row]));
  const events = [
    ...new Map(
      snapshot.events
        .filter((event) => {
          const source = scope.get(event.recordId);
          return (
            source && (!event.recordKind || event.recordKind === source.kind)
          );
        })
        .map((event) => [event.id, event]),
    ).values(),
  ].sort(
    (a, b) =>
      a.at.localeCompare(b.at) ||
      a.version - b.version ||
      a.id.localeCompare(b.id),
  );
  const timeline = new Map(
    buildProductionOrderTimeline({ ...snapshot, records: scoped }).map(
      (entry) => [entry.eventId, entry],
    ),
  );
  const images: DetailReportImage[] = [];
  const documents = new Set<string>();
  const addImage = (
    value: unknown,
    role: DetailReportImage["role"],
    source: string,
    legacy: boolean,
    attachments?: unknown[],
  ) => {
    const file = imageReference(value, attachments);
    const key = file?.key ?? (isOrderSignatureImage(value) ? value : "");
    if (!key) return "";
    const id = `${role}:${key}`;
    let image = images.find((row) => row.id === id);
    if (!image) {
      const index = images.filter((row) => row.role === role).length + 1;
      image = {
        id,
        role,
        value: file ?? value,
        label:
          role === "original"
            ? `${record.data.sourceKind === "plan" ? "صورة المنتج المرجعية للخطة" : "صورة أمر الإنتاج الأصلية"}${index > 1 ? ` — نسخة ${index}` : ""}`
            : `صورة التنفيذ الفعلية${index > 1 ? ` — نسخة ${index}` : ""}`,
        sources: [],
        legacy,
      };
      images.push(image);
    }
    if (source && !image.sources.includes(source)) image.sources.push(source);
    image.legacy = image.legacy && legacy;
    return image.label;
  };
  const mediaFor = (
    source: OpRecord,
    sourceLabel: string,
    current: boolean,
  ) => {
    // Historical snapshots cannot borrow a future/current order, sibling batch or execution photo.
    const saved = orderMediaForRecord(current ? records : [], source);
    addImage(saved?.image, "original", sourceLabel, false);
    if (source.data.sourceKind === "plan") addImage(source.data.sourceMediaSnapshot?.image, "original", sourceLabel, false, source.data.sourceMediaSnapshot?.attachments);
    if (saved?.document)
      documents.add(saved.document.name || "مرفق التصميم الأصلي (PDF)");
    const actual =
      current &&
      source.id === record.id &&
      options.currentExecutionImage !== undefined
        ? options.currentExecutionImage
        : source.data.image;
    const savedSource = text(
      object(source.data.executionImageSource).sourceBatchReference,
    );
    const origin =
      current && options.currentExecutionSource
        ? options.currentExecutionSource
        : savedSource
          ? `صورة مشتركة من الدفعة ${savedSource}`
          : "";
    return addImage(
      actual,
      "actual",
      origin ? `${sourceLabel} · ${origin}` : sourceLabel,
      source.data.productionEntryVersion !== 3,
      source.data.attachments,
    );
  };
  const previous = new Map<string, Map<string, string>>();
  const notesFields: Array<[string, string, string[]?]> = [
    ["instructions", "تعليمات التنفيذ"],
    ["notes", "ملاحظات"],
    ["reason", "السبب"],
    [
      "receiptNotes",
      "ملاحظات الاستلام",
      ["order.receive", "stage.receive", "yarn.receive"],
    ],
    ["returnReason", "سبب الإعادة", ["order.return"]],
    ["returnNotes", "ملاحظات الإعادة", ["order.return"]],
    ["resolutionNotes", "بيان المعالجة", ["order.submit", "order.send"]],
    ["resendNotes", "ملاحظات إعادة الإرسال", ["order.send"]],
    ["filingReason", "سبب الحفظ دون تنفيذ", ["order.file"]],
    ["correctionReason", "سبب التصحيح"],
    ["approvalNotes", "ملاحظات التعميد", ["order.approve"]],
    ["approvalReturnReason", "سبب رفض التسويق والمبيعات", ["order.reject"]],
    ["approvalReturnNotes", "ملاحظات رفض التسويق", ["order.reject"]],
    ["damageReason", "سبب التالف", ["stage.deliver"]],
    ["requestNotes", "ملاحظات طلب المواد"],
    ["warehouseReceiptNotes", "ملاحظات استلام المستودع"],
    ["warehouseNotes", "ملاحظات المستودع"],
  ];
  const values = (data: OpData): DetailFact[] => [
    ...productIdentity(data),
    ...technicalFacts(data),
    ...fact(
      "الحالة",
      text(data._status) ? (states[data._status] ?? "حالة تشغيلية محفوظة") : "",
    ),
    ...fact("وقت البدء", productionDetailTime(data.startedAt)),
    ...fact("وقت الإنهاء", productionDetailTime(data.endedAt)),
    ...fact("موعد الاستلام المطلوب", productionDetailTime(data.dueAt)),
    ...fact("حصة الماكينة (زوج)", count(data.plannedPairs)),
    ...fact("الخيوط المستخدمة (جم)", numeric(data.yarnUsedGrams)),
    ...fact("الهدر (جم)", numeric(data.wasteGrams)),
    ...fact("إبر تالفة أثناء الإنتاج", count(data.needles)),
    ...fact("عدد الإبر المستخدمة في الإنتاج", count(data.needlesUsed)),
    ...fact("التالف (زوج)", count(data.damagedPairs)),
    ...fact("تالف نخب أول التراكمي (زوج)", count(data.damagedFirstPairs)),
    ...fact("تالف نخب ثاني التراكمي (زوج)", count(data.damagedSecondPairs)),
    ...fact("المحوّل إلى النخب الثاني (زوج)", count(data.convertedPairs)),
    ...fact("المتبقي أول (زوج)", count(data.remainingFirstPairs)),
    ...fact("المتبقي ثانٍ (زوج)", count(data.remainingSecondPairs)),
    ...fact("تسليم نخب أول التراكمي (زوج)", count(data.deliveredFirstPairs)),
    ...fact("تسليم نخب ثاني التراكمي (زوج)", count(data.deliveredSecondPairs)),
    ...fact("المخزن التراكمي أول (زوج)", count(data.transferredFirstPairs)),
    ...fact("المخزن التراكمي ثانٍ (زوج)", count(data.transferredSecondPairs)),
    ...fact(
      "نسبة الهدر الفعلية",
      numeric(data.yarnUsedGrams) !== null &&
        Number(data.yarnUsedGrams) > 0 &&
        numeric(data.wasteGrams) !== null
        ? `${decimal((Number(data.wasteGrams) / Number(data.yarnUsedGrams)) * 100)}%`
        : "",
    ),
    ...fact(
      "مصدر صورة التنفيذ",
      text(object(data.executionImageSource).sourceBatchReference)
        ? `صورة مشتركة من الدفعة ${text(object(data.executionImageSource).sourceBatchReference)}`
        : "",
    ),
    ...fact("إصدار الملف الفني", count(data.technicalProductVersion)),
    ...fact(
      "إصدار الملف الفني المراجع",
      count(data.reviewedTechnicalProductVersion),
    ),
    ...fact(
      "وقت مراجعة الملف الفني",
      productionDetailTime(data.technicalReviewedAt),
    ),
    ...fact("المبلغ (ر.س)", numeric(data.amount)),
    ...fact("السعر (ر.س)", numeric(data.price)),
    ...fact("كمية العبوة (زوج)", count(data.packPairs)),
    ...fact("عدد الطباعة", count(data.printCount)),
    ...fact("رقم الفاتورة", data.invoiceNumber),
    ...fact("الباركود", data.barcode),
    ...fact(
      "تصنيف النخب",
      data.grade === "first" ? "أول" : data.grade === "second" ? "ثانٍ" : "",
    ),
    ...fact("عدد الإرسالات", count(data.sendCount)),
    ...fact("إصدار الأمر المستلم", count(data.receivedVersion)),
    ...fact("المطلوب (زوج)", count(data.pairs)),
    ...fact("رقم الإرسال المعاد", count(data.returnedSendCount)),
    ...fact("عدد الإعادات", count(data.returnCount)),
    ...fact("رقم الإرسال المستلم", count(data.receivedSendCount)),
  ];
  const reportEvents: DetailReportEvent[] = events.map((event) => {
    const source = scope.get(event.recordId)!;
    const data = object(event.snapshot);
    const command = object(data._command);
    const input =
      command.action === event.action && command.id === event.recordId
        ? object(command.data)
        : {};
    const before =
      previous.get(source.id) ??
      new Map(values(source.data).map((row) => [row.label, row.value]));
    const changed = values(data).filter(
      (row) => before.get(row.label) !== row.value,
    );
    for (const row of values(data)) before.set(row.label, row.value);
    previous.set(source.id, before);
    const significant = [...changed];
    for (const [field, label, onlyActions] of notesFields) {
      if (onlyActions && !onlyActions.includes(event.action)) continue;
      // A next-stage creation is not a new defect event; never carry a prior reason
      // into a delivery whose explicit quantities record no damage.
      if (
        field === "damageReason" &&
        (data._status === "pending" ||
          (Object.hasOwn(input, "damagedFirstPairs") &&
            Object.hasOwn(input, "damagedSecondPairs") &&
            count(input.damagedFirstPairs) === 0 &&
            count(input.damagedSecondPairs) === 0))
      )
        continue;
      const value = text(input[field]) || text(data[field]);
      if (!value) continue;
      const key = `note:${field}`;
      if (text(input[field]) || before.get(key) !== value)
        significant.push({ label, value });
      before.set(key, value);
    }
    for (const [label, value] of Object.entries(
      adminLifecycleEventValues(event),
    ))
      if (["سبب الإجراء الإداري", "ملاحظات الإجراء الإداري"].includes(label))
        significant.push(...fact(label, value));
    const savedImage = mediaFor(
      { ...source, version: event.version, data },
      `${source.reference} · إصدار ${event.version}`,
      false,
    );
    if (savedImage && before.get("actual-image") !== savedImage) {
      significant.push({ label: "مرجع الصورة", value: savedImage });
      before.set("actual-image", savedImage);
    }
    const entry = timeline.get(event.id);
    const quantity: string[] = [];
    const atStart = ["batch.start", "batch.startGroup"].includes(event.action);
    const pendingStage = source.kind === "stage" && data._status === "pending";
    if (atStart) {
      const quota = count(data.plannedPairs);
      if (quota !== null) quantity.push(`الحصة: ${detailPairsText(quota)}`);
    } else {
      const first =
        count(input.firstPairs) ??
        (entry
          ? entry.firstPairs
          : source.kind === "batch" &&
              !finishKnown(data, undefined, event.action)
            ? null
            : count(data.firstPairs));
      const second =
        count(input.secondPairs) ??
        (entry
          ? entry.secondPairs
          : source.kind === "batch" &&
              !finishKnown(data, undefined, event.action)
            ? null
            : count(data.secondPairs));
      if (first !== null && first !== undefined)
        quantity.push(`أول: ${detailPairsText(first)}`);
      if (second !== null && second !== undefined)
        quantity.push(`ثانٍ: ${detailPairsText(second)}`);
      if (source.kind === "production_order" && count(data.pairs) !== null)
        quantity.push(`المطلوب: ${detailPairsText(count(data.pairs)!)}`);
    }
    for (const [field, label] of [
      ["damagedFirstPairs", "تالف نخب أول"],
      ["damagedSecondPairs", "تالف نخب ثاني"],
      ["convertPairs", "تحويل نخب أول إلى نخب ثاني"],
    ])
      if (count(input[field]) !== null)
        quantity.push(`${label}: ${detailPairsText(count(input[field])!)}`);
    const receiver =
      text(input.receiverName) ||
      person(input.receiverId ?? data.receiverId ?? data._assigneeId);
    const people = [
      event.actorName ? `المنفذ: ${event.actorName}` : "منفذ غير مسجل",
    ];
    if (receiver && receiver !== event.actorName)
      people.push(`المستلم / المسؤول: ${receiver}`);
    return {
      id: event.id,
      version: event.version,
      action:
        pendingStage && ["stage.deliver", "batch.send"].includes(event.action)
          ? "إنشاء عهدة المرحلة ضمن التحويل"
          : ((event.action.startsWith("order.")
              ? entry?.actionLabel
              : undefined) ??
            actions[event.action] ??
            ADMIN_LIFECYCLE_ACTION_NAMES[event.action] ??
            "إجراء تشغيلي موثق"),
      at: productionDetailTime(event.at),
      context: [source.id === record.id ? "" : source.reference, context(data)]
        .filter(Boolean)
        .join(" · "),
      people,
      quantity,
      notes: [
        ...new Map(
          significant.map((row) => [`${row.label}:${row.value}`, row]),
        ).values(),
      ],
      signature: event.signature,
    };
  });
  if (includeCurrent)
    mediaFor(record, `النسخة الحالية · إصدار ${record.version}`, true);
  const executionRecords =
    record.kind === "production_order"
      ? scoped.filter((row) => row.kind === "batch")
      : [record];
  const executions = executionRecords.flatMap((row) => {
    const products =
      Array.isArray(row.data.products) && row.data.products.length
        ? row.data.products
        : [row.data];
    return products.map((data: OpData) =>
      executionRow(
        row,
        { ...row.data, ...data },
        [context(row.data), products.length > 1 ? text(data.name) : ""]
          .filter(Boolean)
          .join(" · "),
      ),
    );
  });
  const current = record.data;
  const requested =
    count(current.pairs) ??
    (record.kind === "stage" ? null : count(visibleOrder?.data.pairs));
  const summary = [
    ...fact("الماكينة والوردية / المرحلة", context(current)),
    ...fact(
      "الكمية المطلوبة",
      requested === null ? "" : detailPairsText(requested),
    ),
    ...fact("باركود التتبع", current.barcode),
    ...fact("المبلغ (ر.س)", numeric(current.amount)),
    ...fact("وقت إنشاء السجل", productionDetailTime(record.createdAt)),
    ...fact("آخر تحديث", productionDetailTime(record.updatedAt)),
    ...fact("وقت البدء", productionDetailTime(current.startedAt)),
    ...fact("وقت الإنهاء", productionDetailTime(current.endedAt)),
    ...(record.kind === "stage"
      ? [
          ...fact(
            "تسليم نخب أول التراكمي (زوج)",
            count(current.deliveredFirstPairs),
          ),
          ...fact(
            "تسليم نخب ثاني التراكمي (زوج)",
            count(current.deliveredSecondPairs),
          ),
          ...fact(
            "تالف نخب أول التراكمي (زوج)",
            count(current.damagedFirstPairs),
          ),
          ...fact(
            "تالف نخب ثاني التراكمي (زوج)",
            count(current.damagedSecondPairs),
          ),
          ...fact("إجمالي التالف (زوج)", count(current.damagedPairs)),
          ...fact("المتبقي نخب أول (زوج)", count(current.remainingFirstPairs)),
          ...fact(
            "المتبقي نخب ثاني (زوج)",
            count(current.remainingSecondPairs),
          ),
        ]
      : []),
    ...fact(
      "موعد الاستلام المطلوب",
      productionDetailTime(current.dueAt ?? visibleOrder?.data.dueAt),
    ),
    ...notesFields
      .filter(
        ([field]) =>
          ![
            "returnReason",
            "returnNotes",
            "receiptNotes",
            "resolutionNotes",
            "filingReason",
          ].includes(field),
      )
      .flatMap(([field, label]) => fact(label, current[field])),
    ...Object.entries(adminLifecycleRecordValues(record))
      .filter(([label]) => !label.includes("توقيع"))
      .flatMap(([label, value]) =>
        fact(
          label,
          label.includes("وقت") ? productionDetailTime(value) : value,
        ),
      ),
  ];
  if (
    productionDetailTime(current.startedAt) &&
    productionDetailTime(current.endedAt)
  ) {
    const minutes =
      (Date.parse(current.endedAt) - Date.parse(current.startedAt)) / 60000;
    if (minutes >= 0)
      summary.push({
        label: "الفترة بين البدء والإنهاء",
        value: `${decimal(minutes)} دقيقة (فترة مسجلة، لا قياس حركة لحظي)`,
      });
  }
  return {
    title:
      record.kind === "batch"
        ? "تقرير تنفيذ الإنتاج"
        : record.kind === "stage"
          ? "تقرير مرحلة التصنيع"
          : "تقرير أمر الإنتاج وتتبعه",
    reference: record.reference,
    status: statusLabel(record),
    responsible: person(record.assigneeId ?? record.ownerId) || "غير مسجل",
    asOf: productionDetailTime(snapshot.serverTime),
    identity: [
      ...(current.sourceKind === "plan" ? [...fact("مصدر الإنتاج", "خطة إنتاج معتمدة"), ...fact("رقم خطة الإنتاج", current.sourceReference), ...fact("تاريخ خطة الإنتاج", productionDetailTime(current.sourceDate)), ...fact("إصدار اعتماد الخطة", current.planApprovedVersion)] : []),
      ...fact("رقم أمر الإنتاج", identity?.orderNumber),
      ...fact("تاريخ الطلب", productionDetailTime(identity?.orderDate)),
      ...fact(
        "تصنيف الطلب",
        identity ? orderKindLabel(identity.orderKind) : "",
      ),
      ...productIdentity(current),
    ],
    summary,
    executions,
    technical: executionRecords.flatMap((row) => {
      const products =
        Array.isArray(row.data.products) && row.data.products.length
          ? row.data.products
          : [row.data];
      return products.flatMap((product: OpData) =>
        technicalFacts({ ...row.data, ...product }).map((item) => ({
          label:
            executionRecords.length > 1 || products.length > 1
              ? `${item.label} — ${row.reference}${products.length > 1 ? ` · ${text(product.name)}` : ""}`
              : item.label,
          value: item.value,
        })),
      );
    }),
    images,
    documents: [...documents],
    events: reportEvents,
    currentSignature: events.length ? undefined : current.signature,
    includeCurrent,
    sourceNote: options.sourceNote,
  };
}

/** Accept the application's own inert stroke signature, never arbitrary SVG or external references. */
export function isProductionDetailSignature(value: unknown): value is string {
  if (isOrderSignatureImage(value)) return true;
  if (
    typeof value !== "string" ||
    value.length > 700000 ||
    !value.startsWith("data:image/svg+xml;charset=utf-8,")
  )
    return false;
  try {
    const svg = decodeURIComponent(
      value.slice("data:image/svg+xml;charset=utf-8,".length),
    );
    return /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="[0-9.]+" height="[0-9.]+" viewBox="[0-9. -]+"><rect width="100%" height="100%" fill="white"\/><path d="[ML0-9. ,\-]+" fill="none" stroke="#[0-9a-fA-F]{6}" stroke-width="[0-9.]+" stroke-linecap="round" stroke-linejoin="round"\/>(?:<path d="[ML0-9. ,\-]+" fill="none" stroke="#[0-9a-fA-F]{6}" stroke-width="[0-9.]+" stroke-linecap="round" stroke-linejoin="round"\/>)*<\/svg>$/.test(
      svg,
    );
  } catch {
    return false;
  }
}

const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
const safeImage = (uri: unknown): uri is string =>
  isOrderSignatureImage(uri) ||
  (typeof uri === "string" && /^https?:\/\/[^\s<>"']+$/i.test(uri));
const factsHtml = (facts: DetailFact[]) =>
  facts
    .map(
      (row) =>
        `<div class="fact"><span>${escape(row.label)}</span><strong>${escape(row.value)}</strong></div>`,
    )
    .join("");
/** URLs must have been resolved by the existing authorized opener, keyed by model image id. */
export function renderProductionDetailReportHtml(
  report: ProductionDetailReport,
  resolvedImages: ReadonlyMap<string, string | undefined> = new Map(),
): string {
  const signature = (value: unknown) =>
    isProductionDetailSignature(value)
      ? `<img class="signature" alt="التوقيع الموثق" src="${escape(value)}" />`
      : text(value)
        ? `<span class="muted">توقيع محفوظ غير مصوّر</span>`
        : `<span class="muted">لم يسجل توقيع</span>`;
  const quantity = (value: number | null) =>
    value === null
      ? `<span class="muted">لم يسجل</span>`
      : `<b>${escape(decimal(value))}</b><small>${escape(pairsText(value))}</small>`;
  const metric = (value: number | null, suffix = "") =>
    value === null
      ? `<span class="muted">غير محسوب</span>`
      : `${escape(decimal(value))}${suffix}`;
  const rows = report.executions;
  const hasQuota = rows.some((row) => row.quota !== null);
  const hasDifference = rows.some((row) => row.difference !== null);
  const hasYarn = rows.some((row) => row.yarn !== null || row.waste !== null);
  const hasDamaged = rows.some((row) => row.damagedNeedles !== null);
  const hasUsed = rows.some((row) => row.usedNeedles !== null);
  const knownTotals =
    rows.length > 1 && rows.every((row) => row.total !== null);
  const weighted =
    rows.length > 1 &&
    rows.every((row) => row.yarn !== null && row.waste !== null) &&
    rows.reduce((sum, row) => sum + row.yarn!, 0) > 0;
  const weightedRate = weighted
    ? (rows.reduce((sum, row) => sum + row.waste!, 0) /
        rows.reduce((sum, row) => sum + row.yarn!, 0)) *
      100
    : null;
  const executionTable = `<table class="execution"><thead><tr><th>التنفيذ</th><th>النخب الأول (زوج)</th><th>النخب الثاني (زوج)</th><th>الإجمالي (زوج)</th>${hasQuota ? "<th>حصة الماكينة (زوج)</th>" : ""}${hasDifference ? "<th>الفرق بعد الإنهاء (زوج)</th>" : ""}</tr></thead><tbody>${rows.map((row) => `<tr><th>${escape(row.reference)}${row.context ? `<small>${escape(row.context)}</small>` : ""}</th><td>${quantity(row.first)}</td><td>${quantity(row.second)}</td><td>${quantity(row.total)}</td>${hasQuota ? `<td>${quantity(row.quota)}</td>` : ""}${hasDifference ? `<td>${row.difference === null ? "لم ينتهِ التشغيل" : escape(decimal(row.difference))}</td>` : ""}</tr>`).join("")}${knownTotals ? `<tr class="total"><th>المجموع الفعلي</th><td>${quantity(rows.reduce((n, row) => n + row.first!, 0))}</td><td>${quantity(rows.reduce((n, row) => n + row.second!, 0))}</td><td>${quantity(rows.reduce((n, row) => n + row.total!, 0))}</td>${hasQuota ? `<td>${rows.every((row) => row.quota !== null) ? quantity(rows.reduce((n, row) => n + row.quota!, 0)) : "غير مسجل بالكامل"}</td>` : ""}${hasDifference ? "<td></td>" : ""}</tr>` : ""}</tbody></table>`;
  const usage =
    hasYarn || hasDamaged || hasUsed
      ? `<table class="usage"><thead><tr><th>بيان التنفيذ</th>${hasYarn ? "<th>الخيوط المستخدمة (جم)</th><th>الهدر (جم)</th><th>نسبة الهدر الفعلية</th>" : ""}${hasDamaged ? "<th>إبر تالفة أثناء الإنتاج</th>" : ""}${hasUsed ? "<th>عدد الإبر المستخدمة في الإنتاج (تاريخي)</th>" : ""}</tr></thead><tbody>${rows.map((row) => `<tr><th>${escape(row.reference)}</th>${hasYarn ? `<td>${metric(row.yarn)}</td><td>${metric(row.waste)}</td><td class="${row.wasteRate === null ? "" : row.wasteRate > 5 ? "warn" : ""}">${metric(row.wasteRate, "%")}${row.wasteRate === 5 ? "<small>عند الحد 5%</small>" : ""}</td>` : ""}${hasDamaged ? `<td>${row.damagedNeedles === null ? "لم يسجل" : decimal(row.damagedNeedles)}</td>` : ""}${hasUsed ? `<td>${row.usedNeedles === null ? "لم يسجل" : decimal(row.usedNeedles)}</td>` : ""}</tr>`).join("")}${weighted ? `<tr class="total"><th>الإجمالي المرجّح</th><td>${metric(rows.reduce((n, row) => n + row.yarn!, 0))}</td><td>${metric(rows.reduce((n, row) => n + row.waste!, 0))}</td><td>${metric(weightedRate, "%")}</td>${hasDamaged ? "<td></td>" : ""}${hasUsed ? "<td></td>" : ""}</tr>` : ""}</tbody></table>`
      : "";
  const imageHtml = (image: DetailReportImage) => {
    const uri = resolvedImages.get(image.id);
    return `<figure>${uri && safeImage(uri) ? `<img class="product-image" alt="${escape(image.label)}" src="${escape(uri)}" />` : '<p class="muted">تعذر تحميل الصورة الخاصة؛ أعد الطباعة بعد التحقق من الاتصال.</p>'}<figcaption><b>${escape(image.label)}</b><small>${escape(image.sources.join("؛ "))}</small>${image.legacy ? "<small>صورة محفوظة بالسجل؛ لا يثبت هذا المرفق وحده تاريخ تصوير التنفيذ.</small>" : ""}</figcaption></figure>`;
  };
  const originals = report.images.filter((row) => row.role === "original");
  const actuals = report.images.filter((row) => row.role === "actual");
  const gallery = `<div class="media"><div>${originals.map(imageHtml).join("") || '<figure><b>صورة أمر الإنتاج الأصلية</b><p class="muted">لا توجد صورة أصلية في النسخ المتاحة.</p></figure>'}</div><div>${actuals.map(imageHtml).join("") || '<figure><b>صورة التنفيذ الفعلية</b><p class="muted">غير مسجلة في هذه النسخة</p></figure>'}</div></div>${report.documents.length ? `<p class="muted">المرفقات الأصلية (PDF): ${escape(report.documents.join("، "))}</p>` : ""}`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escape(report.title)} — ${escape(report.reference)}</title><style>
@page{size:A4;margin:9mm 10mm 10mm}*{box-sizing:border-box}body{font:11px/1.55 Arial,Tahoma,sans-serif;color:#243447;margin:0;background:white;direction:rtl}h1,h2,p,figure{margin:0}h1{font-size:23px;color:#075b48;line-height:1.35}h2{font-size:13px;color:#075b48;border-bottom:1px solid #b7cdc5;padding-bottom:4px;margin:13px 0 7px}header{display:flex;justify-content:space-between;gap:14px;border-bottom:3px solid #0b7158;padding-bottom:9px;margin-bottom:9px}.brand{font-size:10px;color:#64748b;margin-bottom:4px}.reference{font-size:16px;font-weight:bold;color:#334155}.status{display:inline-block;background:#edf6f2;border:1px solid #c5dfd3;padding:2px 9px;border-radius:4px;color:#075b48}.meta{text-align:left;font-size:10px;min-width:170px}.muted,small{color:#64748b}small{display:block;font-size:9px;line-height:1.5;font-weight:normal}section{margin-bottom:8px}.facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px 13px}.fact{min-width:0;border-bottom:1px solid #edf0f3;padding:3px 0;overflow-wrap:anywhere}.fact>span{display:block;font-size:9px;color:#64748b}.fact>strong{font-weight:normal;white-space:pre-wrap}.summary{padding:7px 10px;background:#f4f8f6;border:1px solid #dce7e2;border-radius:5px}.media{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:9px}.media figure{padding:7px;border:1px solid #dce7e2;border-radius:5px;margin-bottom:6px;break-inside:avoid;text-align:center}.product-image{width:100%;height:132px;object-fit:contain;background:#fafcfb}figcaption{font-size:10px;margin-top:4px}figcaption small{font-size:8px}table{width:100%;border-collapse:collapse;table-layout:fixed;margin:5px 0 8px}thead{display:table-header-group}th,td{border:1px solid #dce4e7;padding:5px 6px;text-align:right;vertical-align:top;overflow-wrap:anywhere}thead th{background:#eaf3ef;color:#145343;font-size:10px}tbody th{font-weight:normal}tr{break-inside:avoid;page-break-inside:avoid}.total th,.total td{background:#f2f7f4;font-weight:bold}.timeline{font-size:9px;line-height:1.5}.timeline th:nth-child(1){width:16%}.timeline th:nth-child(2){width:14%}.timeline th:nth-child(3){width:13%}.timeline th:nth-child(4){width:13%}.timeline th:nth-child(5){width:17%}.timeline th:nth-child(6){width:19%}.timeline th:nth-child(7){width:8%}.timeline td p{margin-bottom:3px;white-space:pre-wrap}.event-id{font:8px Arial,sans-serif;color:#7b8797;direction:ltr;unicode-bidi:isolate;overflow-wrap:anywhere}.signature{width:100%;height:35px;object-fit:contain}.warn{color:#a04426}.technical{grid-template-columns:repeat(2,minmax(0,1fr))}footer{border-top:1px solid #dce4e7;margin-top:10px;padding-top:5px;font-size:9px;color:#64748b}.execution td small{font-size:8px}.execution,.usage{font-size:10px}h2,thead{break-after:avoid}img{max-width:100%}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body><header><div><p class="brand">مصنع السلطان · الأهداف وإجراءات التنفيذ والمراقبة</p><h1>${escape(report.title)}</h1><div class="reference">${escape(report.reference)}</div></div><div class="meta"><p><span class="status">${escape(report.status)}</span></p><p>المسؤول الحالي: ${escape(report.responsible)}</p><p>كما في: <bdi>${escape(report.asOf)}</bdi></p><p>جميع الأوقات بتوقيت الرياض</p></div></header>
<section class="summary"><div class="facts">${factsHtml([...report.identity, ...report.summary])}</div></section>
${`${gallery}<section><h2>ملخص التنفيذ · الدرزن = 12 زوجًا</h2>${executionTable}${usage}</section>${report.technical.length ? `<section><h2>المواصفات والأوزان والكوستن المحفوظة</h2><div class="facts technical">${factsHtml(report.technical)}</div></section>` : ""}`}
<section><h2>سجل الإجراءات الفعلية <span class="muted">· ${report.events.length} حدث · حسب التسلسل الزمني</span></h2><p class="muted">كل صف حدث مستقل بنسخته وتوقيعه؛ تظهر التغييرات التشغيلية بدل إعادة هوية المنتج. توثيق الإجراء الجماعي لا يضيف إنتاجًا جديدًا.</p><table class="timeline"><thead><tr><th>الإجراء / النسخة</th><th>الوقت الفعلي<br>الرياض</th><th>المرحلة / الماكينة</th><th>المنفذ / المستلم</th><th>الكمية (زوج ودرزن)</th><th>الملاحظات والتغييرات</th><th>التوقيع</th></tr></thead><tbody>${report.events.map((event) => `<tr><td><b>${escape(event.action)}</b><small>إصدار ${event.version}</small><span class="event-id">${escape(event.id)}</span></td><td><bdi>${escape(event.at)}</bdi></td><td>${escape(event.context)}</td><td>${event.people.map((value) => `<p>${escape(value)}</p>`).join("")}</td><td>${event.quantity.map((value) => `<p>${escape(value)}</p>`).join("")}</td><td>${event.notes.map((row) => `<p><b>${escape(row.label)}:</b> ${escape(row.value)}</p>`).join("")}</td><td>${signature(event.signature)}</td></tr>`).join("") || '<tr><td colspan="7">لا توجد أحداث متاحة ضمن صلاحيات هذا السجل.</td></tr>'}</tbody></table></section>${report.currentSignature ? `<p>التوقيع المحفوظ بالسجل: ${signature(report.currentSignature)}</p>` : ""}<footer>${report.sourceNote ? `${escape(report.sourceNote)} · ` : ""}تقرير من السجلات المتاحة فقط · الأرقام غير المسجلة لا تتحول إلى أصفار · فرق الحصة لا يحسب قبل إنهاء التشغيل · نسبة الهدر = الهدر ÷ الخيوط المستخدمة فعليًا × 100.</footer></body></html>`;
}
