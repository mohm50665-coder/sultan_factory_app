import React from "react";
import { Linking, View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord, OpSnapshot } from "../../shared/operations-model";
import { orderKindLabel, pairsText } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { orderReceiptParts } from "../../shared/operations-order-input";
import { orderTechnicalSpecifications } from "../../shared/operations-order-composition";
import {
  buildProductionOrderTimeline,
  currentProductionOrderReceipt,
  orderLifecycleStatusLabel,
  orderTimelineProductValues,
} from "../../shared/operations-order-timeline";
import { openOperationsFile } from "../../lib/operations-client";
import { Button, Row } from "../operations-ui";
import { Header, OrderEventSignature, styles, time } from "./common";

export function orderReceiptTime(value: unknown) {
  const receipt = orderReceiptParts(value);
  if (receipt.date && receipt.time) return `${receipt.date} ${receipt.time}`;
  return receipt.date ? `${receipt.date} · لم يحدد الوقت` : "غير محدد";
}

export function OrderWarehouseProgress({ record }: { record: OpRecord }) {
  const data = record.data;
  return (
    <>
      {data.storedPairs != null || data.remainingPairs != null ? (
        <Text style={styles.text}>
          المخزن:{" "}
          {data.storedPairs != null ? pairsText(Number(data.storedPairs)) : "—"}{" "}
          · {record.status === "completed" ? "الفرق عن المطلوب" : "المتبقي من الطلب"}:{" "}
          {data.remainingPairs != null
            ? pairsText(Number(data.remainingPairs))
            : "—"}
        </Text>
      ) : null}
      {record.status === "completed" && data.completedAt ? (
        <Text style={styles.muted}>
          وقت إنهاء الطلب: {time(data.completedAt)}
          {data.completionBasis === "storage_finished" ? " · انتهت مرحلة التخزين؛ الكميات المعروضة فعلية" : ""}
        </Text>
      ) : null}
    </>
  );
}

