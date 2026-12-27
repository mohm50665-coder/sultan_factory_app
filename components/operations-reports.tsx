import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, Image, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpCommand, OpSnapshot } from "../shared/operations-model";
import {
  ADMIN_LIFECYCLE_ACTION_NAMES,
  MATERIALS_ACTION_NAMES,
  buildMaterialsRequestHistory,
  materialsWorkflowValues,
  materialsLineValues,
  isOrderSignatureImage,
  orderTimelineProductValues,
  adminLifecycleEventValues,
  adminLifecycleRecordValues,
  productionExecutionValues,
} from "../shared/operations-order-timeline";
import { openOperationsFile } from "../lib/operations-client";
import {
  ProductImage,
  orderPrintHtml,
  resolveExecutionPrintImage,
} from "./operations-production/common";
import {
  buildOperationsReport,
  operationsPeriod,
  renderOperationsReportHtml,
  type OperationsReport,
  type ReportFilters,
  type ReportPeriod,
  type ReportSection,
  type ReportDetail,
  type ReportSource,
  type GoalProgressMetric,
  type GoalProgress,
} from "../shared/operations-reports";
import {
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Row,
  Select,
  palette,
  printHtml,
  printRecords,
} from "./operations-ui";

export interface OperationsReportsPanelProps {
  snapshot: OpSnapshot;
  run: (c: OpCommand) => Promise<any>;
  busy: boolean;
}
const numeric = (value: number) =>
  new Intl.NumberFormat("ar-SA", { maximumFractionDigits: 2 }).format(value);
const display = (value: string | number | null | undefined) =>
  value == null
    ? "غير محسوب / غير مسجل"
    : typeof value === "number"
      ? numeric(value)
      : value || "—";
const detailDisplay = (value: string | number | null | undefined) =>
  typeof value === "number"
    ? new Intl.NumberFormat("ar-SA", { maximumFractionDigits: 6 }).format(value)
    : display(value);
const reportValueTone = (label: string, value: unknown) =>
  !["الحالة", "حالة الهدر"].includes(label) || typeof value !== "string"
    ? undefined
    : value.includes("تجاوز 5%")
      ? { color: "#B3261E" }
      : value.includes("يساوي 5%")
        ? { color: "#986600" }
        : value.includes("أقل من 5%")
          ? { color: "#18733E" }
          : undefined;
