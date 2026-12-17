import React from "react";
import { Linking, Text, View } from "react-native";
import type { OpRecord, OpSnapshot } from "../../shared/operations-model";
import { orderKindLabel, pairsText } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { orderReceiptParts } from "../../shared/operations-order-input";
import { orderTechnicalSpecifications } from "../../shared/operations-order-composition";
import { openOperationsFile } from "../../lib/operations-client";
import { Button, Row } from "../operations-ui";
import { Header, styles, time } from "./common";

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
          · المتبقي من الطلب:{" "}
          {data.remainingPairs != null
            ? pairsText(Number(data.remainingPairs))
            : "—"}
        </Text>
      ) : null}
      {data.completedAt ? (
        <Text style={styles.muted}>
          وقت إنهاء الطلب: {time(data.completedAt)}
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
  const sources: Record<string, string> = {
    warehouse: "المستودع",
    representative: "المندوب",
    custom: "تصنيع خاص / عميل",
  };
  return (
    <View style={{ gap: 6 }}>
      <Header record={record} snapshot={snapshot} />
      <Text style={styles.text}>
        نوع الأمر: {orderKindLabel(identity?.orderKind ?? data.orderKind)} ·{" "}
        {data.name} · {data.size} · {data.type}
      </Text>
      <Text style={styles.text}>
        المواصفات الفنية:{" "}
        {orderTechnicalSpecifications(data.yarnComposition) || "غير مسجلة"}
      </Text>
      <Text style={styles.text}>اسم اللون: {data.color}</Text>
      {data.colorNumber != null && data.colorNumber !== "" ? (
        <Text style={styles.text}>رقم اللون: {data.colorNumber}</Text>
      ) : null}
      <Text style={styles.text}>
        {pairsText(Number(data.pairs ?? 0))} · المصدر:{" "}
        {sources[data.source] ?? data.source}
      </Text>
      <Text style={styles.text}>
        موعد الاستلام المطلوب: {orderReceiptTime(data.dueAt)} · بتوقيت الرياض
      </Text>
      <Text style={styles.text}>
        وقت التسليم الآلي:{" "}
        {data.sentAt ? time(data.sentAt) : "لم يتم التسليم بعد"}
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
        توقيع الأمر: {data.signature ? "موثق" : "غير مسجل"} · عدد الإرسالات:{" "}
        {data.sendCount ?? 0}
      </Text>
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
