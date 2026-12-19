import React, { useEffect, useRef, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import type {
  OpCommand,
  OpData,
  OpRecord,
  OpSnapshot,
} from "../../shared/operations-model";
import {
  orderKindLabel,
  pairsText,
  riyadhTime,
  STAGE_NAMES,
} from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { orderReceiptParts } from "../../shared/operations-order-input";
import { orderTechnicalSpecifications } from "../../shared/operations-order-composition";
import {
  ADMIN_LIFECYCLE_ACTION_NAMES,
  adminLifecycleEventValues,
  adminLifecycleRecordValues,
  buildProductionOrderTimeline,
  buildMaterialsRequestHistory,
  MATERIALS_REQUEST_TERMS,
  materialsWorkflowValues,
  materialsLineValues,
  currentProductionOrderReceipt,
  isOrderSignatureImage,
  orderLifecycleStatusLabel,
  orderSignatureHtml,
  orderTimelineProductValues,
  productionExecutionValues,
} from "../../shared/operations-order-timeline";
import { operationDepartment } from "../../shared/operations-engine";
import { Button, Notice, Row, printHtml, printRecords } from "../operations-ui";
import { openOperationsFile } from "../../lib/operations-client";

export interface PanelProps {
  snapshot: OpSnapshot;
  /** Full authorized facts for read-only custody accounting, including disabled execution. */
  accountingSnapshot?: OpSnapshot;
  run: (command: OpCommand) => Promise<any>;
  busy: boolean;
}
export const styles = StyleSheet.create({
  panel: { gap: 12, width: "100%", minWidth: 0 },
  group: {
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: "#E0E7E2",
  },
  text: {
    textAlign: "right",
    writingDirection: "rtl",
    color: "#123D32",
    fontSize: 14,
    flexShrink: 1,
  },
  muted: {
    textAlign: "right",
    writingDirection: "rtl",
    color: "#66776E",
    fontSize: 12,
  },
  title: {
    textAlign: "right",
    writingDirection: "rtl",
    color: "#123D32",
    fontSize: 16,
    fontWeight: "700",
  },
  summary: {
    flexDirection: "row",
    direction: "rtl",
    flexWrap: "wrap",
    gap: 12,
  },
});
export const number = (value: unknown) =>
  Number.isFinite(Number(value)) ? Number(value) : 0;
export const integer = (value: unknown) =>
  Number.isSafeInteger(Number(value)) && Number(value) >= 0;
export const key = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
export function command(
  action: string,
  data: OpData,
  record?: OpRecord,
): OpCommand {
  return {
    key: key(),
    action,
    data,
    ...(record ? { id: record.id, version: record.version } : {}),
  };
}
export function useAction(run: PanelProps["run"], busy: boolean) {
  const locked = useRef(false);
  const repeated = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function perform(
    work: () => Promise<any>,
    success = "تم تنفيذ الإجراء؛ يُعرض السجل بعد تحديث الخادم.",
  ) {
    if (busy || locked.current) return false;
    locked.current = true;
    repeated.current = false;
    setPending(true);
    setError("");
    setMessage("");
    try {
      await work();
      setMessage(
        repeated.current
          ? "تم تنفيذه مسبقًا؛ لم تتكرر الحركة أو خصم العهدة."
          : success,
      );
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : String(cause || "تعذر تنفيذ الإجراء"),
      );
      return false;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return {
    disabled: busy || pending,
    perform,
    issue: async (action: string, data: OpData, record?: OpRecord) => {
      const result = await run(command(action, data, record));
      if (result?.idempotent === true) repeated.current = true;
      return result;
    },
    notices: (
      <>
        {error ? <Notice text={error} tone="error" /> : null}
        {message ? <Notice text={message} tone="success" /> : null}
      </>
    ),
  };
}
const aliases: Record<string, string[]> = {
  production: [
    "production",
    "الإنتاج",
    "قسم الإنتاج",
    "إدارة الإنتاج",
    "مدير الإنتاج",
  ],
  rosso: ["rosso", "الروسو", "روسو", "مرحلة الروسو"],
  qalb: ["qalb", "القلب", "قلب", "مرحلة القلب"],
  antislip: ["antislip", "anti-slip", "مانع الانزلاق", "مرحلة مانع الانزلاق"],
  kawiya: ["kawiya", "الكاوية", "كاوية", "مرحلة الكاوية"],
  inspection: ["inspection", "الفحص", "فحص", "مرحلة الفحص"],
  packing: ["packing", "التغليف", "التعبئة والتغليف", "مرحلة التغليف"],
  storage: [
    "storage",
    "warehouse",
    "warehouses",
    "التخزين",
    "المخازن",
    "المستودع",
    "المستودعات",
    "إدارة المستودعات",
  ],
};
const normalized = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, "ا");
export function stageStaff(snapshot: OpSnapshot, stage: string) {
  const names = (aliases[stage] ?? [stage]).map(normalized);
  return snapshot.staff.filter(
    (person) =>
      names.includes(normalized(person.department)) ||
      names.includes(normalized(person.position)),
  );
}
export function directorStaff(snapshot: OpSnapshot) {
  return snapshot.staff.filter(
    (person) =>
      person.role === "admin" ||
      (["manager", "supervisor"].includes(person.role) &&
        operationDepartment(person) === "production"),
  );
}
export function workerOptions(
  workers: OpSnapshot["staff"],
  placeholder = "اختر الموظف المستلم",
) {
  return [
    { label: placeholder, value: "" },
    ...workers.map((worker) => ({
      label: worker.name,
      value: String(worker.id),
    })),
  ];
}
export function time(value: unknown) {
  if (!value) return "—";
  try {
    return riyadhTime(String(value));
  } catch {
    return String(value);
  }
}
export function inputDate(value: unknown) {
  if (!value) return "";
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16);
  return new Date(date.getTime() + 3 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 16);
}
export function dueDate(value: string) {
  if (!value || !Number.isFinite(Date.parse(`${value}:00+03:00`)))
    throw new Error("أدخل تاريخًا ووقتًا صالحين للموعد بتوقيت الرياض");
  return new Date(`${value}:00+03:00`).toISOString();
}
export function requireText(value: unknown, label: string) {
  if (!String(value ?? "").trim()) throw new Error(`${label} مطلوب`);
}
export function requireSignature(value: unknown) {
  requireText(value, "التوقيع");
}
export function OrderEventSignature({ signature }: { signature?: string }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={styles.muted}>
        توقيع الحدث: {signature ? "موثق" : "غير مسجل"}
      </Text>
      {isOrderSignatureImage(signature) ? (
        <Image
          source={{ uri: signature }}
          accessibilityLabel="توقيع الحدث الموثق"
          style={{ width: 150, height: 70, alignSelf: "flex-end" }}
          resizeMode="contain"
        />
      ) : null}
    </View>
  );
}
export function ProductImage({ value }: { value?: string }) {
  const [uri, setUri] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setUri("");
    setError("");
  }, [value]);
  if (!value) return null;
  const open = async () => {
    setLoading(true);
    setError("");
    try {
      if (value.startsWith("private/operations/"))
        setUri(await openOperationsFile(value));
      else if (/^data:image\/(png|jpe?g|webp);base64,/.test(value))
        setUri(value);
      else
        throw new Error(
          "الصورة تحتاج مفتاح مرفق خاص معتمد؛ لا تُفتح مسارات تخزين خام",
        );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذر فتح الصورة الخاصة",
      );
    } finally {
      setLoading(false);
    }
  };
  return (
    <View style={{ gap: 6 }}>
      <Button
        title={uri ? "تحديث رابط صورة المنتج" : "عرض صورة المنتج الخاصة"}
        secondary
        disabled={loading}
        onPress={open}
      />
      {uri ? (
        <Image
          source={{ uri }}
          style={{ width: 120, height: 120, alignSelf: "flex-end" }}
          resizeMode="contain"
          onError={() => setError("تعذر تحميل الصورة؛ حدّث الرابط الخاص")}
        />
      ) : null}
      {error ? <Notice text={error} tone="error" /> : null}
    </View>
  );
}
export function Header({
  record,
  snapshot,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
}) {
  const responsible = snapshot.staff.find(
    (person) => person.id === (record.assigneeId ?? record.ownerId),
  );
  const identity = productionOrderIdentity(snapshot.records, record);
  const states: Record<string, string> = {
    draft: "مسودة",
    sent: "مرسل",
    received: "مستلم",
    warehouse_received: "استلمه المستودع — قيد التجهيز",
    returned: orderLifecycleStatusLabel("returned"),
    filed: orderLifecycleStatusLabel("filed"),
    issued: "مصروف",
    partial: "جزئي",
    running: "قيد الإنتاج",
    started: "بدأ التشغيل",
    finished: "منتهي",
    completed: record.kind === "production_order" ? "منتهي" : "مكتمل",
    transferred: "محول للمخزون",
    delivered: "مسلم",
    pending: "بانتظار الاستلام",
  };
  return (
    <View style={styles.group}>
      <Text style={styles.title}>
        {record.reference} · {String(record.data.name ?? "")}
      </Text>
      {identity ? (
        <>
          <Text style={styles.text} selectable>
            رقم الطلب: {identity.orderNumber}
          </Text>
          <Text style={styles.muted}>
            تاريخ الطلب: {time(identity.orderDate)}
          </Text>
        </>
      ) : null}
      <Text style={styles.muted}>
        الحالة: {states[record.status] ?? record.status} · المسؤول:{" "}
        {responsible?.name ??
          (record.assigneeId ? `#${record.assigneeId}` : "صاحب السجل")}{" "}
        · الإصدار {record.version}
      </Text>
      <Text style={styles.muted}>آخر إجراء: {time(record.updatedAt)}</Text>
      {Object.entries(adminLifecycleRecordValues(record))
        .filter(([, value]) => value != null)
        .map(([label, value]) => (
          <Text key={label} style={styles.text}>
            {label}: {value}
          </Text>
        ))}
    </View>
  );
}
const printEscape = (value: unknown) =>
  String(value ?? "غير مسجل").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
