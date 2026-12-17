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
  riyadhTime,
  STAGE_NAMES,
} from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { orderReceiptParts } from "../../shared/operations-order-input";
import { orderTechnicalSpecifications } from "../../shared/operations-order-composition";
import { Button, Notice, Row, printRecords } from "../operations-ui";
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
      normalized(person.position).includes(normalized("مدير الإنتاج")) ||
      (["manager", "supervisor", "production_manager"].includes(person.role) &&
        stageStaff(snapshot, "production").some(
          (worker) => worker.id === person.id,
        )),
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
    </View>
  );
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
  const printableData = { ...record.data };
  if (record.kind === "production_order") {
    delete printableData.durationHours;
    delete printableData.dueAt;
    delete printableData.color;
    delete printableData.colorNumber;
    delete printableData.customer;
    delete printableData.yarnComposition;
    delete printableData.technicalSpecifications;
    printableData["المواصفات الفنية"] =
      orderTechnicalSpecifications(record.data.yarnComposition) || "غير مسجلة";
    printableData["اسم اللون"] = record.data.color;
    printableData["رقم اللون"] = record.data.colorNumber || "غير مسجل";
    const receipt = orderReceiptParts(record.data.dueAt);
    printableData["موعد الاستلام المطلوب"] = receipt.date
      ? `${receipt.date} ${receipt.time || "— لم يحدد الوقت"} — بتوقيت الرياض`
      : "غير مسجل";
    printableData["العميل طالب الإنتاج"] =
      record.data.customer?.name ?? "غير مسجل";
    printableData["الشخص المسؤول"] =
      record.data.customer?.responsible || "غير مسجل";
    printableData["جوال العميل"] = record.data.customer?.phone ?? "غير مسجل";
  }
  const detail = [
    {
      ...printableData,
      ...tracking,
      المرجع: record.reference,
      الحالة:
        record.status === "completed"
          ? record.kind === "production_order"
            ? "منتهي"
            : "مكتمل"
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
      ...tracking,
      المرجع: record.reference,
      الإجراء: event.action,
      الوقت: time(event.at),
      الموظف: event.actorName,
      الإصدار: event.version,
      التوقيع: event.signature ? "موثق" : "—",
      البيانات: event.snapshot,
    }));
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
                  printRecords(`تفاصيل ${record.reference}`, detail),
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
                  printRecords(`سجل إجراءات ${record.reference}`, history),
                ),
              "تم فتح سجل الإجراءات للطباعة.",
            )
          }
        />
      </Row>
    </>
  );
}
