import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import {
  Card,
  Field,
  Button,
  Select,
  Quantity,
  Signature,
  Notice,
  Empty,
  Row,
} from "../operations-ui";
import {
  CustomerFields,
  ModulePrint,
  RecordMeta,
  SendRecord,
  editable,
  money,
  number,
  positivePairs,
  productText,
  required,
  stockVariants,
  styles,
  useCommands,
  useCommercialActor,
  validDate,
  variantKey,
  type PanelProps,
} from "./common";

type ReturnFormData = {
  customer: { name: string; phone: string };
  name: string;
  size: string;
  color: string;
  barcode: string;
  grade: string;
  pairs: number;
  reason: string;
  saleId: string;
  signature: string;
};
const fresh = (): ReturnFormData => ({
  customer: { name: "", phone: "" },
  name: "",
  size: "",
  color: "",
  barcode: "",
  grade: "first",
  pairs: 0,
  reason: "",
  saleId: "",
  signature: "",
});
const grades = [
  { label: "نخب أول", value: "first" },
  { label: "نخب ثانٍ", value: "second" },
];

function ReturnEditor({
  record,
  snapshot,
  commands,
  onClose,
  canSave = true,
}: {
  record?: OpRecord;
  snapshot: PanelProps["snapshot"];
  commands: ReturnType<typeof useCommands>;
  onClose: () => void;
  canSave?: boolean;
}) {
  const [editBase] = useState(record);
  const [form, setForm] = useState<ReturnFormData>(() =>
    record
      ? ({
          ...fresh(),
          ...record.data,
          customer: {
            name: record.data.customer?.name || "",
            phone: record.data.customer?.phone || "",
          },
          signature: "",
        } as ReturnFormData)
      : fresh(),
  );
  const [error, setError] = useState("");
  const commandError = commands.errorFor(["return.save"], editBase);
  const update = (values: Partial<ReturnFormData>) =>
    setForm((current) => ({ ...current, ...values }));
  const original = [
    ...new Map(
      snapshot.records
        .filter((r) => r.kind === "invoice")
        .map((r) => {
          const id = String(
            r.data.saleId ?? r.data.salesOrderId ?? r.data.orderId ?? "",
          );
          return [
            id,
            {
              id,
              label: `${r.data.invoiceNumber || r.reference} • ${r.data.customer?.name || "—"}`,
            },
          ];
        }),
    ).values(),
  ].filter(
    (r) =>
      r.id &&
      snapshot.records.some(
        (order) => order.id === r.id && order.kind === "sales_order",
      ),
  );
  const save = async () => {
    if (!canSave) {
      setError(
        "تغيرت حالة المرتجع أو ظهرت آثار استلام؛ لا يمكن حفظ تعديل مباشر. بقي النموذج والتوقيع للمراجعة.",
      );
      return;
    }
    if (
      !required(form.customer.name) ||
      !required(form.customer.phone) ||
      !required(form.name) ||
      !required(form.size) ||
      !required(form.color) ||
      !required(form.barcode) ||
      !positivePairs(form.pairs) ||
      !required(form.reason) ||
      !form.signature
    ) {
      setError(
        "اسم العميل وهاتفه والمنتج والمقاس واللون والباركود وكمية الأزواج وسبب المرتجع والتوقيع مطلوبة.",
      );
      return;
    }
    setError("");
    await commands.execute(
      "return.save",
      {
        customer: {
          name: form.customer.name.trim(),
          phone: form.customer.phone.trim(),
        },
        name: form.name.trim(),
        size: form.size.trim(),
        color: form.color.trim(),
        barcode: form.barcode.trim(),
        grade: form.grade,
        pairs: form.pairs,
        reason: form.reason.trim(),
        ...(form.saleId ? { saleId: form.saleId } : {}),
        signature: form.signature,
      },
      editBase,
      onClose,
    );
  };
  return (
    <Card title={record ? `تعديل مرتجع ${record.reference}` : "طلب مرتجع جديد"}>
      <CustomerFields
        value={form.customer}
        onChange={(customer) => update({ customer })}
      />
      <Row>
        <Field
          label="اسم المنتج (إدخال حر)"
          value={form.name}
          onChange={(name) => update({ name })}
        />
        <Field
          label="المقاس"
          value={form.size}
          onChange={(size) => update({ size })}
        />
        <Field
          label="اللون"
          value={form.color}
          onChange={(color) => update({ color })}
        />
      </Row>
      <Row>
        <Field
          label="الباركود"
          value={form.barcode}
          onChange={(barcode) => update({ barcode })}
        />
        <Select
          label="النخب"
          value={form.grade}
          onChange={(grade) => update({ grade })}
          options={grades}
        />
      </Row>
      <Quantity
        label="كمية المرتجع بالأزواج"
        value={form.pairs}
        onChange={(pairs) => update({ pairs })}
      />
      <Field
        label="سبب المرتجع"
        value={form.reason}
        onChange={(reason) => update({ reason })}
        multiline
      />
      <Select
        label="ربط الفاتورة الأصلية (اختياري)"
        value={form.saleId}
        onChange={(saleId) => update({ saleId })}
        options={[
          { label: "لا يوجد أصل متاح", value: "" },
          ...original.map((r) => ({ label: r.label, value: r.id })),
        ]}
      />
      <Text style={styles.meta}>توقيع مقدم المرتجع</Text>
      <Signature
        value={form.signature}
        onChange={(signature) => update({ signature })}
      />
      <Notice text="هذا طلب مرتجع فقط؛ لا زيادة مخزون ولا خصم من صافي المبيعات حتى الاستلام الفعلي بالمستودع وفاتورة المرتجع." />
      {record?.status === "sent" ? (
        <Notice text="حفظ تعديل المرتجع المرسل يعيده إلى المسودة ولا يعيد إشعار المستودع تلقائيًا. أعد الإرسال صراحةً من بطاقة السجل المحدث بتوقيع إرسال جديد؛ لا تعديل بعد الاستلام أو إصدار فاتورة المرتجع." />
      ) : null}
      {!canSave ? (
        <Notice
          text="تغيرت الحالة أو ظهرت آثار استلام فعلية؛ احتُفظ بمدخلاتك وتوقيعك للمراجعة، وحفظ التعديل معطل."
          tone="warning"
        />
      ) : null}
      <Row>
        <Button
          title="حفظ طلب المرتجع"
          onPress={save}
          disabled={commands.disabled || !canSave}
        />
        <Button
          title="إغلاق"
          onPress={onClose}
          secondary
          disabled={commands.disabled}
        />
      </Row>
      {error || commandError ? (
        <Notice text={error || commandError} tone="error" />
      ) : null}
    </Card>
  );
}