export function orderPrintHtml(
  title: string,
  rows: OpData[],
  signatures: (string | undefined)[],
  images: (string | undefined)[] = [],
): string {
  return `<h1>${printEscape(title)}</h1><p>الأهداف وإجراءات التنفيذ والمراقبة · جميع الأحداث المتاحة ضمن الصلاحيات · الأوقات الفعلية بتوقيت الرياض</p>${rows
    .map(
      (row, index) =>
        `<section>${images[index] ? `<img alt="صورة منتج أمر الإنتاج" src="${printEscape(images[index])}" style="width:120px;height:120px;object-fit:contain" />` : ""}<table>${Object.entries(
          row,
        )
          .map(
            ([label, value]) =>
              `<tr><th>${printEscape(label)}</th><td>${printEscape(value)}</td></tr>`,
          )
          .join(
            "",
          )}</table><p>توقيع الحدث: ${orderSignatureHtml(signatures[index])}</p></section>`,
    )
    .join("")}`;
}

/** Only a raster or a private raster key reaches the existing authorized file opener. */
export async function resolveExecutionPrintImage(
  value: unknown,
): Promise<string | undefined> {
  if (isOrderSignatureImage(value)) return value;
  if (
    typeof value !== "string" ||
    !/^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp)$/i.test(value)
  )
    return undefined;
  const resolved = await openOperationsFile(value);
  if (!/^https?:\/\//.test(resolved))
    throw new Error("رابط صورة المنتج الخاصة غير صالح");
  return resolved;
}