export function OrderDetails({
  record,
  snapshot,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
}) {
  const data = record.data;
  const customer = data.customer;
  const identity = productionOrderIdentity(snapshot.records, record);
  const timeline = buildProductionOrderTimeline(snapshot, {
    orderId: record.id,
  });
  const receipt = currentProductionOrderReceipt(snapshot, record);
  const lastSend = timeline
    .filter((entry) =>
      data.approvalWorkflowVersion === 1
        ? entry.action === "order.approve"
        : ["order.submit", "order.send"].includes(entry.action),
    )
    .at(-1);
  const product = orderTimelineProductValues(data);
  const savedProduct =
    data.productSnapshot?.data ?? data.productSnapshot ?? data;
  const sources: Record<string, string> = {
    warehouse: "المستودع",
    representative: "المندوب",
    custom: "تصنيع خاص / عميل",
  };
  return (
    <View style={{ gap: 6 }}>
      <Header record={record} snapshot={snapshot} />
      {["returned", "filed", "pending_approval", "approval_returned"].includes(
        record.status,
      ) ? (
        <Text style={styles.text}>
          {orderLifecycleStatusLabel(record.status, data)} · لا تنفيذ أو حركة
          مخزون بهذا القرار.
        </Text>
      ) : null}
      <Text style={styles.text}>
        نوع الأمر: {orderKindLabel(identity?.orderKind ?? data.orderKind)} ·{" "}
        {product["المنتج"] ?? "غير مسجل"} · {product["المقاس"] ?? "غير مسجل"} ·{" "}
        {savedProduct.type ?? data.type}
      </Text>
      <Text style={styles.text}>
        المواصفات الفنية:{" "}
        {orderTechnicalSpecifications(
          savedProduct.yarnComposition ?? data.yarnComposition,
        ) || "غير مسجلة"}
      </Text>
      <Text style={styles.text}>
        اسم اللون: {product["اسم اللون"] ?? "غير مسجل"}
      </Text>
      {product["رقم اللون"] != null ? (
        <Text style={styles.text}>رقم اللون: {product["رقم اللون"]}</Text>
      ) : null}
      <Text style={styles.text}>
        {data.pairs == null
          ? "كمية غير مسجلة"
          : `${data.pairs} زوج · ${pairsText(Number(data.pairs))}`}{" "}
        · المصدر: {sources[data.source] ?? data.source}
      </Text>
      <Text style={styles.text}>
        موعد الاستلام المطلوب: {orderReceiptTime(data.dueAt)} · بتوقيت الرياض
      </Text>
      <Text style={styles.text}>
        وقت التسليم الآلي:{" "}
        {lastSend
          ? `${time(lastSend.at)} · ${lastSend.actorName}`
          : "لا يوجد حدث إرسال متاح"}
      </Text>
      <Text style={styles.text}>
        استلام مدير الإنتاج:{" "}
        {receipt
          ? `${time(receipt.at)} · ${receipt.actorName} · الإرسال ${receipt.sendCount ?? "—"}`
          : "لا يوجد استلام فعلي موثق للإرسال الحالي"}
      </Text>
      <OrderWarehouseProgress record={record} />
      {customer ? (
        <Text style={styles.text}>
          {[
            ["name", "اسم العميل"],
            ["responsible", "الشخص المسؤول"],
            ["phone", "رقم الجوال"],
          ]
            .filter(([field]) => customer[field])
            .map(([field, label]) => `${label}: ${customer[field]}`)
            .join(" · ")}
        </Text>
      ) : null}
      {data.instructions ? (
        <Text style={styles.text}>
          تعليمات ومواصفات التنفيذ: {data.instructions}
        </Text>
      ) : null}
      <Text style={styles.muted}>
        توقيع الأمر: {data.signature ? "موثق" : "غير مسجل"} · توقيع الإرسال
        الحالي: {lastSend?.signature ? "موثق في حدث الإرسال" : "غير مسجل"} · عدد
        الإرسالات: {data.sendCount ?? 0}
      </Text>
      {Object.entries(product)
        .filter(
          ([label, value]) =>
            value != null &&
            ![
              "المنتج",
              "المقاس",
              "اسم اللون",
              "رقم اللون",
              "المواصفات الفنية",
            ].includes(label),
        )
        .map(([label, value]) => (
          <Text key={label} style={styles.text}>
            {label}: {value}
          </Text>
        ))}
      <Text style={styles.title}>تتبع أوامر الإنتاج</Text>
      {!timeline.length ? (
        <Text style={styles.muted}>
          لا أحداث فعلية متاحة ضمن الصلاحيات؛ لا تُستنتج أوقات الاستلام أو
          التنفيذ من الإنشاء.
        </Text>
      ) : (
        timeline.map((entry) => (
          <View key={entry.id} style={styles.group}>
            <Text style={styles.text}>
              {entry.actionLabel}
              {entry.stageLabel ? ` · ${entry.stageLabel}` : ""} ·{" "}
              {entry.actorName}
            </Text>
            <Text style={styles.muted}>
              وقت الإجراء الفعلي: {time(entry.at)} · {entry.at}
            </Text>
            <Text style={styles.muted}>
              رقم الطلب: {entry.order?.orderNumber ?? "غير متاح"} · المرجع:{" "}
              {entry.reference}
              {entry.batchId
                ? ` · الدفعة: ${entry.batchReference ?? entry.batchId}`
                : ""}
              {entry.sendCount != null ? ` · الإرسال: ${entry.sendCount}` : ""}
            </Text>
            {entry.firstPairs != null || entry.secondPairs != null ? (
              <Text style={styles.text}>
                أول: {entry.firstPairs ?? "غير مسجل"} زوج · ثانٍ:{" "}
                {entry.secondPairs ?? "غير مسجل"} زوج
              </Text>
            ) : null}
            {entry.storedPairs != null ? (
              <Text style={styles.text}>
                المخزن فعليًا: {entry.storedPairs} زوج · الحركة:{" "}
                {entry.movementIds.join("، ") || "حدث تحويل موثق"}
              </Text>
            ) : null}
            {entry.requestedPairs != null ? (
              <Text style={styles.text}>
                المطلوب: {entry.requestedPairs} زوج ·{" "}
                {pairsText(entry.requestedPairs)}
              </Text>
            ) : null}
            {Object.entries({ ...entry.productValues, ...entry.decisionValues })
              .filter(([, value]) => value != null)
              .map(([label, value]) => (
                <Text key={label} style={styles.text}>
                  {label}: {value}
                </Text>
              ))}
            <OrderEventSignature signature={entry.signature} />
            <Text style={styles.muted}>
              الحدث: {entry.eventId} · الإصدار: {entry.version}
            </Text>
          </View>
        ))
      )}
      <Text style={styles.title}>التصميم أو صورة المنتج — إلزامي</Text>
      {data.attachments?.length ? (
        <Row>
          {data.attachments.map((file: any, index: number) => (
            <Button
              key={file.key ?? index}
              title={`فتح المرفق: ${file.name ?? index + 1}`}
              secondary
              onPress={async () => {
                const result = await openOperationsFile(file.key);
                await Linking.openURL(result);
              }}
            />
          ))}
        </Row>
      ) : null}
    </View>
  );
}
