import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord, OpSnapshot } from "../../shared/operations-model";
import { orderKindLabel, pairsText } from "../../shared/operations-model";
import { productionOrderIdentity } from "../../shared/operations-order-tracking";
import { Button } from "../operations-ui";
import { Header, styles, time } from "./common";
import { OrderDetails } from "./order-details";

export function ProductionFields({
  fields,
}: {
  fields: { label: string; value: unknown; ltr?: boolean }[];
}) {
  return (
    <View
      style={{
        direction: "rtl",
        flexDirection: "row",
        flexWrap: "wrap",
        gap: 8,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      {fields.map(({ label, value, ltr }) => (
        <View
          key={label}
          accessibilityLabel={label}
          style={{
            direction: "rtl",
            borderWidth: 1,
            borderColor: "#DDE5DF",
            borderRadius: 8,
            backgroundColor: "#F8FAF9",
            paddingHorizontal: 10,
            paddingVertical: 7,
            gap: 3,
            flexGrow: 1,
            flexBasis: 150,
            minWidth: 120,
            maxWidth: "100%",
          }}
        >
          <Text style={styles.muted}>{label}</Text>
          <Text
            selectable
            style={[styles.text, { writingDirection: ltr ? "ltr" : "rtl" }]}
          >
            {value == null || String(value).trim() === ""
              ? "غير مسجل"
              : String(value)}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Immutable execution identity; full authorized order details and audit stay available. */
export function ProductionOrderFields({
  record,
  snapshot,
  machineNames,
  shiftName,
}: {
  record: OpRecord;
  snapshot: OpSnapshot;
  machineNames?: string;
  shiftName?: string;
}) {
  const [details, setDetails] = useState(false);
  const identity = productionOrderIdentity(snapshot.records, record);
  const order =
    record.kind === "production_order"
      ? record
      : snapshot.records.find(
          (item) =>
            item.kind === "production_order" && item.id === record.data.orderId,
        );
  const data = record.data;
  const batch = record.kind === "batch";
  const plan = data.sourceKind === "plan";
  const quantity = plan ? data.sourcePairs : batch ? (order?.data.pairs ?? data.orderPairs) : data.pairs;
  const date = (value: unknown) => (value ? time(value) : null);
  const status =
    (
      {
        sent: batch ? "مرسل للروسو" : "مستلم للتنفيذ",
        running: "قيد الإنتاج",
        finished: "منتهٍ ينتظر الروسو",
        completed: "منتهي",
      } as Record<string, string>
    )[record.status] ?? record.status;
  return (
    <View style={{ direction: "rtl", gap: 8 }}>
      <ProductionFields
        fields={[
          { label: plan ? "رقم خطة الإنتاج" : "رقم أمر الإنتاج", value: plan ? data.sourceReference : identity?.orderNumber, ltr: true },
          {
            label: plan ? "تاريخ خطة الإنتاج" : "تاريخ أمر الإنتاج",
            value: date(plan ? data.sourceDate : identity?.orderDate),
            ltr: true,
          },
          ...(batch
            ? [{ label: "رقم الدفعة", value: record.reference, ltr: true }]
            : []),
          { label: "المنتج", value: data.name ?? data.productSnapshot?.name },
          {
            label: "المقاس",
            value: data.size ?? data.productSnapshot?.size,
            ltr: true,
          },
          {
            label: "اسم اللون",
            value: data.color ?? data.productSnapshot?.color,
          },
          {
            label: "رقم اللون",
            value: data.colorNumber ?? data.productSnapshot?.colorNumber,
            ltr: true,
          },
          {
            label: plan ? "كمية خطة الإنتاج" : "كمية أمر الإنتاج",
            value:
              Number.isSafeInteger(quantity) && quantity >= 0
                ? pairsText(quantity)
                : null,
          },
          {
            label: "تصنيف الأمر",
            value:
              (identity?.orderKind ?? data.orderKind)
                ? orderKindLabel(identity?.orderKind ?? data.orderKind)
                : null,
          },
          ...(plan ? [{ label: "إصدار اعتماد الخطة", value: data.planApprovedVersion }] : []),
          { label: "نوع المنتج", value: data.type },
          {
            label: "الماكينة",
            value:
              machineNames ??
              snapshot.records.find(
                (item) => item.kind === "machine" && item.id === data.machineId,
              )?.data.name ??
              data.machineId,
          },
          {
            label: "الوردية",
            value:
              shiftName ??
              snapshot.records.find(
                (item) => item.kind === "shift" && item.id === data.shiftId,
              )?.data.name ??
              data.shiftId,
          },
          { label: "الحالة", value: status },
          {
            label: "المسؤول",
            value:
              snapshot.staff.find(
                (person) => person.id === (record.assigneeId ?? record.ownerId),
              )?.name ?? (record.assigneeId ? `#${record.assigneeId}` : null),
          },
          {
            label: "وقت تسليم الأمر",
            value: date(order?.data.sentAt),
            ltr: true,
          },
          {
            label: "وقت استلام الأمر",
            value: date(order?.data.receivedAt),
            ltr: true,
          },
          {
            label: "موعد الاستلام المطلوب",
            value: date(order?.data.dueAt),
            ltr: true,
          },
          ...(batch
            ? [
                {
                  label: "بداية التشغيل",
                  value: date(data.startedAt),
                  ltr: true,
                },
                {
                  label: "نهاية التشغيل",
                  value: date(data.endedAt),
                  ltr: true,
                },
              ]
            : []),
          { label: "آخر إجراء", value: date(record.updatedAt), ltr: true },
        ]}
      />
      <Button
        title={
          details
            ? "إخفاء التفاصيل الكاملة والتتبع"
            : "فتح التفاصيل الكاملة والتتبع"
        }
        secondary
        onPress={() => setDetails(!details)}
      />
      {details ? (
        <View style={{ gap: 8 }}>
          <Header record={record} snapshot={snapshot} />
          {order ? (
            <OrderDetails record={order} snapshot={snapshot} />
          ) : (
            <Text style={styles.muted}>
              تفاصيل مصدر الإنتاج غير متاحة ضمن السجلات المصرح بها؛ تبقى هوية الدفعة
              المحفوظة معروضة.
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