const kindNames: Record<string, string> = {
  production_order: "أمر إنتاج",
  yarn_request: "طلب خيوط الإنتاج والمواد الخام",
  purchase_request: "طلب شراء",
  batch: "دفعة إنتاج",
  stage: "مرحلة تصنيع",
  sales_order: "طلب عميل",
  sales_dispatch: "صرف مبيعات فعلي — ليس فاتورة",
  customer: "عميل مسجل",
  stock_entry: "إدخال مخزون فعلي",
  invoice: "فاتورة",
  collection: "تحصيل",
  return: "مرتجع",
  goal: "هدف شهري",
  machine: "ماكينة",
  shift: "وردية",
  label: "ملصق",
  movement: "حركة مخزون",
  correction: "تصحيح موثق",
};
const actionNames: Record<string, string> = {
  ...ADMIN_LIFECYCLE_ACTION_NAMES,
  ...MATERIALS_ACTION_NAMES,
  "order.save": "حفظ أمر الإنتاج",
  "order.send": "إرسال أمر الإنتاج",

  "batch.start": "بدء الإنتاج",
  "batch.finish": "إنهاء الإنتاج",
  "batch.send": "إرسال للروسو",
  "stage.receive": "استلام مرحلة",
  "stage.deliver": "تسليم مرحلة",
  "stock.transfer": "تحويل إلى المخزون",
  "sales.save": "حفظ طلب العميل",
  "sales.send": "إرسال طلب العميل",
  "sales.approve": "اعتماد طلب العميل",
  "sales.reject": "رفض طلب العميل",
  "sales.deliver": "صرف فعلي (المسار القديم يشمل الفوترة)",
  "sales.sendWarehouse": "إرسال صريح للمستودع بعد الاعتماد",
  "sales.file": "أرشفة طلب مرفوض دون أثر",
  "invoice.save": "إصدار فاتورة فعلية مستقلة",
  "customer.save": "حفظ عميل مسجل",
  "stock.receive": "استلام مخزون فعلي",
  "sales.toProduction": "طلب إنتاج للنقص",
  "collection.save": "حفظ التحصيل",
  "return.save": "حفظ المرتجع",
  "return.send": "إرسال المرتجع",
  "return.receive": "استلام المرتجع",
  "return.reject": "رفض المرتجع",
  "goal.save": "إعداد الهدف الشهري وإرساله للمدير العام",
  "goal.approve": "اعتماد المدير العام للهدف الشهري",
  "goal.receive": "استلام مسؤول التنفيذ والحفظ النهائي",
  "goal.return": "إعادة الهدف إلى المعدّ بالملاحظات",
  "goal.dispute": "اعتراض مدير التسويق والمبيعات ورفعه للحسم",
  "goal.resolve": "حسم المدير العام للاعتراض",
  "goal.signManager": "توقيع المدير للهدف السابق",
  "label.create": "إنشاء ملصق",
  "label.print": "طباعة ملصق",
  "machine.save": "حفظ ماكينة",
  "shift.save": "حفظ وردية",
  "record.correct": "تصحيح بإلغاء / استبدال موثق",
};
const fieldNames: Record<string, string> = {
  name: "المنتج / الاسم",
  size: "المقاس",
  color: "اسم اللون",
  colorNumber: "رقم اللون",
  type: "نوع المنتج",
  firstPairs: "أول (زوج)",
  secondPairs: "ثانٍ (زوج)",
  pairs: "الأزواج",
  deliveredFirstPairs: "المسلم أول (زوج)",
  deliveredSecondPairs: "المسلم ثانٍ (زوج)",
  damagedPairs: "التالف (زوج)",
  convertedPairs: "المحول لثانٍ (زوج)",
  remainingFirstPairs: "المتبقي أول (زوج)",
  remainingSecondPairs: "المتبقي ثانٍ (زوج)",
  amount: "المبلغ (ريال)",
  invoiceNumber: "رقم الفاتورة",
  invoiceDate: "تاريخ الفاتورة",
  barcode: "الباركود",
  startedAt: "بدء الإنتاج",
  endedAt: "إنهاء الإنتاج",
  receivedAt: "الاستلام",
  deliveredAt: "التسليم",
  savedAt: "حفظ التحصيل",
  wasteGrams: "الهدر (جم)",
  needles: "إبر تالفة أثناء الإنتاج",
  needlesUsed: "عدد الإبر المستخدمة في الإنتاج",
  yarnUsedGrams: "الخيوط المستخدمة (جم)",
  target: "المستهدف",
  startDate: "بداية الهدف",
  endDate: "نهاية الهدف",
  startAt: "بداية الهدف — التاريخ والوقت بتوقيت الرياض",
  endAt: "نهاية الهدف — التاريخ والوقت بتوقيت الرياض",
  goalType: "نوع الهدف الشهري",
  goalWorkflowVersion: "إصدار دورة الهدف",
  contentVersion: "إصدار محتوى الهدف",
  preparerId: "معرّف المعدّ الفعلي",
  generalManagerId: "معرّف المدير العام المعين",
  executorId: "معرّف مسؤول التنفيذ",
  executionName: "اسم مسؤول التنفيذ",
  targetPairs: "كمية المبيعات المستهدفة (زوج)",
  targetSalesAmount: "قيمة المبيعات المستهدفة (ريال)",
  cashSalesAmount: "مستهدف المبيعات المدفوعة فورًا (نقدي / تحويل) — ريال",
  creditSalesAmount: "مستهدف المبيعات الآجلة (ريال)",
  targetCollectionAmount: "إجمالي التحصيل المستهدف (ريال)",
  cashCollectionAmount: "التحصيل النقدي المستهدف (ريال)",
  transferCollectionAmount: "التحصيل بالتحويل المستهدف (ريال)",
  generalApprovedAt: "وقت اعتماد المدير العام",
  generalApprovedContentVersion: "نسخة المحتوى المعتمدة من المدير العام",
  receiptContentVersion: "نسخة المحتوى المستلمة للتنفيذ",
  finalSavedAt: "وقت الحفظ النهائي بعد الاستلام",
  returnNotes: "ملاحظات الإعادة إلى المعدّ",
  disputeNotes: "ملاحظات الاعتراض",
  resolutionNotes: "توجيهات الحسم",
  resolutionDecision: "قرار الحسم",
  receivedGrams: "الخيوط المستلمة (جم)",
  issuedAt: "الصرف",
  originalId: "معرّف المستند الأصلي",
  originalKind: "نوع المستند الأصلي",
  originalVersion: "إصدار المستند الأصلي",
  mode: "طريقة التصحيح",
  reason: "السبب المسجل",
  correctedAt: "وقت التصحيح",
  correctedBy: "منفذ التصحيح",
  replacementId: "معرّف المستند البديل",
};
const goalTimestampFields = new Set(["startAt", "endAt", "generalApprovedAt", "receivedAt", "finalSavedAt"]);
const sourceFieldDisplay = (key: string, value: unknown, kind?: string): string => {
  if (kind === "goal" && goalTimestampFields.has(key) && typeof value === "string" && value.includes("T") && Number.isFinite(Date.parse(value)))
    return new Intl.DateTimeFormat("ar-SA", { timeZone: "Asia/Riyadh", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(value)) + " — بتوقيت الرياض";
  if (key === "goalType") return ({ production: "إنتاج", custom: "تصنيع خاص", sales: "مبيعات", collection: "تحصيل" } as Record<string, string>)[String(value)] ?? "نوع غير مسجل";
  if (key === "resolutionDecision") return value === "execute" ? "إرسال للتنفيذ ثم الاستلام" : value === "revise" ? "إعادة للمعالجة" : "غير مسجل";
  return String(value);
};
const movementNames: Record<string, string> = {
  in: "وارد",
  sale: "مبيعات",
  return: "مرتجع",
  correction_in: "تصحيح وارد (تعويض)",
  correction_out: "تصحيح صادر (تعويض)",
};
async function printReport(report: OperationsReport, sectionId?: string) {
  const authorizedImages = new Map<string, string>();
  try {
    if (!sectionId || sectionId === "production") {
      for (const row of report.sections.find(
        (section) => section.id === "production",
      )?.rows ?? []) {
        const image = row.image;
        if (
          !image ||
          authorizedImages.has(image) ||
          !/^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp)$/i.test(
            image,
          )
        )
          continue;
        const resolved = await openOperationsFile(image);
        if (!/^https?:\/\//.test(resolved))
          throw new Error("رابط صورة المنتج الخاصة غير صالح");
        authorizedImages.set(image, resolved);
      }
    }
  } catch {
    // A denied image must not prevent printing the text/signature audit or gain a free URL.
    authorizedImages.clear();
  }
  await printHtml(
    renderOperationsReportHtml(report, sectionId, authorizedImages),
  );
}
function dateNow(snapshot: OpSnapshot) {
  const date = new Date(snapshot.serverTime);
  return Number.isFinite(date.getTime()) ? date : new Date();
}

function PeriodControls({
  snapshot,
  period,
  dates,
  filters,
  onPeriod,
  onDate,
  onFilter,
}: {
  snapshot: OpSnapshot;
  period: ReportPeriod;
  dates: { from: string; to: string };
  filters: ReportFilters;
  onPeriod: (p: ReportPeriod) => void;
  onDate: (key: "from" | "to", value: string) => void;
  onFilter: (f: ReportFilters) => void;
}) {
  return (
    <Card title="الفترة والفلاتر المشتركة">
      <Row>
        {(
          [
            ["daily", "يوم"],
            ["weekly", "أسبوع (٧ أيام)"],
            ["monthly", "شهر"],
            ["custom", "من إلى"],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            title={label}
            secondary={period !== value}
            onPress={() => onPeriod(value)}
          />
        ))}
      </Row>
      <Row>
        <Field
          label="من تاريخ — الرياض"
          type="date"
          value={dates.from}
          onChange={(value) => onDate("from", value)}
        />
        <Field
          label="إلى تاريخ — الرياض"
          type="date"
          value={dates.to}
          onChange={(value) => onDate("to", value)}
        />
      </Row>
      <Row>
        <Select
          label="الماكينة"
          value={filters.machineId ?? ""}
          onChange={(machineId) =>
            onFilter({ ...filters, machineId: machineId || undefined })
          }
          options={[
            { label: "جميع المكائن", value: "" },
            ...snapshot.records
              .filter(
                (r) =>
                  r.kind === "machine" &&
                  r.data.adminLifecycle?.state !== "deleted",
              )
              .map((r) => ({
                label: String(r.data.name || r.reference),
                value: r.id,
              })),
          ]}
        />
        <Select
          label="الوردية"
          value={filters.shiftId ?? ""}
          onChange={(shiftId) =>
            onFilter({ ...filters, shiftId: shiftId || undefined })
          }
          options={[
            { label: "جميع الورديات", value: "" },
            ...snapshot.records
              .filter(
                (r) =>
                  r.kind === "shift" &&
                  r.data.adminLifecycle?.state !== "deleted",
              )
              .map((r) => ({
                label: String(r.data.name || r.reference),
                value: r.id,
              })),
          ]}
        />
        <Select
          label="حالة الماكينة في الفترة"
          value={filters.machineStatus ?? ""}
          onChange={(machineStatus) =>
            onFilter({ ...filters, machineStatus: machineStatus || undefined })
          }
          options={[
            { label: "جميع الحالات", value: "" },
            { label: "عملت — إنتاج أكبر من صفر", value: "worked" },
            { label: "لم تعمل — لا إنتاج مسجل", value: "idle" },
          ]}
        />
      </Row>
      <Text style={styles.muted}>
        اليوم بتوقيت الرياض، الأسبوع آخر ٧ أيام، الشهر من بدايته إلى اليوم. «من
        إلى» يشمل اليومين؛ الإنتاج بتاريخ الإنهاء وليس الإنشاء.
      </Text>
    </Card>
  );
}
function Sources({
  sources,
  open,
}: {
  sources: ReportSource[];
  open: (sources: ReportSource[]) => void;
}) {
  return sources.length ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="فتح سجلات المصدر"
      onPress={() => open(sources)}
      style={styles.sourceButton}
    >
      <Text style={styles.link}>
        المصادر ({sources.length}):{" "}
        {[...new Set(sources.map((s) => s.reference))].join("، ")}
      </Text>
    </Pressable>
  ) : (
    <Text style={styles.muted}>لا تفاصيل مصدر مسجلة أو مخوّلة للعرض.</Text>
  );
}
function ReportDetailView({
  detail,
  open,
  depth = 0,
}: {
  detail: ReportDetail;
  open: (sources: ReportSource[]) => void;
  depth?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.listItem}>
      <Text style={styles.heading}>{detail.title}</Text>
      {Object.entries(detail.values).map(([label, value]) => (
        <Text key={label} style={[styles.text, reportValueTone(label, value)]}>
          {label}: {detailDisplay(value)}
        </Text>
      ))}
      <Sources sources={detail.sources} open={open} />
      {detail.children?.length ? (
        <>
          <Button
            title={
              expanded
                ? "إخفاء التفاصيل"
                : depth === 0
                  ? `عرض التشغيلات والمنتجات والخيوط (${detail.children.length})`
                  : depth === 1
                    ? `عرض تفاصيل المنتجات (${detail.children.length})`
                    : `عرض مكونات الخيوط (${detail.children.length})`
            }
            secondary
            onPress={() => setExpanded((value) => !value)}
          />
          {expanded
            ? detail.children.map((child) => (
                <ReportDetailView
                  key={child.id}
                  detail={child}
                  open={open}
                  depth={depth + 1}
                />
              ))
            : null}
        </>
      ) : null}
    </View>
  );
}
function SectionView({
  section,
  report,
  busy,
  open,
}: {
  section: ReportSection;
  report: OperationsReport;
  busy: boolean;
  open: (sources: ReportSource[]) => void;
}) {
  const { width } = useWindowDimensions();
  return (
    <Card title={`${section.title} — ${section.rows.length} صف`}>
      <Row>
        <Button
          title={`طباعة ${section.title}`}
          icon="print"
          secondary
          disabled={busy}
          onPress={() => void printReport(report, section.id)}
        />
      </Row>
      {!section.rows.length ? (
        <Empty text="لا نشاط مسجل في الفترة والفلاتر المختارة." />
      ) : width < 700 ? (
        <View style={styles.stack}>
          {section.rows.map((r) => (
            <View key={r.id} style={styles.listItem}>
              {section.columns
                .filter((c) => r.values[c] != null && r.values[c] !== "")
                .map((c) => (
                  <Text
                    key={c}
                    style={[styles.text, reportValueTone(c, r.values[c])]}
                  >
                    {c}: {display(r.values[c])}
                  </Text>
                ))}
              <Sources sources={r.sources} open={open} />
              {r.image ? <ProductImage value={r.image} /> : null}
            </View>
          ))}
        </View>
      ) : (
        <ScrollView horizontal>
          <View>
            <View style={styles.tableRow}>
              {section.columns.map((c) => (
                <Text key={c} style={[styles.cell, styles.headerCell]}>
                  {c}
                </Text>
              ))}
              <Text style={[styles.cell, styles.headerCell]}>مراجع المصدر</Text>
            </View>
            {section.rows.map((r) => (
              <View key={r.id} style={styles.tableRow}>
                {section.columns.map((c) => (
                  <Text key={c} style={styles.cell}>
                    {display(r.values[c])}
                  </Text>
                ))}
                <View style={styles.sourceCell}>
                  <Sources sources={r.sources} open={open} />
                  {r.image ? <ProductImage value={r.image} /> : null}
                </View>
              </View>
            ))}
          </View>
        </ScrollView>
      )}
      {Object.keys(section.totals).length ? (
        <Text style={styles.total}>
          الإجماليات:{" "}
          {Object.entries(section.totals)
            .map(([label, value]) => `${label}: ${display(value)}`)
            .join(" | ")}
        </Text>
      ) : null}
      {section.details?.length ? (
        <View style={styles.stack}>
          <Text style={styles.heading}>{section.id === "plansQuality" ? "تفاصيل الأهداف الشهرية" : "ملخص كل ماكينة وتفاصيل التشغيل"}</Text>
          <Text style={styles.muted}>
            افتح تشغيلات الماكينة ثم المنتج لرؤية مكونات الخيوط. النواقص تظهر
            صراحة؛ المدة من الوقت المسجل وليست قياس حركة لحظيًا، واتحاد المدة
            داخل الفترة دون تكرار التداخل. الطباعة تشمل جميع التفاصيل حتى لو
            كانت مغلقة على الشاشة.
          </Text>
          {section.details.map((detail) => (
            <ReportDetailView
              key={`${report.from}:${report.to}:${JSON.stringify(report.filters)}:${detail.id}`}
              detail={detail}
              open={open}
            />
          ))}
        </View>
      ) : null}
    </Card>
  );
}
function SourceModal({
  snapshot,
  sources,
  close,
}: {
  snapshot: OpSnapshot;
  sources: ReportSource[] | null;
  close: () => void;
}) {
  if (sources === null) return null;
  const selected = sources.map((s, i) => {
    const record = snapshot.records.find((r) => r.id === s.recordId);
    const event = record
      ? snapshot.events.find(
          (e) =>
            e.id === s.eventId &&
            e.recordId === record.id &&
            e.recordKind === record.kind,
        )
      : undefined;
    const material =
      record && ["yarn_request", "purchase_request"].includes(record.kind)
        ? buildMaterialsRequestHistory(snapshot, { requestId: record.id }).find(
            (entry) => entry.eventId === event?.id,
          )
        : undefined;
    const data = event?.snapshot ?? record?.data;
    const materialValues =
      record &&
      data &&
      ["yarn_request", "purchase_request"].includes(record.kind)
        ? {
            ...orderTimelineProductValues(data),
            ...(material?.values ??
              materialsWorkflowValues(
                data,
                record.kind === "purchase_request"
                  ? "purchase.prepare"
                  : event?.action,
                snapshot.serverTime,
              )),
            ...Object.fromEntries(
              (
                [
                  ["lines", "threads"],
                  ["materials", "materials"],
                ] as const
              ).flatMap(([field, section]) =>
                event?.action !== "yarn.consume" && Array.isArray(data[field])
                  ? data[field].map((line: any, index: number) => {
                      const fact = material?.lines.find(
                        (saved) =>
                          saved.section === section && saved.index === index,
                      );
                      return [
                        `${section === "threads" ? "خيط" : "مادة خام"} ${index + 1}`,
                        Object.entries({
                          ...materialsLineValues(
                            record.kind === "purchase_request"
                              ? {
                                  ...line,
                                  grams: line.missingGrams ?? line.grams,
                                  quantity:
                                    line.missingQuantity ?? line.quantity,
                                  issuedGrams: undefined,
                                  receivedGrams: undefined,
                                  issuedQuantity: undefined,
                                  receivedQuantity: undefined,
                                }
                              : line,
                            section,
                          ),
                          ...(fact
                            ? {
                                "صرف الجولة": fact.issueDelta,
                                "استلام الجولة": fact.receiveDelta,
                              }
                            : {}),
                        })
                          .filter(([, value]) => value != null)
                          .map(([label, value]) => `${label}: ${value}`)
                          .join(" · "),
                      ];
                    })
                  : [],
              ),
            ),
          }
        : {};

    const movement = snapshot.movements.find((m) => m.id === s.movementId);
    return { s, record, event, movement, materialValues, i };
  });
  const printable = selected.map(
    ({ s, record, event, movement, materialValues }) => ({
      ...materialValues,
      المرجع: s.reference,
      "نوع المستند": kindNames[s.kind] ?? "مستند تشغيل",
      "تاريخ المصدر": s.date,
      الحدث: event ? (actionNames[event.action] ?? "إجراء تشغيل") : "—",
      "معرّف الحدث": s.eventId ?? "",
      "معرّف الحركة": s.movementId ?? "",
      "الموقّع / المنفذ":
        event?.actorName ??
        snapshot.staff.find((a) => a.id === s.actorId)?.name ??
        s.actorId ??
        "",
      الإصدار: s.version ?? record?.version,
      المبلغ: event?.snapshot.amount ?? record?.data.amount ?? "",
      الأزواج:
        movement?.pairs ?? event?.snapshot.pairs ?? record?.data.pairs ?? "",
      التوقيع: s.signature ? "موثق" : "غير مسجل",
      ...(record?.kind === "batch"
        ? {
            ...orderTimelineProductValues(event?.snapshot ?? record.data),
            ...productionExecutionValues(event?.snapshot ?? record.data),
            "أول (زوج)": (event?.snapshot ?? record.data).firstPairs ?? null,
            "ثانٍ (زوج)": (event?.snapshot ?? record.data).secondPairs ?? null,
          }
        : {}),
      ...(record ? adminLifecycleRecordValues(record) : {}),
      ...(event ? adminLifecycleEventValues(event) : {}),
      "تفاصيل التصحيح":
        record?.kind === "correction"
          ? `${record.data.mode === "replace" ? "استبدال" : "إلغاء"} • الأصل ${record.data.originalId ?? ""} • السبب ${record.data.reason ?? ""}`
          : "",
      "الأثر المالي للتصحيح":
        record?.kind === "correction" &&
        Array.isArray(record.data.financialEffects)
          ? record.data.financialEffects
              .map(
                (effect: any) =>
                  `${effect.account === "sales" ? "مفوتر" : effect.account === "returns" ? "مرتجع" : "تحصيل"}: ${display(effect.amount)} ريال`,
              )
              .join(" | ")
          : "",
    }),
  );
  const printSources = async () => {
    if (!selected.some(({ record }) => record?.kind === "batch"))
      return printRecords(
        "سجلات المصدر — تواريخ الأعمال موضحة لكل سجل",
        printable,
      );
    const images = await Promise.all(
      selected.map(({ record, event }) =>
        record?.kind === "batch"
          ? resolveExecutionPrintImage((event?.snapshot ?? record.data).image)
          : Promise.resolve(undefined),
      ),
    );
    return printHtml(
      orderPrintHtml(
        "سجلات المصدر — تواريخ الأعمال موضحة لكل سجل",
        printable,
        selected.map(({ event }) => event?.signature),
        images,
      ),
    );
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={close}>
      <View style={styles.overlay}>
        <View style={styles.modal}>
          <Row>
            <Text style={styles.heading}>سجلات المصدر الفعلية</Text>
            <Button title="إغلاق" secondary onPress={close} />
            <Button
              title="طباعة المصادر المفتوحة"
              secondary
              onPress={() => void printSources()}
            />
          </Row>
          <ScrollView contentContainerStyle={styles.stack}>
            {!selected.length ? (
              <Empty text="لا سجلات مصدر لهذا المؤشر في الفترة والفلاتر المختارة." />
            ) : (
              selected.map(
                ({ s, record, event, movement, materialValues, i }) => (
                  <View
                    key={`${s.recordId}:${s.eventId}:${s.movementId}:${i}`}
                    style={styles.listItem}
                  >
                    <Text style={styles.heading}>
                      {s.reference} — {kindNames[s.kind] ?? "مستند تشغيل"}
                    </Text>
                    <Text style={styles.text}>
                      معرّف السجل: {s.recordId || "محجوب بالصلاحيات"} • تاريخ
                      العمل: {s.date}
                    </Text>
                    <Text style={styles.text}>
                      الإصدار: {s.version ?? record?.version ?? "غير مسجل"} •
                      المسؤول:{" "}
                      {event?.actorName ??
                        snapshot.staff.find((a) => a.id === s.actorId)?.name ??
                        s.actorId ??
                        "غير مسجل"}{" "}
                      • التوقيع: {s.signature ? "موثق في الحدث" : "غير مسجل"}
                    </Text>
                    {event ? (
                      <Text style={styles.text}>
                        الحدث: {actionNames[event.action] ?? "إجراء تشغيل"} •{" "}
                        {event.id} • وقت الخادم: {event.at}
                      </Text>
                    ) : null}
                    {Object.entries({
                      ...(record ? adminLifecycleRecordValues(record) : {}),
                      ...(event ? adminLifecycleEventValues(event) : {}),
                    })
                      .filter(([, value]) => value != null)
                      .map(([label, value]) => (
                        <Text key={label} style={styles.text}>
                          {label}: {value}
                        </Text>
                      ))}
                    {record ? (
                      <Text style={styles.muted}>
                        وقت الإنشاء: {record.createdAt} — لا يستخدم بدل تاريخ
                        الإنتاج أو الفاتورة.
                      </Text>
                    ) : (
                      <Notice text="تفاصيل المستند غير متاحة ضمن الصلاحيات؛ مرجع الحركة المسموح فقط ظاهر." />
                    )}
                    {Object.entries(materialValues)
                      .filter(([, value]) => value != null)
                      .map(([label, value]) => (
                        <Text key={label} style={styles.text}>
                          {label}: {value}
                        </Text>
                      ))}
                    {record?.kind === "batch" ? (
                      <>
                        <Text style={styles.text}>
                          عدد الإبر المستخدمة في الإنتاج:{" "}
                          {display(
                            productionExecutionValues(
                              event?.snapshot ?? record.data,
                            )["عدد الإبر المستخدمة في الإنتاج"],
                          )}
                        </Text>
                        <ProductImage
                          value={(event?.snapshot ?? record.data).image}
                        />
                      </>
                    ) : null}
                    {Object.entries(fieldNames)
                      .filter(
                        ([k]) =>
                          (event?.snapshot ?? record?.data)?.[k] != null &&
                          k !== "needlesUsed" &&
                          !(
                            ["yarn_request", "purchase_request"].includes(
                              record?.kind ?? "",
                            ) &&
                            [
                              "receivedAt",
                              "issuedAt",
                              "receivedGrams",
                              "mode",
                              ...(event?.action === "yarn.consume"
                                ? ["receivedAt", "issuedAt"]
                                : []),
                            ].includes(k)
                          ),
                      )
                      .map(([k, label]) => (
                        <Text key={k} style={styles.text}>
                          {label}:{" "}
                          {sourceFieldDisplay(k, (event?.snapshot ?? record?.data)?.[k], record?.kind)}
                        </Text>
                      ))}
                    {record?.kind === "correction" &&
                    Array.isArray(record.data.financialEffects)
                      ? record.data.financialEffects.map(
                          (effect: any, index: number) => (
                            <Text key={`effect:${index}`} style={styles.text}>
                              دلتا التصحيح{" "}
                              {effect.account === "sales"
                                ? "المفوتر"
                                : effect.account === "returns"
                                  ? "المرتجع"
                                  : "التحصيل"}
                              : {display(effect.amount)} ريال • الأصل{" "}
                              {effect.originalRecordId}
                              {effect.replacementRecordId
                                ? ` • البديل ${effect.replacementRecordId}`
                                : ""}
                              {" — بتاريخ التصحيح، لا بديلًا عن تاريخ الأصل."}
                            </Text>
                          ),
                        )
                      : null}
                    {movement ? (
                      <Text style={styles.text}>
                        حركة {movement.id}:{" "}
                        {movementNames[movement.type] ?? "نوع حركة غير مدعوم"} —{" "}
                        {numeric(movement.pairs)} زوج • {movement.name} /{" "}
                        {movement.size} / {movement.color} • وقت الخادم:{" "}
                        {movement.at}
                      </Text>
                    ) : null}
                  </View>
                ),
              )
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
function GoalMetricCard({ metric, open }: { metric: GoalProgressMetric; open: (sources: ReportSource[]) => void }) {
  const quantity = (n: number) => metric.unit === "زوج" ? `${numeric(n)} زوج (${numeric(Math.floor(Math.abs(n) / 12))} درزن و${numeric(Math.abs(n) % 12)} زوج${n < 0 ? " — سالب" : ""})` : `${numeric(n)} ${metric.unit}`;
  return <View style={styles.metric}>
    <Text style={styles.heading}>{metric.label}</Text>
    <Text style={styles.text}>المستهدف: {quantity(metric.target)}</Text>
    <Text style={styles.text}>المتحقق الفعلي: {quantity(metric.achieved)}</Text>
    <Text style={styles.text}>المتبقي: {quantity(metric.remaining)}</Text>
    <Text style={styles.text}>الفرق (المتحقق − المستهدف): {quantity(metric.difference)}</Text>
    <Text style={styles.text}>التجاوز: {quantity(metric.excess)} • نسبة التجاوز: {display(metric.excessPercent)}%</Text>
    <Text style={styles.heading}>التحقيق: {display(metric.percent)}% — دون قص ما فوق ١٠٠٪</Text>
    <Sources sources={metric.sources} open={open} />
  </View>;
}
function GoalMetricsView({ progress, open }: { progress: GoalProgress; open: (sources: ReportSource[]) => void }) {
  return <View style={styles.stack}>
    <Row>{progress.metrics?.map(metric => <GoalMetricCard key={metric.key} metric={metric} open={open} />)}</Row>
    {progress.items?.map(item => <View key={item.id} style={styles.listItem}>
      <Text style={styles.text}>{item.name} • {item.kind === "custom" ? "تصنيع خاص مجمل" : "منتج محفوظ"} • {item.type} • {item.size} • {item.color} • {item.colorNumber || "بدون رقم"}</Text>
      <GoalMetricCard metric={item} open={open} />
    </View>)}
    {progress.notes.map((note, index) => <Text key={index} style={styles.muted}>{note}</Text>)}
  </View>;
}

function MetricCards({
  report,
  open,
}: {
  report: OperationsReport;
  open: (sources: ReportSource[]) => void;
}) {
  return (
    <Row>
      {report.metricCards.map((m) => (
        <Pressable
          key={m.id}
          accessibilityRole="button"
          accessibilityLabel={`فتح مصادر ${m.label}`}
          onPress={() => open(m.sources)}
          style={styles.metric}
        >
          <Text style={styles.muted}>{m.label}</Text>
          <Text style={styles.value}>
            {display(m.value)} {m.unit}
          </Text>
          {m.id === "productionPairs" ? (
            <Text style={styles.text}>
              {numeric(report.metrics.dozens)} درزن و
              {numeric(report.metrics.remainderPairs)} زوج
            </Text>
          ) : null}
          <Text style={styles.link}>عرض السجلات ({m.sources.length})</Text>
        </Pressable>
      ))}
    </Row>
  );
}
function Summary({
  report,
  busy,
}: {
  report: OperationsReport;
  busy: boolean;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const scope = JSON.stringify({
    from: report.from,
    to: report.to,
    filters: report.filters,
    metrics: report.metrics,
  });
  useEffect(() => {
    request.current++;
    setText("");
    setError("");
    setPending(false);
  }, [scope]);
  const summarize = async () => {
    const id = ++request.current;
    setPending(true);
    setText("");
    setError("");
    try {
      const client = await import("../lib/operations-client");
      if (typeof client.requestOperationsSummary !== "function")
        throw new Error("خدمة الملخص الذكي غير متاحة.");
      const prompt =
        "لخص النتائج والتنبيهات المسجلة والإجراء المقترح من التقرير الخادمي للفترة والفلاتر المختارة. اذكر الفترة ومراجع المصادر. لا تخترع أسبابًا أو مقارنات أو نسبًا؛ غير المحسوب ليس صفرًا، وعدم النشاط ليس فشل خدمة.";
      const response = await client.requestOperationsSummary({
        from: report.from,
        to: report.to,
        prompt,
        filters: report.filters,
      });
      if (!response?.text?.trim())
        throw new Error("لم تعد الخدمة ملخصًا؛ لا يوجد بديل تخميني.");
      if (id === request.current) setText(response.text);
    } catch (e: any) {
      if (id === request.current)
        setError(
          e?.message || "تعذر الاتصال بخدمة الملخص الذكي. لم يُنشأ ملخص بديل.",
        );
    } finally {
      if (id === request.current) setPending(false);
    }
  };
  return (
    <Card title="ملخص ذكي من الأرقام الموثقة">
      <Notice text="الملخص خدمة اختيارية وليست مصدر الأرقام. لا تُستنتج أسباب غير مسجلة، ويتغير الملخص عند تغيير الفترة أو الفلاتر." />
      <Button
        title={
          pending ? "جارٍ طلب الملخص…" : "طلب ملخص للفترة والفلاتر الحالية"
        }
        disabled={busy || pending}
        onPress={summarize}
      />
      {error ? <Notice tone="error" text={error} /> : null}
      {text ? (
        <Text style={styles.text}>{text}</Text>
      ) : (
        <Text style={styles.muted}>
          لم يُطلب ملخص لهذه الفترة بعد؛ لا نص تخميني.
        </Text>
      )}
    </Card>
  );
}
function ReportsWorkspace({
  snapshot,
  busy,
  kpis,
}: OperationsReportsPanelProps & { kpis: boolean }) {
  const [period, setPeriod] = useState<ReportPeriod>("daily");
  const [dates, setDates] = useState(() =>
    operationsPeriod("daily", dateNow(snapshot)),
  );
  const [filters, setFilters] = useState<ReportFilters>({});
  const [sources, setSources] = useState<ReportSource[] | null>(null);
  const [sectionId, setSectionId] = useState("");
  const computed = useMemo(() => {
    try {
      return {
        report: buildOperationsReport(snapshot, dates.from, dates.to, filters),
        error: "",
      };
    } catch (e: any) {
      return { report: null, error: e?.message || "تعذر بناء التقرير." };
    }
  }, [snapshot, dates.from, dates.to, filters]);
  const report = computed.report;
  const selectPeriod = (value: ReportPeriod) => {
    setPeriod(value);
    if (value !== "custom")
      setDates(operationsPeriod(value, dateNow(snapshot)));
    setSources(null);
  };
  const changeDates = (key: "from" | "to", value: string) => {
    setPeriod("custom");
    setDates((old) => ({ ...old, [key]: value }));
    setSources(null);
  };
  return (
    <View style={styles.stack}>
      <PeriodControls
        snapshot={snapshot}
        period={period}
        dates={dates}
        filters={filters}
        onPeriod={selectPeriod}
        onDate={changeDates}
        onFilter={(value) => {
          setFilters(value);
          setSources(null);
        }}
      />
      {computed.error ? <Notice text={computed.error} tone="error" /> : null}
      {report ? (
        <>
          <Card
            title={
              kpis
                ? "مؤشرات الأداء — اضغط الرقم لفتح المصدر"
                : "ملخص التقرير الشامل"
            }
          >
            <Text style={styles.text}>
              من {report.from} إلى {report.to} • {report.filterLabels.machine} •{" "}
              {report.filterLabels.shift} • {report.filterLabels.status}
            </Text>
            <MetricCards report={report} open={setSources} />
            <Button
              title="طباعة التقرير الشامل — جميع الصفوف والفلاتر"
              icon="print"
              disabled={busy}
              onPress={() => void printReport(report)}
            />
          </Card>
          {kpis ? (
            <Card title="تقدم الأهداف من مصادر الفترة المختارة">
              <Notice text="المتحقق من أحداث تقاطع فترة الهدف والاختيار. في الأهداف الجديدة يقارن بكامل المستهدف دون توزيع نسبي مع إظهار النقص والتجاوز. النسبة قد تزيد على ١٠٠٪ ولا تمنح إذنًا بتجاوز حصة أمر الإنتاج. تبقى سياسة النسبة للأهداف السابقة كما هي." />
              {report.sections
                .find((s) => s.id === "plansQuality")!
                .rows.filter(
                  (r) =>
                    !["جودة التشغيل", "تصحيح موثق", "بند هدف شهري", "إجراء هدف شهري"].includes(
                      String(r.values["النوع"]),
                    ),
                )
                .map((r) => (
                  <View key={r.id} style={styles.listItem}>
                    {Object.entries(r.values).filter(([label]) => !r.goalProgress || !label.includes(" — ") || ["وقت الإجراء — الرياض"].includes(label)).map(([label, value]) => (
                      <Text key={label} style={styles.text}>
                        {label}: {display(value)}
                      </Text>
                    ))}
                    {r.goalProgress?.metrics?.length ? <GoalMetricsView progress={r.goalProgress} open={setSources} /> : null}
                    <Sources sources={r.sources} open={setSources} />
                  </View>
                ))}
              {!report.sections
                .find((s) => s.id === "plansQuality")!
                .rows.some(
                  (r) =>
                    !["جودة التشغيل", "تصحيح موثق", "بند هدف شهري", "إجراء هدف شهري"].includes(
                      String(r.values["النوع"]),
                    ),
                ) ? (
                <Empty text="لا أهداف مسجلة تتقاطع مع الفترة والفلاتر." />
              ) : null}
            </Card>
          ) : null}
          <Select
            label="عرض تقرير الوحدة"
            value={sectionId}
            onChange={setSectionId}
            options={[
              { label: "التقرير الشامل — كل الوحدات والتقارير التجارية", value: "" },
              ...report.sections.map((s) => ({ label: s.title, value: s.id })),
            ]}
          />
          {report.sections
            .filter((s) => !sectionId || s.id === sectionId)
            .map((s) => (
              <SectionView
                key={s.id}
                section={s}
                report={report}
                busy={busy}
                open={setSources}
              />
            ))}
          <Card title="المستندات الموقعة ومراجع التتبع">
            <Sources sources={report.signedDocuments} open={setSources} />
            {report.signedDocuments.map((s) => (
              <Pressable
                key={`${s.eventId}:${s.movementId ?? ""}:${s.recordId}:${s.date}`}
                accessibilityRole="button"
                onPress={() => setSources([s])}
                style={styles.sourceButton}
              >
                <Text style={styles.link}>
                  {s.reference} • {s.date} •{" "}
                  {s.actorName ??
                    snapshot.staff.find((a) => a.id === s.actorId)?.name ??
                    s.actorId}{" "}
                  • الإصدار {s.version} • الحدث {s.eventId}
                  {ADMIN_LIFECYCLE_ACTION_NAMES[s.action ?? ""]
                    ? ` • ${ADMIN_LIFECYCLE_ACTION_NAMES[s.action!]} • ${s.at} • السبب: ${s.reason || "غير مسجل"}${s.notes ? ` • الملاحظات: ${s.notes}` : ""} • التوقيع: ${s.signature ? "موثق" : "غير مسجل"}`
                    : ""}
                </Text>
              </Pressable>
            ))}
          </Card>
          <Card title="أسس الأرقام وحدود المصدر">
            {report.notes.map((n) => (
              <Text key={n} style={styles.muted}>
                {n}
              </Text>
            ))}
          </Card>
          <Summary report={report} busy={busy} />
        </>
      ) : null}
      <SourceModal
        snapshot={snapshot}
        sources={sources}
        close={() => setSources(null)}
      />
    </View>
  );
}
export function ReportsPanel(props: OperationsReportsPanelProps) {
  return <ReportsWorkspace {...props} kpis={false} />;
}
export function KpisPanel(props: OperationsReportsPanelProps) {
  return <ReportsWorkspace {...props} kpis />;
}
const styles = StyleSheet.create({
  stack: { gap: 12 },
  text: {
    color: palette.text,
    fontSize: 13,
    lineHeight: 22,
    textAlign: "right",
  },
  muted: {
    color: palette.muted,
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
  },
  heading: {
    color: palette.primary,
    fontSize: 15,
    fontWeight: "700",
    textAlign: "right",
    flexShrink: 1,
  },
  metric: {
    flexBasis: 190,
    flexGrow: 1,
    minWidth: 150,
    padding: 12,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    backgroundColor: palette.background,
    gap: 5,
    minHeight: 110,
  },
  value: {
    color: palette.primary,
    fontSize: 21,
    fontWeight: "700",
    textAlign: "right",
  },
  link: {
    color: palette.primary,
    fontSize: 12,
    lineHeight: 20,
    textAlign: "right",
    textDecorationLine: "underline",
  },
  sourceButton: { minHeight: 44, justifyContent: "center", paddingVertical: 5 },
  listItem: {
    padding: 10,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 8,
    gap: 5,
  },
  tableRow: {
    flexDirection: "row",
    direction: "rtl",
    borderBottomWidth: 1,
    borderColor: palette.border,
  },
  cell: {
    width: 125,
    padding: 8,
    fontSize: 12,
    color: palette.text,
    textAlign: "right",
    lineHeight: 20,
    borderLeftWidth: 1,
    borderColor: palette.border,
  },
  headerCell: { backgroundColor: palette.background, fontWeight: "700" },
  sourceCell: { width: 190, padding: 5 },
  total: {
    color: palette.primary,
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
    lineHeight: 22,
  },
  overlay: {
    flex: 1,
    backgroundColor: "#0008",
    justifyContent: "center",
    alignItems: "center",
    padding: 16,
  },
  modal: {
    backgroundColor: palette.surface,
    padding: 16,
    borderRadius: 12,
    gap: 12,
    width: "100%",
    maxWidth: 880,
    maxHeight: "90%",
  },
});