/** Keep operational values and line quantities printable, never nested audit/command/customer snapshots. */
function operationalPrintValues(data: OpData): OpData {
  const fields = [
    "name",
    "number",
    "size",
    "color",
    "colorNumber",
    "type",
    "orderKind",
    "pairs",
    "sendCount",
    "durationHours",
    "resendNotes",
    "resendAt",
    "resendBy",
    "resendByName",
    "resendCount",
    "source",
    "instructions",
    "barcode",
    "firstPairs",
    "secondPairs",
    "deliveredFirstPairs",
    "deliveredSecondPairs",
    "damagedPairs",
    "damagedFirstPairs",
    "damagedSecondPairs",
    "convertedPairs",
    "remainingFirstPairs",
    "remainingSecondPairs",
    "transferredFirstPairs",
    "transferredSecondPairs",
    "stage",
    "batchId",
    "stageId",
    "orderId",
    "productionOrderId",
    "linkedProductionOrderId",
    "orderNumber",
    "orderDate",
    "planId",
    "yarnRequestId",
    "machineId",
    "shiftId",
    "receiverId",
    "amount",
    "invoiceNumber",
    "invoiceDate",
    "method",
    "grade",
    "packPairs",
    "price",
    "labelBarcode",
    "printCount",
    "startedAt",
    "endedAt",
    "receivedAt",
    "receivedBy",
    "receivedByName",
    "receivedVersion",
    "receivedSendCount",
    "deliveredAt",
    "sentAt",
    "sentBy",
    "sentByName",
    "savedAt",
    "dueAt",
    "issuedAt",
    "grams",
    "issuedGrams",
    "receivedGrams",
    "missingGrams",
    "quantity",
    "unit",
    "otherUnit",
    "issuedQuantity",
    "receivedQuantity",
    "missingQuantity",
    "yarnUsedGrams",
    "wasteGrams",
    "needles",
    "needlesUsed",
    "materialsWorkflowVersion",
    "requestNotes",
    "warehouseReceiptNotes",
    "warehouseNotes",
    "receiptNotes",
    "productionManagerId",
    "productionManagerName",
    "warehouseManagerId",
    "warehouseManagerName",
    "warehouseReceivedAt",
    "warehouseReceivedBy",
    "warehouseReceivedByName",
    "respondedAt",
    "respondedBy",
    "respondedByName",
    "responseCount",
    "receivedResponseCount",
    "supplyDeadlineAt",
    "shortageDueAt",
    "issueMode",
    "mode",
    "preparedBy",
    "preparedByName",
    "preparedAt",
    "notes",
    "purchaseRequestId",
    "purchaseRequestReference",
    "target",
    "goalType",
    "assigneeId",
    "startDate",
    "endDate",
    "reason",
    "originalId",
    "originalKind",
    "originalVersion",
    "correctedAt",
    "correctedBy",
    "replacementId",
  ];
  const values = Object.fromEntries(
    fields
      .filter(
        (field) =>
          data[field] != null &&
          ["string", "number", "boolean"].includes(typeof data[field]),
      )
      .map((field) => [field, data[field]]),
  );
  if (Array.isArray(data.lines))
    values["البنود المحفوظة"] = data.lines
      .map((line: OpData) => {
        const safeFields = [
          "name",
          "number",
          "size",
          "color",
          "colorNumber",
          "grams",
          "issuedGrams",
          "receivedGrams",
          "missingGrams",
          "quantity",
          "unit",
          "otherUnit",
          "issuedQuantity",
          "receivedQuantity",
          "missingQuantity",
          "pairs",
          "deliveredPairs",
          "amount",
          "barcode",
        ];
        return safeFields
          .filter(
            (field) =>
              line?.[field] != null &&
              ["string", "number"].includes(typeof line[field]),
          )
          .map((field) => `${field}: ${line[field]}`)
          .join(" · ");
      })
      .join(" | ");
  if (Array.isArray(data.materials))
    values["بنود المواد الخام المحفوظة"] = data.materials
      .map((line: OpData) =>
        Object.entries(materialsLineValues(line, "materials"))
          .filter(([, value]) => value != null)
          .map(([label, value]) => `${label}: ${value}`)
          .join(" · "),
      )
      .join(" | ");
  if (values.needles != null) {
    values["إبر تالفة أثناء الإنتاج"] = values.needles;
    delete values.needles;
  }
  if (values.needlesUsed != null) {
    values["عدد الإبر المستخدمة في الإنتاج"] = values.needlesUsed;
    delete values.needlesUsed;
  }
  return values;
}

