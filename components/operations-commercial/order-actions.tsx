import React, { useState } from "react";
import { Text, View } from "react-native";
import type { OpRecord } from "@/shared/operations-model";
import { PRODUCT_TYPES, pairsText } from "@/shared/operations-model";
import { orderReceiptAt } from "../../shared/operations-order-input";
import { DateField } from "../date-field";
import { TimeField } from "../time-field";
import {
  Field,
  Attachments,
  Button,
  Select,
  Quantity,
  Signature,
  Notice,
  Row,
} from "../operations-ui";
import {
  Check,
  linesOf,
  positivePairs,
  productText,
  remaining,
  required,
  styles,
  validDate,
  variantKey,
  type Variant,
  type useCommands,
} from "./common";

export function MarketingDecision({
  record,
  commands,
}: {
  record: OpRecord;
  commands: ReturnType<typeof useCommands>;
}) {
  const [signature, setSignature] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const commandError = commands.errorFor(
    ["sales.approve", "sales.reject"],
    record,
  );
  const decide = async (approved: boolean) => {
    if (!required(signature) || (!approved && !required(reason))) {
      setError("التوقيع مطلوب، والرفض يحتاج سببًا واضحًا.");
      return;
    }
    setError("");
    await commands.execute(
      approved ? "sales.approve" : "sales.reject",
      { signature, ...(!approved ? { reason: reason.trim() } : {}) },
      record,
      () => {
        setSignature("");
        setReason("");
      },
    );
  };
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>قرار مدير التسويق</Text>
      <Field label="سبب الرفض" value={reason} onChange={setReason} multiline />
      <Signature value={signature} onChange={setSignature} />
      <Row>
        <Button
          title="اعتماد وإرسال للمستودع"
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

export function MissingProduction({
  record,
  index,
  shortage,
  commands,
}: {
  record: OpRecord;
  index: number;
  shortage: number;
  commands: ReturnType<typeof useCommands>;
}) {
  const [open, setOpen] = useState(false);
  const [pairs, setPairs] = useState(shortage);
  const [dueAt, setDueAt] = useState("");
  const [receiptTime, setReceiptTime] = useState("");
  const [design, setDesign] = useState<any[]>(record.data.attachments ?? []);
  const [type, setType] = useState(PRODUCT_TYPES[0]);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const commandError = commands.errorFor(["sales.toProduction"], record, index);
  const create = async () => {
    if (
      !positivePairs(pairs) ||
      pairs > shortage ||
      !validDate(dueAt) ||
      !receiptTime ||
      !design.length ||
      !signature
    ) {
      setError(
        "حدد الكمية وتاريخ ووقت الاستلام المطلوب، وأرفق التصميم أو صورة المنتج والتوقيع.",
      );
      return;
    }
    setError("");
    await commands.execute(
      "sales.toProduction",
      {
        index,
        pairs,
        dueAt: orderReceiptAt(dueAt, receiptTime),
        type,
        signature,
        attachments: design,
      },
      record,
      () => setOpen(false),
    );
  };
  return (
    <View style={styles.stack}>
      {open ? (
        <>
          <Quantity
            label="الكمية الناقصة المطلوب إنتاجها"
            value={pairs}
            onChange={setPairs}
          />
          <DateField
            label="تاريخ الاستلام المطلوب"
            value={dueAt}
            onChange={setDueAt}
            defaultToToday={false}
          />
          <TimeField
            label="وقت الاستلام المطلوب — بتوقيت الرياض"
            value={receiptTime}
            onChange={setReceiptTime}
          />
          <Select
            label="نوع المنتج"
            value={type}
            onChange={setType}
            options={PRODUCT_TYPES.map((t) => ({ label: t, value: t }))}
          />
          <Signature value={signature} onChange={setSignature} />
          <Text style={styles.title}>التصميم أو صورة المنتج — إلزامي</Text>
          <Attachments value={design} onChange={setDesign} />
          <Row>
            <Button
              title="إنشاء أمر إنتاج مرتبط"
              onPress={create}
              disabled={commands.disabled}
            />
            <Button
              title="إلغاء"
              onPress={() => setOpen(false)}
              secondary
              disabled={commands.disabled}
            />
          </Row>
          {error || commandError ? (
            <Notice text={error || commandError} tone="error" />
          ) : null}
        </>
      ) : (
        <Button
          title="طلب إنتاج من الناقص"
          onPress={() => {
            setPairs(shortage);
            setOpen(true);
          }}
          secondary
          disabled={commands.disabled || shortage <= 0}
        />
      )}
    </View>
  );
}

export function DeliveryForm({
  record,
  variants,
  commands,
}: {
  record: OpRecord;
  variants: Variant[];
  commands: ReturnType<typeof useCommands>;
}) {
  const lines = linesOf(record);
  const [selected, setSelected] = useState<Record<number, number>>({});
  const [mode, setMode] = useState("partial");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [amount, setAmount] = useState("");
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const commandError = commands.errorFor(["sales.deliver"], record);
  const available = (index: number) =>
    Math.max(
      0,
      variants.find(
        (v) => variantKey(v) === variantKey(lines[index] as Variant),
      )?.pairs || 0,
    );
  const maximum = (index: number) =>
    Math.min(available(index), remaining(lines[index]));
  const deliver = async () => {
    const issued = Object.entries(selected).map(([index, pairs]) => ({
      index: Number(index),
      pairs,
    }));
    if (
      !issued.length ||
      issued.some((l) => !positivePairs(l.pairs) || l.pairs > maximum(l.index))
    ) {
      setError(
        "اختر البنود المتاحة وأدخل كميات فعلية لا تتجاوز المتاح أو باقي الطلب.",
      );
      return;
    }
    const byVariant = new Map<string, number>();
    for (const l of issued) {
      const key = variantKey(lines[l.index] as Variant);
      byVariant.set(key, (byVariant.get(key) || 0) + l.pairs);
    }
    if (
      [...byVariant].some(
        ([key, pairs]) =>
          pairs > (variants.find((v) => variantKey(v) === key)?.pairs || 0),
      )
    ) {
      setError("مجموع كميات المتغير نفسه يتجاوز المخزون المتاح.");
      return;
    }
    if (
      mode === "full" &&
      lines.some(
        (l, index) => remaining(l) > 0 && selected[index] !== remaining(l),
      )
    ) {
      setError("التسليم الكلي يتطلب كل الكمية المتبقية لكل البنود.");
      return;
    }
    if (
      !required(invoiceNumber) ||
      !validDate(invoiceDate) ||
      !amount.trim() ||
      !Number.isFinite(Number(amount)) ||
      Number(amount) <= 0 ||
      !signature
    ) {
      setError(
        "رقم الفاتورة وتاريخها ومبلغها الموجب والتوقيع إلزامية للتسليم النهائي.",
      );
      return;
    }
    setError("");
    await commands.execute(
      "sales.deliver",
      {
        lines: issued,
        mode,
        invoiceNumber: invoiceNumber.trim(),
        invoiceDate,
        amount: Number(amount),
        signature,
      },
      record,
      () => {
        setSelected({});
        setSignature("");
        setInvoiceNumber("");
        setInvoiceDate("");
        setAmount("");
      },
    );
  };
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>تسليم المستودع — الكميات الفعلية</Text>
      {lines.map((line, index) =>
        remaining(line) > 0 ? (
          <View key={index} style={styles.item}>
            <Check
              checked={selected[index] !== undefined}
              onChange={(checked) =>
                setSelected((current) => {
                  const next = { ...current };
                  if (checked) next[index] = maximum(index);
                  else delete next[index];
                  return next;
                })
              }
              label={productText(line)}
              disabled={commands.disabled || maximum(index) <= 0}
            />
            <Text style={styles.meta}>
              باقي الطلب: {pairsText(remaining(line))} • المتاح:{" "}
              {pairsText(available(index))}
            </Text>
            {selected[index] !== undefined ? (
              <Quantity
                label="الكمية الفعلية المصروفة الآن"
                value={selected[index]}
                onChange={(pairs) =>
                  setSelected((current) => ({ ...current, [index]: pairs }))
                }
              />
            ) : null}
          </View>
        ) : null,
      )}
      <Select
        label="نوع التسليم"
        value={mode}
        onChange={setMode}
        options={[
          { label: "جزئي", value: "partial" },
          { label: "كلي", value: "full" },
        ]}
      />
      <Row>
        <Field
          label="رقم الفاتورة النهائية"
          value={invoiceNumber}
          onChange={setInvoiceNumber}
        />
        <Field
          label="تاريخ الفاتورة"
          value={invoiceDate}
          onChange={setInvoiceDate}
          type="date"
          placeholder="YYYY-MM-DD"
        />
        <Field
          label="قيمة المفوتر فقط (ريال)"
          value={amount}
          onChange={setAmount}
          keyboardType="decimal-pad"
        />
      </Row>
      <Signature value={signature} onChange={setSignature} />
      <Notice text="لن يسجل بيعًا إلا للكميات المصروفة فعليًا وقيمة الفاتورة؛ الخادم يمنع الرصيد السالب والتكرار داخل معاملة." />
      <Button
        title="تأكيد التسليم وإصدار الفاتورة"
        onPress={deliver}
        disabled={commands.disabled || !Object.keys(selected).length}
      />
      {error || commandError ? (
        <Notice text={error || commandError} tone="error" />
      ) : null}
    </View>
  );
}