function ReturnDecision({
  record,
  commands,
}: {
  record: OpRecord;
  commands: ReturnType<typeof useCommands>;
}) {
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const commandError = commands.errorFor(
    ["return.receive", "return.reject"],
    record,
  );
  const decide = async (receive: boolean) => {
    if (!signature) {
      setError("توقيع قرار المستودع إلزامي.");
      return;
    }
    if (
      receive &&
      (!required(invoiceNumber) ||
        !validDate(invoiceDate) ||
        !amount.trim() ||
        !Number.isFinite(Number(amount)) ||
        Number(amount) <= 0)
    ) {
      setError(
        "استلام المرتجع يتطلب رقم فاتورة المرتجع وتاريخها وقيمتها الموجبة.",
      );
      return;
    }
    if (!receive && !required(reason)) {
      setError("أدخل سبب رفض المرتجع.");
      return;
    }
    setError("");
    await commands.execute(
      receive ? "return.receive" : "return.reject",
      receive
        ? {
            invoiceNumber: invoiceNumber.trim(),
            invoiceDate,
            amount: Number(amount),
            signature,
          }
        : { reason: reason.trim(), signature },
      record,
      () => {
        setSignature("");
        setReason("");
      },
    );
  };
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>قرار المستودع</Text>
      <Row>
        <Field
          label="رقم فاتورة المرتجع"
          value={invoiceNumber}
          onChange={setInvoiceNumber}
        />
        <Field
          label="تاريخ فاتورة المرتجع"
          value={invoiceDate}
          onChange={setInvoiceDate}
          type="date"
          placeholder="YYYY-MM-DD"
        />
        <Field
          label="قيمة المرتجع الفعلية (ريال)"
          value={amount}
          onChange={setAmount}
          keyboardType="decimal-pad"
        />
      </Row>
      <Field
        label="سبب الرفض (للرفض فقط)"
        value={reason}
        onChange={setReason}
        multiline
      />
      <Signature value={signature} onChange={setSignature} />
      <Notice text="الاستلام يؤكد الكمية المسجلة كاملة ويضيفها إلى المخزون مرة واحدة ويخفض صافي المبيعات مرة واحدة. لا تعديل مباشر لفاتورة منفذة." />
      <Row>
        <Button
          title="استلام فعلي وإصدار فاتورة المرتجع"
          onPress={() => decide(true)}
          disabled={commands.disabled || !signature}
        />
        <Button
          title="رفض مسبب"
          onPress={() => decide(false)}
          danger
          disabled={commands.disabled || !signature || !reason.trim()}
        />
      </Row>
      {error || commandError ? (
        <Notice text={error || commandError} tone="error" />
      ) : null}
    </View>
  );
}