function materialsPrintableLines(data: OpData, purchase = false): OpData {
  return Object.fromEntries(
    (
      [
        ["lines", "threads"],
        ["materials", "materials"],
      ] as const
    ).flatMap(([field, section]) =>
      Array.isArray(data[field])
        ? data[field].map((line: OpData, index: number) => [
            `${section === "threads" ? "خيط" : "مادة خام"} ${index + 1}`,
            Object.entries(
              materialsLineValues(
                purchase
                  ? {
                      ...line,
                      grams: line.missingGrams ?? line.grams,
                      quantity: line.missingQuantity ?? line.quantity,
                      issuedGrams: undefined,
                      receivedGrams: undefined,
                      issuedQuantity: undefined,
                      receivedQuantity: undefined,
                    }
                  : line,
                section,
              ),
            )
              .filter(([, value]) => value != null)
              .map(([label, value]) => `${label}: ${value}`)
              .join(" · "),
          ])
        : [],
    ),
  );
}

function materialsPrintProduct(data: OpData): OpData {
  return {
    ...orderTimelineProductValues(data),
    "كمية منتج الأمر (زوج)": data.pairs ?? "غير مسجلة",
    "كمية منتج الأمر (درزن وزوج)":
      data.pairs == null ? "غير مسجلة" : pairsText(Number(data.pairs)),
  };
}

