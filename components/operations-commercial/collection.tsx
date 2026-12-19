import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "@/shared/operations-model";
import {
  Card,
  Field,
  Button,
  Select,
  Attachments,
  Signature,
  Notice,
  Empty,
  Row,
} from "../operations-ui";
import {
  CustomerFields,
  RecordMeta,
  customerKey,
  dateTime,
  money,
  required,
  styles,
  type PanelProps,
  type useCommands,
} from "./common";

const methods = [
  { label: "شبكة", value: "network" },
  { label: "تحويل", value: "transfer" },
  { label: "إيصال", value: "receipt" },
];
export function Collections({
  snapshot,
  orders,
  commands,
}: {
  snapshot: PanelProps["snapshot"];
  orders: OpRecord[];
  commands: ReturnType<typeof useCommands>;
}) {
  const customers = useMemo(
    () => [
      ...new Map(
        orders
          .filter((r) => required(r.data.customer?.name))
          .map((r) => {
            const c = {
              name: String(r.data.customer.name),
              phone: String(r.data.customer.phone || ""),
            };
            return [customerKey(c), c] as const;
          }),
      ).values(),
    ],
    [orders],
  );
  const [selected, setSelected] = useState("");
  const [customer, setCustomer] = useState({ name: "", phone: "" });
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("network");
  const [attachments, setAttachments] = useState<any[]>([]);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const commandError = commands.errorFor(["collection.save"]);
  const records = snapshot.records.filter((r) => r.kind === "collection");
  const save = async () => {
    if (
      !required(customer.name) ||
      !required(customer.phone) ||
      !amount.trim() ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0 ||
      !attachments.length ||
      !signature
    ) {
      setError(
        "اسم العميل وهاتفه والمبلغ الموجب والطريقة وسند التحصيل المرفق والتوقيع مطلوبة.",
      );
      return;
    }
    setError("");
    await commands.execute(
      "collection.save",
      {
        customer: { name: customer.name.trim(), phone: customer.phone.trim() },
        amount: Number(amount),
        method,
        attachments,
        signature,
      },
      undefined,
      () => {
        setSelected("");
        setCustomer({ name: "", phone: "" });
        setAmount("");
        setAttachments([]);
        setSignature("");
      },
    );
  };
  return (
    <Card title="التحصيل المستقل">
      <Select
        label="اختيار عميل من الطلبات الجديدة"
        value={selected}
        onChange={(value) => {
          setSelected(value);
          setCustomer(
            customers.find((c) => customerKey(c) === value) || {
              name: "",
              phone: "",
            },
          );
        }}
        options={[
          { label: "عميل مستقل / إدخال حر", value: "" },
          ...customers.map((c) => ({
            label: `${c.name}${c.phone ? ` • ${c.phone}` : ""}`,
            value: customerKey(c),
          })),
        ]}
      />
      <CustomerFields
        value={customer}
        onChange={(value) => {
          setCustomer(value);
          setSelected("");
        }}
      />
      <Row>
        <Field
          label="المبلغ المحصل (ريال)"
          value={amount}
          onChange={setAmount}
          keyboardType="decimal-pad"
        />
        <Select
          label="طريقة التحصيل"
          value={method}
          onChange={setMethod}
          options={methods}
        />
      </Row>
      <Text style={styles.meta}>أرفق سند التحصيل (إلزامي لجميع الطرق)</Text>
      <Attachments value={attachments} onChange={setAttachments} />
      <Text style={styles.meta}>توقيع التحصيل</Text>
      <Signature value={signature} onChange={setSignature} />
      <Notice text="التحصيل مستقل عن تسليم الطلب وإصدار الفاتورة ولا يزيد قيمة المبيعات." />
      <Button title="حفظ التحصيل" onPress={save} disabled={commands.disabled} />
      {error || commandError ? (
        <Notice text={error || commandError} tone="error" />
      ) : null}
      <Text style={styles.title}>سندات التحصيل الفعلية</Text>
      {!records.length ? (
        <Empty text="لا توجد سندات تحصيل في النطاق الجديد." />
      ) : (
        records.map((r) => (
          <View key={r.id} style={styles.item}>
            <Text style={styles.title}>
              {r.reference} — {r.data.customer?.name}
            </Text>
            <RecordMeta
              record={r}
              snapshot={snapshot}
              action="مراجعة السند المحفوظ وطباعته"
            />
            <Text style={styles.text}>
              {money(r.data.amount)} ريال •{" "}
              {methods.find((m) => m.value === r.data.method)?.label ||
                r.data.method}{" "}
              • {dateTime(r.createdAt)}
            </Text>
            <Text style={styles.meta}>
              المرفقات: {r.data.attachments?.length || 0} • التوقيع:{" "}
              {r.data.signature ? "موثق" : "غير مسجل"}
            </Text>
          </View>
        ))
      )}
    </Card>
  );
}
