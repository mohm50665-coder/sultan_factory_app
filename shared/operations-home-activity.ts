import type { OpEvent, OpRecord, OpSnapshot } from "./operations-model";
import { pairsText, riyadhDate, riyadhTime, STAGE_NAMES } from "./operations-model";
import {
  isOrderSignatureImage,
  MATERIALS_ACTION_NAMES,
  ORDER_TIMELINE_ACTION_NAMES,
} from "./operations-order-timeline";

export interface HomeActivityEntry {
  event: OpEvent;
  record: OpRecord;
  title: string;
  reference: string;
  fields: Array<{ label: string; value: string }>;
  files: Array<{ key: string; name: string }>;
  signature?: string;
}

const ACTION_NAMES: Record<string, string> = {
  ...ORDER_TIMELINE_ACTION_NAMES,
  ...MATERIALS_ACTION_NAMES,
  "order.save": "حفظ أمر الإنتاج",
  "product.save": "حفظ بيانات المنتج",
  "product.cost": "حفظ تكلفة المنتج بالمستودعات",
  "product.delete": "حذف المنتج",
  "machine.save": "حفظ بيانات الماكينة",
  "machine.syncApproved": "استكمال قائمة المكائن المعتمدة",
  "shift.save": "حفظ بيانات الوردية",
  "batch.startGroup": "بدء الإنتاج على المكائن المختارة",
  "batch.finishAndSend": "إنهاء التشغيل والتحويل إلى الروسو",
  "label.create": "إنشاء ملصقات المنتج",
  "label.print": "طباعة الملصقات",
  "sales.save": "حفظ طلب العميل",
  "sales.send": "إرسال طلب العميل للاعتماد",
  "sales.approve": "اعتماد طلب العميل",
  "sales.reject": "رفض طلب العميل",
  "sales.deliver": "صرف طلب العميل وإصدار الفاتورة",
  "sales.sendWarehouse": "إرسال المندوب الطلب المعتمد للمستودعات",
  "sales.file": "حفظ طلب العميل للاطلاع دون أثر",
  "invoice.save": "تسجيل فاتورة البيع الفعلية",
  "customer.save": "حفظ بيانات العميل ومستنداته",
  "customer.importBatch": "استيراد دليل العملاء للمراجعة",
  "stock.receive": "إضافة مخزون المستودعات الفعلي",
  "sales.toProduction": "تحويل نواقص طلب العميل إلى الإنتاج",
  "collection.save": "تسجيل التحصيل",
  "return.save": "حفظ طلب المرتجع",
  "return.send": "إرسال طلب المرتجع",
  "return.receive": "استلام المرتجع",
  "return.reject": "رفض المرتجع",
  "goal.save": "حفظ الهدف",
  "goal.signManager": "اعتماد المدير للهدف",
  "goal.approve": "اعتماد المدير العام للهدف الشهري",
  "goal.return": "إعادة الهدف الشهري للمعدّ مع الملاحظات",
  "goal.dispute": "رفع ملاحظات التسويق للمدير العام لحسم الهدف",
  "goal.resolve": "حسم المدير العام ملاحظات الهدف الشهري",
  "goal.receive": "استلام مسؤول التنفيذ وحفظ الهدف الشهري نهائيًا",
  "record.correct": "تصحيح موثق للسجل",
};
const readable = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const privateFile = (value: unknown): value is string =>
  typeof value === "string" &&
  /^private\/operations\/[^\s?#]+$/.test(value) &&
  !value.split("/").includes("..");

/** Count and details share this authorized, Riyadh-calendar-day collection.
 * Never fetch a wider ledger or blend a newer record into an old event snapshot. */
export function dailyActivityEntries(
  snapshot: OpSnapshot,
  day: string,
): HomeActivityEntry[] {
  const records = new Map(
    snapshot.records.map((record) => [record.id, record]),
  );
  return snapshot.events
    .filter(
      (event) =>
        records.get(event.recordId)?.kind === event.recordKind &&
        Number.isFinite(Date.parse(event.at)) &&
        riyadhDate(event.at) === day,
    )
    .slice()
    .sort(
      (a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id),
    )
    .map((event) => {
      const record = records.get(event.recordId)!;
      const data = event.snapshot ?? {};
      const fields: HomeActivityEntry["fields"] = [];
      const text = (label: string, value: unknown) => {
        if (readable(value)) fields.push({ label, value: value.trim() });
      };
      const number = (label: string, value: unknown, unit: string) => {
        if (finite(value))
          fields.push({ label, value: `${value} ${unit}`.trim() });
      };
      text("الاسم", data.name);
      text("المقاس", data.size);
      text("اسم اللون", data.color);
      text("رقم اللون", data.colorNumber);
      text("رقم أمر الإنتاج", data.orderNumber);
      text("الباركود", data.barcode);
      text("العميل", data.customer?.name);
      text("رقم الفاتورة", data.invoiceNumber);
      text("تاريخ الفاتورة", data.invoiceDate);
      text("رقم سند القبض", data.receiptNumber);
      text("تاريخ سند القبض", data.receiptDate);
      text("موعد السداد", data.dueDate);
      text("المرحلة", STAGE_NAMES[data.stage]);
      for (const [field, label] of [
        ["pairs", "الكمية"],
        ["firstPairs", "النخب الأول"],
        ["secondPairs", "النخب الثاني"],
        ["deliveredFirstPairs", "المسلّم من النخب الأول"],
        ["deliveredSecondPairs", "المسلّم من النخب الثاني"],
        ["remainingFirstPairs", "المتبقي من النخب الأول"],
        ["remainingSecondPairs", "المتبقي من النخب الثاني"],
      ]) {
        const value = data[field];
        if (finite(value) && Number.isInteger(value) && value >= 0)
          fields.push({ label, value: `${value} زوج · ${pairsText(value)}` });
      }
      number("المبلغ", data.amount, "ريال");
      number("الخيوط المستخدمة", data.yarnUsedGrams, "جرام");
      number("الهدر", data.wasteGrams, "جرام");
      number("الإبر المستخدمة", data.needlesUsed, "إبرة");
      number("الإبر التالفة أثناء الإنتاج", data.needles, "إبرة");
      if (event.action === "product.cost") {
        number("وزن الزوج", data.technicalProfile?.pairWeightGrams, "جرام");
        number("تكلفة خيوط الزوج", data.technicalProfile?.yarnCostPerPair, "ريال");
        number("تكلفة تصنيع الزوج", data.technicalProfile?.manufacturingCostPerPair, "ريال");
        number("تكلفة الزوج", data.technicalProfile?.totalCostPerPair, "ريال");
        for (const component of data.technicalProfile?.components ?? []) {
          number(`وزن ${component.name}`, component.grams, "جرام / زوج");
          number(`سعر ${component.name}`, component.unitPricePerKg, "ريال / كجم");
        }
      }
      if (event.recordKind === "goal" && data.goalWorkflowVersion === 2) {
        text("نوع الهدف الشهري", ({ production: "إنتاج", custom: "تصنيع خاص", sales: "مبيعات", collection: "تحصيل" } as Record<string, string>)[data.goalType]);
        for (const [key, label] of [["startAt", "بداية تحقيق الهدف"], ["endAt", "نهاية تحقيق الهدف"]])
          if (readable(data[key]) && Number.isFinite(Date.parse(data[key]))) text(label, riyadhTime(data[key]));
        text("معدّ الهدف", data.preparerName);
        text("المدير العام", data.generalManagerName);
        text("مسؤول التنفيذ", data.executionName ?? data.executionContact?.name);
        text("جوال مسؤول التنفيذ", data.executionContact?.phone);
        text("منصب مسؤول التنفيذ", data.executionContact?.position);
        number("نسخة محتوى الهدف", data.contentVersion, "");
        if (Number.isSafeInteger(data.targetPairs) && data.targetPairs >= 0)
          fields.push({ label: "كمية المبيعات المستهدفة", value: `${data.targetPairs} زوج · ${pairsText(data.targetPairs)}` });
        for (const [key, label] of [["targetSalesAmount", "قيمة المبيعات المستهدفة"], ["cashSalesAmount", "مبيعات نقدية مستهدفة"], ["creditSalesAmount", "مبيعات آجلة مستهدفة"], ["targetCollectionAmount", "مبلغ التحصيل المستهدف"], ["cashCollectionAmount", "تحصيل نقدي مستهدف"], ["transferCollectionAmount", "تحصيل تحويل مستهدف"]])
          number(label, data[key], "ريال");
        for (const [index, line] of (Array.isArray(data.lines) ? data.lines : []).entries()) {
          if (!line || typeof line !== "object") continue;
          text(`الصنف ${index + 1}`, line.name);
          text(`نوع الصنف ${index + 1}`, line.type);
          text(`مقاس الصنف ${index + 1}`, line.size);
          text(`لون الصنف ${index + 1}`, line.color);
          text(`رقم لون الصنف ${index + 1}`, line.kind === "custom" || data.goalType === "custom" ? "بدون رقم" : line.colorNumber);
          if (Number.isSafeInteger(line.pairs) && line.pairs >= 0)
            fields.push({ label: `كمية الصنف ${index + 1}`, value: `${line.pairs} زوج · ${pairsText(line.pairs)}` });
        }
      }
      for (const [field, label] of [
        ["notes", "الملاحظات"],
        ["actions", "الإجراءات المتخذة"],
        ["reason", "السبب"],
        ["receiptNotes", "ملاحظات الاستلام"],
        ["returnReason", "سبب الإعادة"],
        ["returnNotes", "ملاحظات الإعادة"],
        ["resolutionNotes", "بيان المعالجة"],
        ["generalApprovalNotes", "رأي المدير العام في الهدف"],
        ["disputeNotes", "ملاحظات اعتراض التسويق"],
        ["correctionReason", "سبب تعديل الهدف"],
        ["filingReason", "سبب الحفظ دون تنفيذ"],
        ["instructions", "تعليمات التنفيذ"],
      ])
        text(label, data[field]);
      if (event.action === "stage.deliver")
        text("سبب التالف", data.damageReason);
      if (event.action === "order.approve")
        text("ملاحظات التعميد", data.approvalNotes);
      if (event.action === "order.reject") {
        text("سبب رفض التسويق والمبيعات", data.approvalReturnReason);
        text("ملاحظات رفض التسويق", data.approvalReturnNotes);
      }
      text(
        "سبب الإجراء الإداري",
        data.orderCascadeDeletion?.reason ?? data.adminLifecycle?.reason,
      );
      const signed = event.signature || data.signature;
      fields.push({
        label: "إصدار السجل عند الإجراء",
        value: String(event.version),
      });
      fields.push({
        label: "التوقيع",
        value: signed ? "موثق مع الإجراء" : "غير مسجل",
      });
      const files: HomeActivityEntry["files"] = [];
      const candidates = [
        ...(Array.isArray(data.attachments) ? data.attachments : []),
        ...(Array.isArray(data.receiptAttachments) ? data.receiptAttachments : []),
        ...(Array.isArray(data.transferAttachments) ? data.transferAttachments : []),
        ...Object.values(data.documents && typeof data.documents === "object" ? data.documents : {})
          .flatMap(value => Array.isArray(value) ? value : []),
      ];
      for (const file of candidates) {
        if (
          file &&
          privateFile(file.key) &&
          !files.some((existing) => existing.key === file.key)
        )
          files.push({
            key: file.key,
            name: readable(file.name) ? file.name : "مرفق",
          });
      }
      const executionKey =
        typeof data.image === "object" ? data.image?.key : data.image;
      if (
        privateFile(executionKey) &&
        !files.some((file) => file.key === executionKey)
      )
        files.push({ key: executionKey, name: "صورة المنتج" });
      if (data.orderMediaSnapshot?.version === 1) {
        for (const [field, name] of [
          ["image", "صورة أمر الإنتاج الأصلية"],
          ["document", "مرفق أمر الإنتاج الأصلي"],
        ]) {
          const file = data.orderMediaSnapshot[field];
          if (
            file &&
            privateFile(file.key) &&
            !files.some((existing) => existing.key === file.key)
          )
            files.push({
              key: file.key,
              name: readable(file.name) ? `${name} — ${file.name}` : name,
            });
        }
      }
      return {
        event,
        record,
        title:
          data.approvalWorkflowVersion === 1 &&
          ["order.submit", "order.send"].includes(event.action)
            ? "إرسال أمر الإنتاج إلى التسويق والمبيعات للتعميد"
            : event.action === "sales.deliver" && data.commercialWorkflowVersion === 2
              ? "تسليم المستودع الفعلي دون إنشاء فاتورة مالية"
              : event.action === "goal.save" && data.goalWorkflowVersion === 2
                ? "إعداد الهدف الشهري وإرساله للمدير العام"
              : event.action === "sales.approve" && data.commercialWorkflowVersion === 2
                ? "اعتماد طلب العميل وإعادته للمندوب للإرسال"
            : (ACTION_NAMES[event.action] ?? "إجراء موثق على السجل"),
        reference: record.reference,
        fields,
        files,
        ...(isOrderSignatureImage(signed) ? { signature: signed } : {}),
      };
    });
}