export function RecordPrint({
  record,
  snapshot,
  disabled = false,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
  disabled?: boolean;
}) {
  const action = useAction(async () => undefined, disabled);
  const isMaterials = ["yarn_request", "purchase_request"].includes(
    record.kind,
  );
  const materialHistory = isMaterials
    ? buildMaterialsRequestHistory(snapshot, { requestId: record.id })
    : [];

  const identity = productionOrderIdentity(snapshot.records, record);
  const tracking = identity
    ? {
        "رقم الطلب": identity.orderNumber,
        "تاريخ الطلب": time(identity.orderDate),
        "نوع الطلب": orderKindLabel(identity.orderKind),
      }
    : {};
  const printableData: OpData =
    record.kind === "production_order"
      ? Object.fromEntries(
          [
            "name",
            "size",
            "type",
            "pairs",
            "source",
            "instructions",
            "sendCount",
          ].map((field) => [field, record.data[field]]),
        )
      : isMaterials
        ? {
            ...operationalPrintValues(record.data),
            ...materialsPrintProduct(record.data),
            ...materialsPrintableLines(
              record.data,
              record.kind === "purchase_request",
            ),
            ...materialsWorkflowValues(
              record.data,
              record.kind === "purchase_request"
                ? "purchase.prepare"
                : undefined,
              snapshot.serverTime,
            ),
            "شروط الطلب": MATERIALS_REQUEST_TERMS.join(" "),
            "دوام المستودعات":
              "الأحد–الخميس 10:00–19:00، الجمعة والسبت خارج الدوام — Asia/Riyadh",
          }
        : {
            ...operationalPrintValues(record.data),
            ...(record.kind === "batch"
              ? productionExecutionValues(record.data)
              : {}),
          };
  const timeline =
    record.kind === "production_order"
      ? buildProductionOrderTimeline(snapshot, { orderId: record.id })
      : [];
  const productValues = orderTimelineProductValues(record.data);
  const savedProduct =
    record.data.productSnapshot?.data ??
    record.data.productSnapshot ??
    record.data;
  const receipt =
    record.kind === "production_order"
      ? currentProductionOrderReceipt(snapshot, record)
      : null;
  const stageReceipt =
    record.kind === "stage"
      ? snapshot.events
          .filter(
            (e) => e.recordId === record.id && e.action === "stage.receive",
          )
          .sort((a, b) => a.at.localeCompare(b.at) || a.version - b.version)
          .at(-1)
      : undefined;
  for (const [label, value] of Object.entries(productValues))
    if (value != null) printableData[label] = value;
  if (record.data.productSnapshot) {
    printableData.name = productValues["المنتج"] ?? "غير مسجل";
    printableData.size = productValues["المقاس"] ?? "غير مسجل";
    printableData.color = productValues["اسم اللون"] ?? "غير مسجل";
  }
  if (record.kind === "production_order" || record.kind === "stage") {
    for (const field of [
      "receivedAt",
      "receivedBy",
      "receivedByName",
      "receivedVersion",
      "receivedSendCount",
    ])
      delete printableData[field];
    printableData["وقت الاستلام الفعلي"] =
      receipt?.at ?? stageReceipt?.at ?? "لا حدث استلام متاح";
    printableData["مسؤول الاستلام الفعلي"] =
      receipt?.actorName ?? stageReceipt?.actorName ?? "غير مسجل";
  }
  if (record.kind === "production_order") {
    delete printableData.durationHours;
    delete printableData.dueAt;
    delete printableData.color;
    delete printableData.colorNumber;
    delete printableData.customer;
    delete printableData.yarnComposition;
    delete printableData.technicalSpecifications;
    printableData["المواصفات الفنية"] =
      orderTechnicalSpecifications(
        savedProduct.yarnComposition ?? record.data.yarnComposition,
      ) || "غير مسجلة";
    printableData["اسم اللون"] = productValues["اسم اللون"] ?? "غير مسجل";
    printableData["رقم اللون"] = productValues["رقم اللون"] ?? "غير مسجل";
    const due = orderReceiptParts(record.data.dueAt);
    printableData["موعد الاستلام المطلوب"] = due.date
      ? `${due.date} ${due.time || "— لم يحدد الوقت"} — بتوقيت الرياض`
      : "غير مسجل";
    printableData["العميل طالب الإنتاج"] =
      record.data.customer?.name ?? "غير مسجل";
    printableData["الشخص المسؤول"] =
      record.data.customer?.responsible || "غير مسجل";
    printableData["جوال العميل"] = record.data.customer?.phone ?? "غير مسجل";
    printableData["الكمية (درزن وزوج)"] =
      record.data.pairs == null
        ? "غير مسجلة"
        : pairsText(Number(record.data.pairs));
    printableData["المرفقات الفنية"] = Array.isArray(record.data.attachments)
      ? record.data.attachments
          .map((file: OpData) => String(file.name ?? "مرفق فني"))
          .join("، ")
      : "غير مسجلة";
    const lastSend = timeline
      .filter((entry) => ["order.submit", "order.send"].includes(entry.action))
      .at(-1);
    printableData["وقت التسليم الآلي الفعلي"] =
      lastSend?.at ?? "لا حدث إرسال متاح";
    printableData["مسؤول الإرسال"] = lastSend?.actorName ?? "غير مسجل";
    printableData["توقيع الإرسال الحالي"] = lastSend?.signature
      ? "موثق في سجل الإرسال أدناه"
      : "غير مسجل";
    const decisions = timeline.filter((entry) =>
      ["order.return", "order.file"].includes(entry.action),
    );
    for (const entry of [decisions.at(-1), lastSend, receipt])
      if (entry)
        for (const [label, value] of Object.entries(entry.decisionValues))
          if (value != null) printableData[label] = value;
  }
  const detail = [
    {
      ...printableData,
      ...adminLifecycleRecordValues(record),
      ...tracking,
      المرجع: record.reference,
      الحالة:
        record.kind === "purchase_request"
          ? "نموذج نواقص قيد المتابعة — ليس اعتماد مشتريات"
          : record.kind === "production_order"
            ? orderLifecycleStatusLabel(record.status)
            : record.status === "completed"
              ? "مكتمل"
              : record.status,
      المسؤول:
        snapshot.staff.find(
          (person) => person.id === (record.assigneeId ?? record.ownerId),
        )?.name ?? "—",
      الإصدار: record.version,
      الإنشاء: time(record.createdAt),
      التحديث: time(record.updatedAt),
      ...(record.kind === "stage"
        ? { المرحلة: STAGE_NAMES[record.data.stage] ?? record.data.stage }
        : {}),
    },
  ];
  const history = snapshot.events
    .filter((event) => event.recordId === record.id)
    .map((event) => ({
      ...operationalPrintValues(event.snapshot),
      ...tracking,
      المرجع: record.reference,
      الإجراء: ADMIN_LIFECYCLE_ACTION_NAMES[event.action] ?? event.action,
      الوقت: time(event.at),
      الموظف: event.actorName,
      الإصدار: event.version,
      التوقيع: event.signature ? "موثق" : "—",
      ...adminLifecycleEventValues(event),
      ...orderTimelineProductValues(event.snapshot),
      ...(record.kind === "batch"
        ? productionExecutionValues(event.snapshot)
        : {}),
    }));
  const timelineHistory =
    record.kind === "production_order"
      ? timeline.map((entry) => ({
          "رقم الطلب": entry.order?.orderNumber ?? "غير متاح",
          "تاريخ الطلب": entry.order ? time(entry.order.orderDate) : "غير مسجل",
          المرجع: entry.reference,
          "معرّف الدفعة": entry.batchId,
          الدفعة: entry.batchReference,
          المرحلة: entry.stageLabel,
          الإجراء: entry.actionLabel,
          "رمز الإجراء": entry.action,
          "الوقت الفعلي": entry.at,
          الموظف: entry.actorName,
          الإصدار: entry.version,
          "عدد الإرسالات": entry.sendCount,
          "المطلوب (زوج)": entry.requestedPairs,
          "المطلوب (درزن وزوج)":
            entry.requestedPairs == null
              ? null
              : pairsText(entry.requestedPairs),
          "أول (زوج)": entry.firstPairs,
          "ثانٍ (زوج)": entry.secondPairs,
          "المخزن فعليًا (زوج)": entry.storedPairs,
          "حركات المخزون": entry.movementIds.join("، "),
          ...entry.productValues,
          ...entry.decisionValues,
          "بنود المواد وكميات الجولة":
            entry.materialsLines
              ?.map(
                (line) =>
                  `${line.name ?? "غير مسجل"} · رقم ${line.number ?? "غير مسجل"}${line.color ? ` · اللون ${line.color}` : ""}${line.colorNumber ? ` · رقم اللون ${line.colorNumber}` : ""} · المطلوب ${line.requested ?? "غير مسجل"} ${line.unit} · المصروف ${line.issued ?? "غير مسجل"} · المستلم ${line.received ?? "غير مسجل"} · صرف الجولة ${line.issueDelta} · استلام الجولة ${line.receiveDelta} · الناقص ${line.missing ?? "غير مسجل"}`,
              )
              .join(" | ") ?? null,
          الحدث: entry.eventId,
          التوقيع: entry.signature ? "موثق" : "غير مسجل",
        }))
      : isMaterials
        ? materialHistory.map((entry) => ({
            المرجع: entry.reference,
            "رقم أمر الإنتاج": entry.order?.orderNumber ?? "غير مسجل",
            "تاريخ أمر الإنتاج": entry.order?.orderDate ?? "غير مسجل",
            الإجراء: entry.actionLabel,
            "رمز الإجراء": entry.action,
            "الوقت الفعلي": entry.at,
            الموظف: entry.actorName,
            الإصدار: entry.version,
            ...entry.productValues,
            "كمية منتج الأمر (زوج)": entry.requestedPairs,
            "كمية منتج الأمر (درزن وزوج)":
              entry.requestedPairs == null
                ? "غير مسجلة"
                : pairsText(entry.requestedPairs),
            ...entry.values,
            ...Object.fromEntries(
              entry.lines.map((line) => [
                `${line.section === "threads" ? "خيط" : "مادة خام"} ${line.index + 1}`,
                `${line.name ?? "غير مسجل"} · رقم ${line.number ?? "غير مسجل"}${line.color ? ` · اللون ${line.color}` : ""}${line.colorNumber ? ` · رقم اللون ${line.colorNumber}` : ""} · الوحدة ${line.unit} · المطلوب ${line.requested ?? "غير مسجل"} · المصروف التراكمي ${line.issued ?? "غير مسجل"} · المستلم التراكمي ${line.received ?? "غير مسجل"} · صرف الجولة ${line.issueDelta} · استلام الجولة ${line.receiveDelta} · الناقص للصرف ${line.missing ?? "غير مسجل"} · المتبقي للاستلام ${line.awaitingReceipt ?? "غير مسجل"}`,
              ]),
            ),
            الحدث: entry.eventId,
          }))
        : history;
  const printMaterials = async (includeCurrent: boolean) => {
    const rows = includeCurrent
      ? [...detail, ...timelineHistory]
      : timelineHistory;
    const eventData = materialHistory.map(
      (entry) =>
        snapshot.events.find((event) => event.id === entry.eventId)?.snapshot ??
        {},
    );
    const dataRows = includeCurrent ? [record.data, ...eventData] : eventData;
    const cache = new Map<string, string>();
    const images: (string | undefined)[] = [];
    for (const data of dataRows) {
      const product =
        data.productSnapshot?.data ?? data.productSnapshot ?? data;
      const image = product.image ?? data.image;
      if (isOrderSignatureImage(image)) images.push(image);
      else if (
        typeof image === "string" &&
        image.startsWith("private/operations/")
      ) {
        if (!cache.has(image)) {
          const resolved = await openOperationsFile(image);
          if (!/^https?:\/\//.test(resolved))
            throw new Error("رابط صورة المنتج الخاصة غير صالح");
          cache.set(image, resolved);
        }
        images.push(cache.get(image));
      } else images.push(undefined);
    }
    await printHtml(
      orderPrintHtml(
        `تفاصيل ${record.reference} — خيوط الإنتاج والمواد الخام`,
        rows,
        includeCurrent
          ? [
              record.kind === "purchase_request"
                ? record.data.signature
                : materialHistory.length
                  ? undefined
                  : record.data.signature,
              ...materialHistory.map((entry) => entry.signature),
            ]
          : materialHistory.map((entry) => entry.signature),
        images,
      ),
    );
  };
  const printBatch = async (includeCurrent: boolean) => {
    const events = snapshot.events.filter(
      (event) => event.recordId === record.id,
    );
    const dataRows = includeCurrent
      ? [record.data, ...events.map((event) => event.snapshot)]
      : events.map((event) => event.snapshot);
    const cache = new Map<string, string | undefined>();
    const images: (string | undefined)[] = [];
    for (const data of dataRows) {
      const image = typeof data.image === "string" ? data.image : "";
      if (!cache.has(image))
        cache.set(image, await resolveExecutionPrintImage(image));
      images.push(cache.get(image));
    }
    await printHtml(
      orderPrintHtml(
        `${includeCurrent ? "تفاصيل" : "سجل إجراءات"} ${record.reference}`,
        includeCurrent ? [...detail, ...timelineHistory] : timelineHistory,
        includeCurrent
          ? [undefined, ...events.map((event) => event.signature)]
          : events.map((event) => event.signature),
        images,
      ),
    );
  };
  return (
    <>
      {action.notices}
      <Row>
        <Button
          title="طباعة التفاصيل"
          secondary
          disabled={action.disabled}
          onPress={() =>
            void action.perform(
              () =>
                isMaterials
                  ? printMaterials(true)
                  : record.kind === "batch"
                    ? printBatch(true)
                    : Promise.resolve(
                        record.kind === "production_order"
                          ? printHtml(
                              orderPrintHtml(
                                `تفاصيل ${record.reference}`,
                                [...detail, ...timelineHistory],
                                [
                                  undefined,
                                  ...timeline.map((entry) => entry.signature),
                                ],
                              ),
                            )
                          : printRecords(`تفاصيل ${record.reference}`, detail),
                      ),
              "تم فتح التفاصيل للطباعة.",
            )
          }
        />
        <Button
          title="طباعة سجل الإجراءات"
          secondary
          disabled={action.disabled}
          onPress={() =>
            void action.perform(
              () =>
                isMaterials
                  ? printMaterials(false)
                  : record.kind === "batch"
                    ? printBatch(false)
                    : Promise.resolve(
                        record.kind === "production_order"
                          ? printHtml(
                              orderPrintHtml(
                                `سجل إجراءات ${record.reference}`,
                                timelineHistory,
                                timeline.map((entry) => entry.signature),
                              ),
                            )
                          : printRecords(
                              `سجل إجراءات ${record.reference}`,
                              timelineHistory,
                            ),
                      ),
              "تم فتح سجل الإجراءات للطباعة.",
            )
          }
        />
      </Row>
    </>
  );
}
