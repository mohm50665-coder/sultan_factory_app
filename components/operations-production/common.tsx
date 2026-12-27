import React, { useEffect, useRef, useState } from "react";
import { Image, Linking, StyleSheet, View } from "react-native";
import { Text } from "@/components/localized-text";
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
import { useAuth } from "../../lib/auth-context";
import {
  imageReference,
  orderMediaForRecord,
  sharedExecutionImageForRecord,
} from "../../shared/operations-order-media";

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
  orderActions: {
    direction: "rtl",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "stretch",
    gap: 8,
    width: "100%",
    minWidth: 0,
  },
  orderAction: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 120,
    minWidth: 0,
    maxWidth: "100%",
    minHeight: 44,
    justifyContent: "center",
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
function mediaAccount(user: ReturnType<typeof useAuth>["user"]) {
  return JSON.stringify([
    user?.id,
    user?.isActive,
    user?.role,
    user?.department,
    user?.allowedSections,
    user?.toolPermissions,
  ]);
}

/** Raster only. Signed URLs are obtained here, never trusted from record data. */
export function ProductImage({
  value,
  attachments,
  scopeKey = "",
  label = "صورة المنتج",
}: {
  value?: unknown;
  attachments?: readonly unknown[];
  scopeKey?: string;
  label?: string;
}) {
  const { user } = useAuth();
  const file = imageReference(value, attachments);
  const inline = isOrderSignatureImage(value) ? value : "";
  const source = file?.key ?? inline;
  const identity = JSON.stringify([mediaAccount(user), scopeKey, source]);
  const current = useRef({ identity, request: 0 });
  // A different account/record/key must hide the prior image during render, not after paint.
  if (current.current.identity !== identity)
    current.current = { identity, request: current.current.request + 1 };
  const [result, setResult] = useState({
    identity: "",
    uri: "",
    error: "",
    loading: false,
  });
  const displayed = result.identity === identity ? result : null;
  const permitted = Boolean(user && user.isActive !== 0);
  const open = async () => {
    if (!source || !permitted) return;
    const request = ++current.current.request;
    const valid = () =>
      current.current.identity === identity &&
      current.current.request === request;
    setResult({ identity, uri: "", error: "", loading: true });
    try {
      const uri = inline || (await openOperationsFile(source));
      if (!inline && !/^https?:\/\//i.test(uri))
        throw new Error("رابط الصورة الخاصة غير صالح");
      if (valid()) setResult({ identity, uri, error: "", loading: false });
    } catch (cause) {
      if (valid())
        setResult({
          identity,
          uri: "",
          error:
            cause instanceof Error ? cause.message : "تعذر فتح الصورة الخاصة",
          loading: false,
        });
    }
  };
  useEffect(() => {
    setResult({ identity, uri: "", error: "", loading: false });
    void open();
    return () => {
      current.current.request++;
    };
  }, [identity]);
  if (!value || !permitted) return null;
  return (
    <View style={{ gap: 6, minWidth: 0, width: "100%" }}>
      {displayed?.uri ? (
        <Image
          key={identity}
          source={{ uri: displayed.uri }}
          accessibilityLabel={label}
          style={{
            width: "100%",
            height: 210,
            maxWidth: 640,
            alignSelf: "center",
            backgroundColor: "#F1F6F3",
            borderRadius: 10,
          }}
          resizeMode="contain"
          onError={() => {
            if (current.current.identity !== identity) return;
            current.current.request++;
            setResult({
              identity,
              uri: "",
              error: "تعذر تحميل الصورة؛ أعد المحاولة لتجديد الرابط الخاص",
              loading: false,
            });
          }}
        />
      ) : displayed?.loading || (source && !displayed) ? (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          جارٍ تحميل الصورة الخاصة…
        </Text>
      ) : null}
      {!source ? (
        <Text style={styles.muted}>
          لا توجد صورة قابلة للعرض؛ يلزم مرفق صورة خاص معتمد.
        </Text>
      ) : (
        <Row>
          <Button
            title={
              displayed?.uri
                ? "تحديث رابط صورة المنتج"
                : "إعادة محاولة تحميل الصورة"
            }
            secondary
            disabled={displayed?.loading}
            onPress={() => void open()}
          />
        </Row>
      )}
      {displayed?.error ? <Notice text={displayed.error} tone="error" /> : null}
    </View>
  );
}

/** Shows only the copied original and execution image, never customer data or all attachments. */
export function OrderMediaGallery({
  record,
  snapshot,
  executionImage = record.data.image,
  executionAttachments = record.data.attachments,
  showExecution = true,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
  executionImage?: unknown;
  executionAttachments?: readonly unknown[];
  showExecution?: boolean;
}) {
  const { user } = useAuth();
  const media = record.data.sourceKind === "plan" ? {
    image: imageReference(record.data.sourceMediaSnapshot?.image, record.data.sourceMediaSnapshot?.attachments) ?? null, document: null,
  } : orderMediaForRecord(snapshot.records, record);
  const scope = `${record.id}:${record.version}`;
  const identity = JSON.stringify([
    mediaAccount(user),
    scope,
    media?.document?.key,
  ]);
  const current = useRef({ identity, request: 0 });
  if (current.current.identity !== identity)
    current.current = { identity, request: current.current.request + 1 };
  const [documentState, setDocumentState] = useState({
    identity: "",
    error: "",
    loading: false,
  });
  useEffect(
    () => () => {
      current.current.request++;
    },
    [identity],
  );
  const openDocument = async () => {
    const file = media?.document;
    if (
      !user ||
      user.isActive === 0 ||
      !file ||
      !/^private\/operations\/[A-Za-z0-9/_-]+\.pdf$/i.test(file.key)
    )
      return;
    const request = ++current.current.request;
    const valid = () =>
      current.current.identity === identity &&
      current.current.request === request;
    setDocumentState({ identity, error: "", loading: true });
    try {
      const url = await openOperationsFile(file.key);
      if (!valid()) return;
      if (!/^https?:\/\//i.test(url))
        throw new Error("رابط المرفق الأصلي غير صالح");
      await Linking.openURL(url);
      if (valid()) setDocumentState({ identity, error: "", loading: false });
    } catch (cause) {
      if (valid())
        setDocumentState({
          identity,
          error:
            cause instanceof Error ? cause.message : "تعذر فتح المرفق الأصلي",
          loading: false,
        });
    }
  };
  const sharedImage =
    executionImage === record.data.image &&
    !imageReference(executionImage, executionAttachments) &&
    !isOrderSignatureImage(executionImage)
      ? sharedExecutionImageForRecord(snapshot.records, record)
      : undefined;
  const displayedExecution = sharedImage?.file ?? executionImage;
  const actual =
    imageReference(displayedExecution, executionAttachments) ||
    isOrderSignatureImage(displayedExecution);
  return (
    <View
      style={{
        direction: "rtl",
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 10,
        minWidth: 0,
        width: "100%",
      }}
    >
      <View
        style={{
          flexGrow: 1,
          flexBasis: 300,
          minWidth: 0,
          maxWidth: "100%",
          gap: 6,
          padding: 10,
          borderWidth: 1,
          borderColor: "#DDE5DF",
          borderRadius: 10,
          backgroundColor: "#F8FAF9",
        }}
      >
        <Text style={styles.title}>صورة أمر الإنتاج الأصلية</Text>
        {media?.image ? (
          <ProductImage
            value={media.image}
            scopeKey={scope}
            label="صورة أمر الإنتاج الأصلية"
          />
        ) : (
          <>
            <Text style={styles.muted}>لا توجد صورة أصلية</Text>
            {media?.document ? (
              <Row>
                <Button
                  title="فتح المرفق الأصلي (PDF)"
                  secondary
                  disabled={
                    documentState.identity === identity && documentState.loading
                  }
                  onPress={() => void openDocument()}
                />
              </Row>
            ) : null}
          </>
        )}
        <Text style={styles.muted}>
          مرجع الأمر للقراءة فقط؛ لا يستبدله تصوير التنفيذ.
        </Text>
        {documentState.identity === identity && documentState.error ? (
          <Notice text={documentState.error} tone="error" />
        ) : null}
      </View>
      {showExecution ? (
        <View
          style={{
            flexGrow: 1,
            flexBasis: 300,
            minWidth: 0,
            maxWidth: "100%",
            gap: 6,
            padding: 10,
            borderWidth: 1,
            borderColor: "#DDE5DF",
            borderRadius: 10,
            backgroundColor: "#FFFFFF",
          }}
        >
          <Text style={styles.title}>صورة التنفيذ الفعلية</Text>
          {actual ? (
            <ProductImage
              value={displayedExecution}
              attachments={executionAttachments}
              scopeKey={scope}
              label="صورة التنفيذ الفعلية"
            />
          ) : (
            <Text style={styles.muted}>
              لم تُرفق صورة تنفيذ؛ تضاف من الجهاز أو الكاميرا عند إنهاء التشغيل.
            </Text>
          )}
          {sharedImage ? (
            <Text style={styles.muted}>
              صورة تنفيذ مشتركة من الدفعة {sharedImage.sourceBatchReference}{" "}
              لنفس أمر الإنتاج.
            </Text>
          ) : null}
          {!sharedImage &&
          record.data.executionImageSource?.sourceBatchReference ? (
            <Text style={styles.muted}>
              صورة تنفيذ مشتركة من الدفعة{" "}
              {String(record.data.executionImageSource.sourceBatchReference)}{" "}
              لنفس أمر الإنتاج.
            </Text>
          ) : null}
          {actual &&
          !sharedImage &&
          record.data.productionEntryVersion !== 3 ? (
            <Text style={styles.muted}>
              صورة محفوظة بالسجل؛ لا يثبت هذا المرفق وحده تاريخ تصوير التنفيذ.
            </Text>
          ) : null}
        </View>
      ) : null}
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
    returned: "معاد إلى منشئه للمعالجة",
    filed: "محفوظ دون تنفيذ",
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
      {record.data.sourceKind === "plan" ? <>
        <Text style={styles.text} selectable>خطة إنتاج معتمدة: {record.data.sourceReference}</Text>
        <Text style={styles.muted}>تاريخ الخطة: {time(record.data.sourceDate)} · إصدار الاعتماد {record.data.planApprovedVersion}</Text>
      </> : null}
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
        الحالة:{" "}
        {record.kind === "production_order"
          ? orderLifecycleStatusLabel(record.status, record.data)
          : (states[record.status] ?? record.status)}{" "}
        · المسؤول:{" "}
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
  executionMedia?: {
    original?: string;
    execution?: string;
    document?: string;
    legacy: boolean;
  }[],
): string {
  return `<h1>${printEscape(title)}</h1><p>الأهداف وإجراءات التنفيذ والمراقبة · جميع الأحداث المتاحة ضمن الصلاحيات · الأوقات الفعلية بتوقيت الرياض</p>${rows
    .map(
      (row, index) =>
        `<section>${executionMedia?.[index] ? executionMediaPrintHtml(executionMedia[index]) : images[index] ? `<img alt="صورة منتج أمر الإنتاج" src="${printEscape(images[index])}" style="width:120px;height:120px;object-fit:contain" />` : ""}<table>${Object.entries(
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

function executionMediaPrintHtml(media: {
  original?: string;
  execution?: string;
  document?: string;
  legacy: boolean;
}) {
  const image = (label: string, uri: string) =>
    `<h3>${label}</h3><img alt="${label}" src="${printEscape(uri)}" style="width:100%;max-width:360px;height:210px;object-fit:contain" />`;
  return `<div>${media.original ? image("صورة أمر الإنتاج الأصلية", media.original) : `<h3>صورة أمر الإنتاج الأصلية</h3><p>لا توجد صورة أصلية${media.document ? ` · المرفق الأصلي (PDF): ${printEscape(media.document)}` : ""}</p>`}${media.execution ? image("صورة التنفيذ الفعلية", media.execution) + (media.legacy ? "<p>صورة محفوظة بالسجل؛ لا يثبت هذا المرفق وحده تاريخ تصوير التنفيذ.</p>" : "") : "<h3>صورة التنفيذ الفعلية</h3><p>غير مسجلة في هذه النسخة</p>"}</div>`;
}

/** Only a raster or a private raster key reaches the existing authorized file opener. */
export async function resolveExecutionPrintImage(
  value: unknown,
): Promise<string | undefined> {
  if (isOrderSignatureImage(value)) return value;
  const file = imageReference(value);
  if (
    !file ||
    !/^private\/operations\/[A-Za-z0-9/_-]+\.(png|jpe?g|webp)$/i.test(file.key)
  )
    return undefined;
  const resolved = await openOperationsFile(file.key);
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
    "damageReason",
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
  for (const [field, label] of [
    ["approvalCycle", "دورة التعميد"],
    ["approvalSubmittedAt", "وقت التقديم للتعميد"],
    ["approvalSubmittedByName", "المرسل للتعميد"],
    ["approvedAt", "وقت التعميد"],
    ["approvedByName", "مسؤول التعميد"],
    ["approvalNotes", "ملاحظات التعميد"],
    ["approvalReturnReason", "سبب رفض التسويق والمبيعات"],
    ["approvalReturnNotes", "ملاحظات رفض التسويق"],
    ["approvalReturnedAt", "وقت رفض التسويق"],
    ["approvalReturnedByName", "المعيد من التسويق"],
  ])
    if (
      data[field] != null &&
      ["string", "number"].includes(typeof data[field])
    )
      values[label] = data[field];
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
  renderActions,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
  disabled?: boolean;
  /** Keep print state/notices here while composing one order action bar. */
  renderActions?: (actions: React.ReactNode) => React.ReactNode;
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
      .filter((entry) =>
        record.data.approvalWorkflowVersion === 1
          ? entry.action === "order.approve"
          : ["order.submit", "order.send"].includes(entry.action),
      )
      .at(-1);
    if (record.data.approvalWorkflowVersion === 1) {
      printableData["مرحلة التعميد"] = orderLifecycleStatusLabel(
        record.status,
        record.data,
      );
      printableData["المراجع المعيّن"] =
        [...snapshot.staff, ...(snapshot.orderApprovalManagers ?? [])].find(
          (person) => person.id === record.data.approvalManagerId,
        )?.name ?? "غير متاح";
      printableData["وقت التقديم للتعميد"] = record.data.approvalSubmittedAt
        ? time(record.data.approvalSubmittedAt)
        : "غير مسجل";
      printableData["دورة التعميد"] = record.data.approvalCycle;
    }
    printableData["وقت التسليم الآلي الفعلي"] =
      lastSend?.at ?? "لا حدث إرسال متاح";
    printableData["مسؤول الإرسال"] = lastSend?.actorName ?? "غير مسجل";
    printableData["توقيع الإرسال الحالي"] = lastSend?.signature
      ? "موثق في سجل الإرسال أدناه"
      : "غير مسجل";
    const decisions = timeline.filter((entry) =>
      ["order.return", "order.file", "order.approve", "order.reject"].includes(
        entry.action,
      ),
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
            ? orderLifecycleStatusLabel(record.status, record.data)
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
  const printExecution = async (includeCurrent: boolean) => {
    const { buildProductionDetailReport, renderProductionDetailReportHtml } =
      await import("../../shared/operations-production-detail-report");
    const sharedImage = sharedExecutionImageForRecord(snapshot.records, record);
    const report = buildProductionDetailReport(snapshot, record, {
      includeCurrent,
      currentExecutionImage: sharedImage?.file,
      currentExecutionSource: sharedImage
        ? `صورة مشتركة من الدفعة ${sharedImage.sourceBatchReference}`
        : undefined,
    });
    const cache = new Map<string, string | undefined>();
    const resolved = new Map<string, string | undefined>();
    for (const image of report.images) {
      const fileKey = isOrderSignatureImage(image.value)
        ? image.value
        : imageReference(image.value)?.key;
      if (!fileKey) continue;
      if (!cache.has(fileKey))
        cache.set(fileKey, await resolveExecutionPrintImage(image.value));
      resolved.set(image.id, cache.get(fileKey));
    }
    await printHtml(renderProductionDetailReportHtml(report, resolved));
  };
  const actions = (
    <>
      <View style={renderActions ? styles.orderAction : undefined}>
        <Button
          title="طباعة التفاصيل"
          secondary
          disabled={action.disabled}
          onPress={() =>
            void action.perform(
              () =>
                isMaterials
                  ? printMaterials(true)
                  : ["batch", "stage"].includes(record.kind)
                    ? printExecution(true)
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
      </View>
      <View style={renderActions ? styles.orderAction : undefined}>
        <Button
          title="طباعة سجل الإجراءات"
          secondary
          disabled={action.disabled}
          onPress={() =>
            void action.perform(
              () =>
                isMaterials
                  ? printMaterials(false)
                  : ["batch", "stage"].includes(record.kind)
                    ? printExecution(false)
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
      </View>
    </>
  );
  return (
    <>
      {renderActions ? renderActions(actions) : <Row>{actions}</Row>}
      {action.notices}
    </>
  );
}
