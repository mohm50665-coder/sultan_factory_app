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
  currentProductionOrderReceipt,
  isOrderSignatureImage,
  orderLifecycleStatusLabel,
  orderSignatureHtml,
  orderTimelineProductValues,
} from "../../shared/operations-order-timeline";
import { operationDepartment } from "../../shared/operations-engine";
import { Button, Notice, Row, printHtml, printRecords } from "../operations-ui";
import { openOperationsFile } from "../../lib/operations-client";

export interface PanelProps {
  snapshot: OpSnapshot;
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
  summary: { flexDirection: "row-reverse", flexWrap: "wrap", gap: 12 },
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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function perform(
    work: () => Promise<any>,
    success = "تم تنفيذ الإجراء؛ يُعرض السجل بعد تحديث الخادم.",
  ) {
    if (busy || locked.current) return false;
    locked.current = true;
    setPending(true);
    setError("");
    setMessage("");
    try {
      await work();
      setMessage(success);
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
    issue: (action: string, data: OpData, record?: OpRecord) =>
      run(command(action, data, record)),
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
): string {
  return `<h1>${printEscape(title)}</h1><p>الأهداف وإجراءات التنفيذ والمراقبة · جميع الأحداث المتاحة ضمن الصلاحيات · الأوقات الفعلية بتوقيت الرياض</p>${rows
    .map(
      (row, index) =>
        `<section><table>${Object.entries(row)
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
/** Keep operational values and line quantities printable, never nested audit/command/customer snapshots. */
function operationalPrintValues(data: OpData): OpData {
  const values = Object.fromEntries(
    Object.entries(data).filter(
      ([field, value]) =>
        !field.startsWith("_") &&
        ![
          "signature",
          "managerSignature",
          "deleteSignature",
          "adminLifecycle",
        ].includes(field) &&
        (value == null ||
          ["string", "number", "boolean"].includes(typeof value)),
    ),
  );
  if (Array.isArray(data.lines))
    values["البنود المحفوظة"] = data.lines
      .map((line: OpData) =>
        [
          "name",
          "number",
          "size",
          "color",
          "grams",
          "issuedGrams",
          "missingGrams",
          "pairs",
          "deliveredPairs",
          "amount",
          "barcode",
        ]
          .filter(
            (field) =>
              line?.[field] != null &&
              ["string", "number"].includes(typeof line[field]),
          )
          .map((field) => `${field}: ${line[field]}`)
          .join(" · "),
      )
      .join(" | ");
  return values;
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
      : operationalPrintValues(record.data);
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
        record.kind === "production_order"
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
          الحدث: entry.eventId,
          التوقيع: entry.signature ? "موثق" : "غير مسجل",
        }))
      : history;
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
                Promise.resolve(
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
                Promise.resolve(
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
