import React, { useState } from "react";
import { Text, View } from "react-native";
import type { OpData, OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import {
  Card,
  Field,
  Button,
  Select,
  Quantity,
  Signature,
  Attachments,
  Notice,
  Row,
  Empty,
} from "../operations-ui";
import {
  CustomerFields,
  gradeName,
  linesOf,
  positivePairs,
  productText,
  required,
  styles,
  variantKey,
  type PanelProps,
  type Variant,
  type useCommands,
} from "./common";

type OrderLine = {
  key: string;
  name: string;
  size: string;
  color: string;
  barcode: string;
  grade: "first" | "second";
  pairs: number;
  selected: string | null;
  query: string;
};
const newLine = (): OrderLine => ({
  key: `${Date.now()}-${Math.random()}`,
  name: "",
  size: "",
  color: "",
  barcode: "",
  grade: "first",
  pairs: 0,
  selected: null,
  query: "",
});
const grades = [
  { label: "نخب أول", value: "first" },
  { label: "نخب ثانٍ", value: "second" },
];

function LineEditor({
  line,
  variants,
  update,
  remove,
  disabled,
}: {
  line: OrderLine;
  variants: Variant[];
  update: (values: Partial<OrderLine>) => void;
  remove: () => void;
  disabled: boolean;
}) {
  const query = line.query.trim().toLocaleLowerCase("ar");
  const matches =
    query.length >= 2
      ? variants.filter((v) =>
          `${v.name} ${v.barcode} ${v.size} ${v.color}`
            .toLocaleLowerCase("ar")
            .includes(query),
        )
      : [];
  const selected = line.selected
    ? variants.find((v) => variantKey(v) === line.selected)
    : undefined;
  const manual = (values: Partial<OrderLine>) =>
    update({ ...values, selected: null });
  return (
    <View style={styles.item}>
      <Field
        label="بحث تلقائي في المخزون (حرفان فأكثر)"
        value={line.query}
        onChange={(query) => update({ query })}
        placeholder="اسم المنتج أو الباركود"
      />
      {query.length >= 2 && !line.selected ? (
        <View style={styles.stack}>
          {matches.length ? (
            matches.map((v) => (
              <Button
                key={variantKey(v)}
                title={`${productText(v)} • ${v.barcode || "بلا باركود"}`}
                onPress={() =>
                  update({
                    name: v.name,
                    size: v.size,
                    color: v.color,
                    barcode: v.barcode,
                    grade: v.grade,
                    selected: variantKey(v),
                    query: "",
                  })
                }
                secondary
                disabled={disabled}
              />
            ))
          ) : (
            <Empty text="لا يوجد متغير مطابق في المخزون. يمكنك إدخال المنتج لطلبه بانتظار الإنتاج." />
          )}
        </View>
      ) : null}
      <Row>
        <Field
          label="اسم المنتج"
          value={line.name}
          onChange={(name) => manual({ name, query: name })}
        />
        <Field
          label="المقاس"
          value={line.size}
          onChange={(size) => manual({ size })}
        />
        <Field
          label="اللون"
          value={line.color}
          onChange={(color) => manual({ color })}
        />
      </Row>
      <Row>
        <Field
          label="الباركود"
          value={line.barcode}
          onChange={(barcode) => manual({ barcode, query: barcode })}
        />
        <Select
          label="النخب"
          value={line.grade}
          onChange={(grade) => manual({ grade: grade as OrderLine["grade"] })}
          options={grades}
        />
      </Row>
      <Quantity
        label="كمية الطلب بالأزواج"
        value={line.pairs}
        onChange={(pairs) => update({ pairs })}
      />
      {selected ? (
        <Notice
          text={`المتغير المحدد: ${gradeName(selected.grade)} • المتاح الفعلي الآن ${pairsText(selected.pairs)}. تأكيد الصرف من الخادم وقت التسليم.`}
        />
      ) : (
        <Text style={styles.meta}>
          لم يُحدد متغير من المخزون؛ هذا طلب وليس بيعًا فعليًا. يسمح بطلب منتج
          غير موجود بانتظار المخزون.
        </Text>
      )}
      <Button
        title="حذف البند"
        onPress={remove}
        secondary
        danger
        disabled={disabled}
      />
    </View>
  );
}

export function OrderForm({
  record,
  snapshot,
  variants,
  commands,
  onClose,
}: {
  record?: OpRecord;
  snapshot: PanelProps["snapshot"];
  variants: Variant[];
  commands: ReturnType<typeof useCommands>;
  onClose: () => void;
}) {
  const [editBase] = useState(record);
  const [customer, setCustomer] = useState({
    name: record?.data.customer?.name || "",
    phone: record?.data.customer?.phone || "",
  });
  const [lines, setLines] = useState<OrderLine[]>(
    record
      ? linesOf(record).map((l) => ({
          ...newLine(),
          name: l.name || "",
          size: l.size || "",
          color: l.color || "",
          barcode: l.barcode || "",
          grade: l.grade === "second" ? "second" : "first",
          pairs: Number(l.pairs) || 0,
        }))
      : [newLine()],
  );
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>(
    record?.data.attachments || [],
  );
  const [validation, setValidation] = useState("");
  const commandError = commands.errorFor(["sales.save"], editBase);
  const save = async () => {
    if (!required(customer.name) || !required(customer.phone)) {
      setValidation("اسم العميل وهاتفه مطلوبان.");
      return;
    }
    if (
      !lines.length ||
      lines.some(
        (l) =>
          !required(l.name) ||
          !required(l.size) ||
          !required(l.color) ||
          !required(l.barcode) ||
          !positivePairs(l.pairs),
      )
    ) {
      setValidation(
        "أدخل منتجًا ومقاسًا ولونًا وباركودًا وكمية أزواج موجبة لكل بند.",
      );
      return;
    }
    if (new Set(lines.map(variantKey)).size !== lines.length) {
      setValidation("ادمج كميات المتغير نفسه في بند واحد بدل تكراره.");
      return;
    }
    if (!required(signature)) {
      setValidation("وقّع نسخة الطلب قبل الحفظ.");
      return;
    }
    setValidation("");
    const data: OpData = {
      customer: { name: customer.name.trim(), phone: customer.phone.trim() },
      lines: lines.map((l) => ({
        name: l.name.trim(),
        size: l.size.trim(),
        color: l.color.trim(),
        barcode: l.barcode.trim(),
        grade: l.grade,
        pairs: l.pairs,
      })),
      signature,
      attachments,
    };
    await commands.execute("sales.save", data, editBase, onClose);
  };
  return (
    <Card title={record ? `تعديل طلب ${record.reference}` : "طلب عميل جديد"}>
      <CustomerFields value={customer} onChange={setCustomer} />
      <Notice text="الطلب يرسل إلى مدير التسويق ثم المستودع. لا فاتورة ولا مبلغ في الطلب الابتدائي، ولا خصم للمخزون قبل التسليم الفعلي." />
      {lines.map((line) => (
        <LineEditor
          key={line.key}
          line={line}
          variants={variants}
          update={(values) =>
            setLines((current) =>
              current.map((l) =>
                l.key === line.key ? { ...l, ...values } : l,
              ),
            )
          }
          remove={() =>
            setLines((current) => current.filter((l) => l.key !== line.key))
          }
          disabled={commands.disabled}
        />
      ))}
      <Button
        title="إضافة منتج"
        onPress={() => setLines((current) => [...current, newLine()])}
        secondary
        disabled={commands.disabled}
      />
      <Text style={styles.meta}>توقيع صاحب الطلب</Text>
      <Signature value={signature} onChange={setSignature} />
      <Attachments value={attachments} onChange={setAttachments} />
      <Row>
        <Button title="حفظ الطلب" onPress={save} disabled={commands.disabled} />
        <Button
          title="إغلاق"
          onPress={onClose}
          secondary
          disabled={commands.disabled}
        />
      </Row>
      {validation || commandError ? (
        <Notice text={validation || commandError} tone="error" />
      ) : null}
    </Card>
  );
}