export function ReturnsPanel({ snapshot, run, busy }: PanelProps) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy);
  const returns = snapshot.records.filter((r) => r.kind === "return");
  const variants = useMemo(() => stockVariants(snapshot), [snapshot]);
  const [formId, setFormId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const editing = returns.find((r) => r.id === formId);
  const query = search.trim().toLocaleLowerCase("ar");
  const filtered = returns.filter(
    (r) =>
      (filter === "all" || r.status === filter) &&
      (!query ||
        `${r.reference} ${r.data.customer?.name || ""} ${productText(r.data)} ${r.data.invoiceNumber || ""}`
          .toLocaleLowerCase("ar")
          .includes(query)),
  );
  const received = returns.filter((r) =>
    ["received", "accepted", "completed", "finalized"].includes(r.status),
  );
  const invoices = snapshot.records.filter(
    (r) =>
      r.kind === "invoice" &&
      !["draft", "pending", "rejected", "cancelled", "void"].includes(r.status),
  );
  const returnedAmount = received.reduce(
    (sum, r) => sum + number(r.data.amount),
    0,
  );
  const invoiceAmount = invoices.reduce(
    (sum, r) => sum + number(r.data.amount),
    0,
  );
  const returnedPairs = snapshot.movements
    .filter((m) => m.type === "return")
    .reduce((sum, m) => sum + number(m.pairs), 0);
  if (!actor.allowed("returns"))
    return <Notice text="لا تملك صلاحية الوصول إلى المرتجعات." tone="error" />;
  return (
    <View style={styles.stack}>
      <Card title="المرتجعات وأثرها الفعلي">
        <Notice
          text={`المفوتر: ${money(invoiceAmount)} ريال • المرتجع المستلم: ${money(returnedAmount)} ريال • صافي المبيعات: ${money(invoiceAmount - returnedAmount)} ريال • الوارد الفعلي من المرتجعات: ${pairsText(returnedPairs)}. لا أثر للمسودات أو المرفوضات.`}
        />
        <Row>
          {actor.salesWriter ? (
            <Button
              title="طلب مرتجع جديد"
              onPress={() => setFormId("new")}
              disabled={commands.disabled}
            />
          ) : null}
          <Field label="بحث المرتجعات" value={search} onChange={setSearch} />
          <Select
            label="الحالة"
            value={filter}
            onChange={setFilter}
            options={[
              { label: "الكل", value: "all" },
              { label: "المسودات", value: "draft" },
              { label: "صندوق المستودع", value: "sent" },
              { label: "تم الاستلام", value: "received" },
              { label: "المرفوضة", value: "rejected" },
            ]}
          />
        </Row>
        <ModulePrint
          title="المرتجعات — الطلبات وفواتير الاستلام والحركات"
          rows={[
            ...returns,
            ...snapshot.movements.filter((m) => m.type === "return"),
          ]}
        />
      </Card>
      {formId && (formId === "new" || (editing && actor.salesEdit(editing))) ? (
        <ReturnEditor
          key={formId}
          record={editing}
          snapshot={snapshot}
          commands={commands}
          canSave={!editing || editable(editing, snapshot)}
          onClose={() => setFormId(null)}
        />
      ) : null}
      <Card title="سجلات المرتجعات والإجراء المطلوب">
        {!filtered.length ? (
          <Empty text="لا توجد مرتجعات مطابقة في النطاق الجديد." />
        ) : (
          filtered.map((record) => {
            const original = snapshot.records.find(
              (r) => r.id === record.data.saleId,
            );
            const actual = snapshot.movements.filter(
              (m) => m.type === "return" && m.recordId === record.id,
            );
            const stock = variants.find(
              (v) => variantKey(v) === variantKey(record.data as any),
            );
            const canEdit =
              editable(record, snapshot) && actor.salesEdit(record);
            return (
              <View key={record.id} style={styles.item}>
                <Text style={styles.title}>
                  {record.reference} — {record.data.customer?.name || "—"}
                </Text>
                <RecordMeta
                  record={record}
                  snapshot={snapshot}
                  action={
                    record.status === "sent"
                      ? canEdit
                        ? "قرار المستودع / تعديل قبل الاستلام ثم إعادة إرسال صريحة"
                        : "استلام المستودع أو رفض مسبب"
                      : editable(record, snapshot)
                        ? "تعديل ثم إرسال للمستودع"
                        : "مراجعة أثر المرتجع الفعلي وطباعته"
                  }
                />
                <Text style={styles.text}>
                  {productText(record.data)} • الباركود:{" "}
                  {record.data.barcode || "غير مسجل"} • المطلوب إرجاعه:{" "}
                  {pairsText(number(record.data.pairs))}
                </Text>
                <Text style={styles.meta}>
                  الفاتورة الأصلية:{" "}
                  {original
                    ? original.data.invoiceNumber || original.reference
                    : record.data.saleId || "لا يوجد ربط أصل"}
                </Text>
                <Text style={styles.meta}>
                  المستلم فعليًا حسب الحركات:{" "}
                  {pairsText(
                    actual.reduce((sum, m) => sum + number(m.pairs), 0),
                  )}{" "}
                  • الرصيد الحالي للمتغير: {pairsText(stock?.pairs || 0)}
                </Text>
                {record.data.invoiceNumber ? (
                  <Text style={styles.text}>
                    فاتورة المرتجع: {record.data.invoiceNumber} • التاريخ:{" "}
                    {record.data.invoiceDate} • القيمة الفعلية:{" "}
                    {money(record.data.amount)} ريال
                  </Text>
                ) : null}
                {canEdit ? (
                  <Row>
                    <Button
                      title={
                        record.status === "sent"
                          ? "تعديل المرسل قبل الاستلام"
                          : "تعديل المرتجع"
                      }
                      onPress={() => setFormId(record.id)}
                      secondary
                      disabled={commands.disabled}
                    />
                    <SendRecord
                      key={`send:${record.id}`}
                      record={record}
                      title={
                        record.status === "sent"
                          ? "إعادة إرسال وإشعار المستودع"
                          : record.status === "rejected"
                            ? "إعادة الإرسال للمستودع"
                            : "إرسال للمستودع"
                      }
                      commands={commands}
                    />
                  </Row>
                ) : null}
                {record.status === "sent" && actor.salesEdit(record) ? (
                  !canEdit ? (
                    <SendRecord
                      key={`send:${record.id}`}
                      record={record}
                      title="إعادة إشعار المستودع"
                      commands={commands}
                    />
                  ) : null
                ) : null}
                {record.status === "sent" && actor.warehouse ? (
                  <ReturnDecision
                    key={`${record.id}:${record.version}`}
                    record={record}
                    commands={commands}
                  />
                ) : null}
                <Text style={styles.meta}>
                  التوقيع: {record.data.signature ? "موثق" : "غير مسجل"}
                </Text>
              </View>
            );
          })
        )}
      </Card>
    </View>
  );
}
