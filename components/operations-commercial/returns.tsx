import React, { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type {
  OpCommand,
  OpData,
  OpRecord,
  OpSnapshot,
} from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import { operationsSignatureError } from "@/shared/operations-order-approval";
import {
  buildCommercialReports,
  commercialBusinessDate,
} from "@/shared/operations-commercial-reports";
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
  printRecords,
} from "../operations-ui";
import {
  CommandConfirmation,
  CustomerFields,
  RecordMeta,
  SendRecord,
  dateTime,
  editable,
  gradeName,
  money,
  number,
  positivePairs,
  productText,
  required,
  stockVariants,
  styles,
  useCommands,
  useCommercialActor,
  useCommercialSession,
  validDate,
  variantKey,
  type PanelProps,
} from "./common";

type ReturnsPanelProps = PanelProps & { warehouseOnly?: boolean };
const receivedStatuses = ["received", "accepted", "completed", "finalized"];
const stable = (value: any): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
};
const timestamp = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));
const productFields = [
  "name",
  "size",
  "color",
  "colorNumber",
  "barcode",
  "grade",
  "pairs",
];
const returnProduct = (data: OpData) =>
  `${productText(data)}${data.colorNumber != null && String(data.colorNumber).trim() ? ` • رقم اللون: ${data.colorNumber}` : ""}`;

/** Only evidence returned by the existing command can confirm a receipt. This never writes a movement. */
function confirmReturnResponse(
  result: any,
  command: OpCommand,
  before: OpSnapshot,
  actorId?: number,
) {
  const fail = (): never => {
    throw new Error(
      "تعذر تأكيد إجراء المرتجع من الخادم؛ احتُفظ بالحقول والتوقيع. حدّث السجل وراجعه قبل إعادة المحاولة.",
    );
  };
  const saved = result?.record as OpRecord | undefined;
  const base = before.records.find((record) => record.id === command.id);
  if (
    !saved ||
    saved.kind !== "return" ||
    !saved.id ||
    !saved.reference ||
    !saved.data ||
    !Number.isSafeInteger(saved.version) ||
    saved.version < 1 ||
    !timestamp(saved.updatedAt) ||
    typeof result.idempotent !== "boolean" ||
    (command.id &&
      (saved.id !== command.id || saved.version <= (command.version ?? 0)))
  )
    return fail();
  const state = result.state;
  const snapshot = result.snapshot;
  if (
    !state ||
    !snapshot ||
    !Number.isSafeInteger(state.revision) ||
    state.revision !== snapshot.revision ||
    state.revision < before.revision ||
    (!result.idempotent && state.revision <= before.revision) ||
    !timestamp(snapshot.serverTime) ||
    !Array.isArray(snapshot.permissions) ||
    !Array.isArray(snapshot.staff)
  )
    return fail();
  for (const ledger of [state, snapshot]) {
    if (
      !Array.isArray(ledger.records) ||
      !Array.isArray(ledger.events) ||
      !Array.isArray(ledger.movements)
    )
      return fail();
    const copies = ledger.records.filter(
      (record: OpRecord) => record.id === saved.id,
    );
    const events = ledger.events.filter(
      (event: any) => event.key === command.key,
    );
    if (
      copies.length !== 1 ||
      stable(copies[0]) !== stable(saved) ||
      events.length !== 1
    )
      return fail();
    const event = events[0];
    if (
      event.action !== command.action ||
      event.recordId !== saved.id ||
      event.recordKind !== "return" ||
      event.actorId !== actorId ||
      event.signature !== command.data.signature ||
      !timestamp(event.at) ||
      !Number.isSafeInteger(event.version) ||
      event.version > saved.version ||
      stable(event.snapshot?._command) !== stable(command)
    )
      return fail();
    if (command.action === "return.receive") {
      const movements = ledger.movements.filter(
        (movement: any) =>
          movement.type === "return" && movement.recordId === saved.id,
      );
      if (movements.length !== 1 || !base) return fail();
      const movement = movements[0];
      if (
        movement.actorId !== actorId ||
        movement.key?.split("#movement-")[0] !== command.key ||
        movement.at !== event.at ||
        productFields.some(
          (field) => stable(movement[field]) !== stable(base.data[field]),
        ) ||
        !positivePairs(movement.pairs)
      )
        return fail();
    } else {
      // Saving, sending and rejecting are never inventory receipts.
      if (stable(ledger.movements) !== stable(before.movements)) return fail();
    }
  }
  if (
    base &&
    command.action !== "return.save" &&
    productFields.some(
      (field) => stable(saved.data[field]) !== stable(base.data[field]),
    )
  )
    return fail();
  const data = command.data;
  if (
    command.action === "return.receive" &&
    (saved.status !== "received" ||
      saved.data.invoiceNumber !== data.invoiceNumber ||
      saved.data.invoiceDate !== data.invoiceDate ||
      saved.data.amount !== data.amount ||
      saved.data.receiveSignature !== data.signature ||
      !timestamp(saved.data.receivedAt))
  )
    return fail();
  if (
    command.action === "return.reject" &&
    (saved.status !== "rejected" ||
      saved.data.reason !== data.reason ||
      saved.data.rejectionSignature !== data.signature)
  )
    return fail();
  if (
    command.action === "return.send" &&
    (saved.status !== "sent" ||
      saved.data.signature !== data.signature ||
      !timestamp(saved.data.sentAt))
  )
    return fail();
  if (
    command.action === "return.save" &&
    (saved.status !== "draft" ||
      Object.keys(data).some(
        (field) => stable(saved.data[field]) !== stable(data[field]),
      ))
  )
    return fail();
}

function returnMovements(snapshot: OpSnapshot, ids: Set<string>) {
  const incoming = snapshot.movements.filter(
    (movement) => movement.type === "return" && ids.has(movement.recordId),
  );
  const originalIds = new Set(incoming.map((movement) => movement.id));
  const corrections = new Set(
    snapshot.records
      .filter(
        (record) =>
          record.kind === "correction" &&
          record.status === "applied" &&
          ids.has(String(record.data.originalId ?? record.data.targetId)),
      )
      .map((record) => record.id),
  );
  return snapshot.movements.filter(
    (movement) =>
      incoming.includes(movement) ||
      (["correction_in", "correction_out"].includes(movement.type) &&
        (originalIds.has(movement.originalMovementId || "") ||
          corrections.has(movement.recordId))),
  );
}

function ReturnReports({
  snapshot,
  records,
  busy,
}: {
  snapshot: OpSnapshot;
  records: OpRecord[];
  busy: boolean;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [printing, setPrinting] = useState(false);
  const through = commercialBusinessDate(snapshot.serverTime);
  const valid =
    !!through &&
    (!from || validDate(from)) &&
    (!to || validDate(to)) &&
    (!from || !to || from <= to);
  const print = async () => {
    if (!valid || printing || busy || !through) return;
    setPrinting(true);
    setError("");
    try {
      const end = to || through;
      const start = from || "1900-01-01";
      const within = (value: unknown) => {
        const date = commercialBusinessDate(value);
        return !!date && date >= start && date <= end;
      };
      const ids = new Set(records.map((record) => record.id));
      const rows: Record<string, any>[] = records
        .filter((record) => within(record.data.invoiceDate || record.createdAt))
        .map((record) => ({
          النوع: "طلب / فاتورة مرتجع",
          المرجع: record.reference,
          الحالة:
            record.status === "sent"
              ? "بانتظار قرار المستودع"
              : receivedStatuses.includes(record.status)
                ? "تم الاستلام"
                : record.status === "rejected"
                  ? "مرفوض"
                  : record.status,
          التاريخ: record.data.invoiceDate || record.createdAt,
          العميل: record.data.customer?.name || "غير مسجل",
          المنتج: record.data.name,
          المقاس: record.data.size,
          اللون: record.data.color,
          "رقم اللون": record.data.colorNumber || "غير مسجل",
          الباركود: record.data.barcode,
          النخب: gradeName(record.data.grade),
          "المطلوب (زوج)": record.data.pairs,
          الفاتورة: record.data.invoiceNumber || "لم تستلم",
          "قيمة الأصل (ريال)": record.data.amount ?? "غير منفذ",
          السبب: record.data.reason || "—",
          الإصدار: record.version,
        }));
      for (const event of snapshot.events.filter(
        (event) => ids.has(event.recordId) && within(event.at),
      ))
        rows.push({
          النوع: "إجراء موثق",
          المرجع:
            records.find((record) => record.id === event.recordId)?.reference ||
            event.recordId,
          الإجراء:
            (
              {
                "return.save": "حفظ طلب",
                "return.send": "إرسال للمستودع",
                "return.receive": "استلام فعلي",
                "return.reject": "رفض",
              } as Record<string, string>
            )[event.action] || event.action,
          الوقت: dateTime(event.at),
          المسؤول: event.actorName,
          الإصدار: event.version,
          التوقيع: event.signature ? "موثق" : "غير مسجل",
          المنتج: event.snapshot.name,
          المقاس: event.snapshot.size,
          اللون: event.snapshot.color,
          "رقم اللون": event.snapshot.colorNumber || "غير مسجل",
          "الكمية (زوج)": event.snapshot.pairs,
          السبب: event.snapshot.reason || "—",
        });
      for (const movement of returnMovements(snapshot, ids).filter((movement) =>
        within(movement.at),
      ))
        rows.push({
          النوع:
            movement.type === "return"
              ? "حركة مرتجع فعلية"
              : "حركة تصحيح فعلية",
          الحركة: movement.id,
          "حركة الأصل": movement.originalMovementId || "—",
          المرجع: movement.recordId,
          الوقت: dateTime(movement.at),
          المسؤول:
            snapshot.staff.find((person) => person.id === movement.actorId)
              ?.name || `#${movement.actorId}`,
          المنتج: movement.name,
          المقاس: movement.size,
          اللون: movement.color,
          "رقم اللون": movement.colorNumber || "غير مسجل",
          الباركود: movement.barcode,
          النخب: gradeName(movement.grade),
          "الأثر (زوج)":
            movement.type === "correction_out"
              ? -Math.abs(movement.pairs)
              : movement.pairs,
        });
      const stock = stockVariants({
        ...snapshot,
        movements: snapshot.movements.filter((movement) => {
          const date = commercialBusinessDate(movement.at);
          return !!date && date <= end;
        }),
      });
      for (const variant of stock.filter((variant) =>
        records.some(
          (record) => variantKey(variant) === variantKey(record.data as any),
        ),
      ))
        rows.push({
          النوع: "رصيد فعلي تراكمي حتى نهاية الفترة — لا يضاف للمجاميع الحركية",
          التاريخ: end,
          المنتج: variant.name,
          المقاس: variant.size,
          اللون: variant.color,
          "رقم اللون": variant.colorNumber || "غير مسجل",
          الباركود: variant.barcode,
          النخب: gradeName(variant.grade),
          "الرصيد (زوج)": variant.pairs,
        });
      if (
        snapshot.permissions.some((permission) =>
          ["sales", "reports", "kpis"].includes(permission),
        )
      ) {
        const report = buildCommercialReports(snapshot, start, end);
        for (const row of report.sections.find(
          (section) => section.id === "commercialReturns",
        )?.rows || [])
          rows.push({ النوع: "حقيقة مالية / تصحيح موثق", ...row.values });
        rows.push({
          النوع: "مجاميع مالية مع التصحيحات — لا تجمع قيم الأصول أعلاه مجددًا",
          "المفوتر (ريال)": report.totals.invoiceAmount,
          "المرتجعات (ريال)": report.totals.returnAmount,
          "صافي المبيعات (ريال)": report.totals.netSalesAmount,
        });
      }
      await printRecords(
        "مرتجعات المستودع — الطلبات والاستلام والحركات والأرصدة والتصحيحات",
        rows,
        from || undefined,
        end,
      );
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "تعذرت طباعة تقرير المرتجعات.",
      );
    } finally {
      setPrinting(false);
    }
  };
  return (
    <View style={styles.stack}>
      <Row>
        <Field
          label="طباعة من (اختياري)"
          value={from}
          onChange={setFrom}
          type="date"
        />
        <Field label="إلى (اختياري)" value={to} onChange={setTo} type="date" />
        <Button
          title="طباعة تقرير المرتجعات والحركات والأرصدة"
          onPress={print}
          secondary
          disabled={busy || printing || !valid}
        />
      </Row>
      {error ? <Notice text={error} tone="error" /> : null}
    </View>
  );
}

type ReturnFormData = {
  customer: { name: string; phone: string };
  name: string;
  size: string;
  color: string;
  colorNumber: string;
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
  colorNumber: "",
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
  snapshot: OpSnapshot;
  commands: ReturnType<typeof useCommands>;
  onClose: () => void;
  canSave?: boolean;
}) {
  const [editBase] = useState(record);
  const [form, setForm] = useState<ReturnFormData>(() =>
    record
      ? {
          ...fresh(),
          ...record.data,
          customer: {
            name: record.data.customer?.name || "",
            phone: record.data.customer?.phone || "",
          },
          signature: "",
        }
      : fresh(),
  );
  const [error, setError] = useState("");
  const stale =
    !!editBase &&
    (!record ||
      editBase.id !== record.id ||
      editBase.version !== record.version);
  useEffect(() => {
    setForm((current) => ({ ...current, signature: "" }));
  }, [record?.id, record?.version]);
  const update = (values: Partial<ReturnFormData>) => {
    setError("");
    setForm((current) => ({ ...current, signature: "", ...values }));
  };
  const original = [
    ...new Map(
      snapshot.records
        .filter((record) => record.kind === "invoice")
        .map((invoice) => {
          const id = String(
            invoice.data.saleId ??
              invoice.data.salesOrderId ??
              invoice.data.orderId ??
              "",
          );
          return [
            id,
            {
              id,
              label: `${invoice.data.invoiceNumber || invoice.reference} • ${invoice.data.customer?.name || "—"}`,
            },
          ];
        }),
    ).values(),
  ].filter(
    (row) =>
      row.id &&
      snapshot.records.some(
        (record) => record.kind === "sales_order" && record.id === row.id,
      ),
  );
  const save = async () => {
    if (!canSave || stale) {
      setError(
        "تغيرت نسخة المرتجع أو حالته؛ أغلق النموذج وراجع السجل قبل تعديل النسخة الحالية.",
      );
      return;
    }
    const signatureError = operationsSignatureError(form.signature);
    if (
      ![
        form.customer.name,
        form.customer.phone,
        form.name,
        form.size,
        form.color,
        form.barcode,
        form.reason,
      ].every(required) ||
      !positivePairs(form.pairs) ||
      signatureError
    ) {
      setError(
        signatureError ||
          "اسم العميل وهاتفه والمنتج والمقاس واللون والباركود وكمية الأزواج وسبب المرتجع مطلوبة، ثم التوقيع أخيرًا.",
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
        colorNumber: String(form.colorNumber ?? "").trim(),
        barcode: form.barcode.trim(),
        grade: form.grade,
        pairs: form.pairs,
        reason: form.reason.trim(),
        ...(form.saleId ? { saleId: form.saleId } : {}),
        signature: form.signature.trim(),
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
      <Field label="رقم اللون (اختياري)" value={form.colorNumber ?? ""} onChange={(colorNumber) => update({ colorNumber })} />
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
          ...original.map((row) => ({ label: row.label, value: row.id })),
        ]}
      />
      <Notice text="هذا طلب مرتجع فقط؛ لا زيادة مخزون ولا خصم من صافي المبيعات حتى الاستلام الفعلي بالمستودع وفاتورة المرتجع." />
      {record?.status === "sent" ? (
        <Notice text="حفظ تعديل المرسل يعيده لمسودة؛ أعد الإرسال صراحةً بتوقيع جديد. لا تعديل بعد الاستلام أو إصدار فاتورة المرتجع." />
      ) : null}
      {!canSave || stale ? (
        <Notice
          text="تغيرت نسخة المرتجع أو حالته؛ حفظ التعديل معطل حتى إغلاق النموذج ومراجعة النسخة الحالية."
          tone="warning"
        />
      ) : null}
      <Text style={styles.meta}>الخطوة الأخيرة — توقيع مقدم المرتجع</Text>
      <Signature
        value={stale ? "" : form.signature}
        onChange={(signature) =>
          setForm((current) => ({ ...current, signature }))
        }
      />
      <Row>
        <Button
          title="حفظ طلب المرتجع"
          onPress={save}
          disabled={commands.disabled || !canSave || stale}
        />
        <Button
          title="إغلاق"
          onPress={onClose}
          secondary
          disabled={commands.disabled}
        />
      </Row>
      {error || commands.errorFor(["return.save"], editBase) ? (
        <Notice
          text={error || commands.errorFor(["return.save"], editBase)}
          tone="error"
        />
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
  const [base, setBase] = useState(record);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const [decision, setDecision] = useState<"receive" | "reject" | null>(null);
  const [error, setError] = useState("");
  const stale = base.id !== record.id || base.version !== record.version;
  useEffect(() => {
    setSignature("");
  }, [record.id, record.version]);
  const mutate = (work: () => void) => {
    setSignature("");
    setError("");
    work();
  };
  const choose = (value: "receive" | "reject") =>
    mutate(() => {
      setBase(record);
      setDecision(value);
    });
  const decide = async () => {
    const signatureError = operationsSignatureError(signature);
    if (!decision || stale || signatureError) {
      setError(
        stale
          ? "تغيرت نسخة المرتجع؛ راجع القرار ووقّع النسخة الحالية."
          : signatureError || "اختر القرار أولًا ثم وقّع.",
      );
      return;
    }
    if (
      decision === "receive" &&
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
    if (decision === "reject" && !required(reason)) {
      setError("أدخل سبب رفض المرتجع.");
      return;
    }
    setError("");
    await commands.execute(
      decision === "receive" ? "return.receive" : "return.reject",
      decision === "receive"
        ? {
            invoiceNumber: invoiceNumber.trim(),
            invoiceDate,
            amount: Number(amount),
            signature: signature.trim(),
          }
        : { reason: reason.trim(), signature: signature.trim() },
      base,
      () => {
        setSignature("");
        setReason("");
        setDecision(null);
      },
    );
  };
  return (
    <View style={styles.stack}>
      <Text style={styles.title}>قرار المستودع</Text>
      <Row>
        <Button
          title="استلام فعلي وإصدار فاتورة المرتجع"
          onPress={() => choose("receive")}
          secondary
          disabled={commands.disabled}
        />
        <Button
          title="رفض مسبب"
          onPress={() => choose("reject")}
          secondary
          disabled={commands.disabled}
        />
      </Row>
      {decision ? (
        <>
          {decision === "receive" ? (
            <Row>
              <Field
                label="رقم فاتورة المرتجع"
                value={invoiceNumber}
                onChange={(value) => mutate(() => setInvoiceNumber(value))}
              />
              <Field
                label="تاريخ فاتورة المرتجع"
                value={invoiceDate}
                onChange={(value) => mutate(() => setInvoiceDate(value))}
                type="date"
                placeholder="YYYY-MM-DD"
              />
              <Field
                label="قيمة المرتجع الفعلية (ريال)"
                value={amount}
                onChange={(value) => mutate(() => setAmount(value))}
                keyboardType="decimal-pad"
              />
            </Row>
          ) : (
            <Field
              label="سبب الرفض (للرفض فقط)"
              value={reason}
              onChange={(value) => mutate(() => setReason(value))}
              multiline
            />
          )}
          <Notice
            text={
              decision === "receive"
                ? `راجع الكمية المسجلة: ${pairsText(number(record.data.pairs))}. الاستلام الكامل وحده يضيف حركة مخزون واحدة وفاتورة مرتجع واحدة؛ لا ينشئ فتح النموذج أو التوقيع حركة.`
                : "الرفض المسبب يحفظ القرار فقط، بلا زيادة مخزون أو فاتورة مرتجع."
            }
          />
          {stale ? (
            <Notice
              text="تغيرت نسخة المرتجع؛ اختر القرار مجددًا لمراجعة النسخة الحالية والتوقيع من جديد."
              tone="error"
            />
          ) : null}
          <Text style={styles.meta}>الخطوة الأخيرة — توقيع قرار المستودع</Text>
          <Signature value={stale ? "" : signature} onChange={setSignature} />
          <Row>
            <Button
              title={
                decision === "receive"
                  ? "تأكيد استلام المرتجع"
                  : "تأكيد رفض المرتجع"
              }
              onPress={decide}
              danger={decision === "reject"}
              disabled={
                commands.disabled ||
                stale ||
                operationsSignatureError(signature) !== null
              }
            />
            <Button
              title="إلغاء قرار المرتجع"
              onPress={() => {
                setDecision(null);
                setSignature("");
              }}
              secondary
              disabled={commands.disabled}
            />
          </Row>
          {error ||
          commands.errorFor(["return.receive", "return.reject"], base) ? (
            <Notice
              text={
                error ||
                commands.errorFor(["return.receive", "return.reject"], base)
              }
              tone="error"
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** Both entrances share the same authorized ledger. A session transition remounts all signed UI. */
export function ReturnsPanel(props: ReturnsPanelProps) {
  const session = useCommercialSession();
  return (
    <ReturnsWorkspace
      key={`${props.warehouseOnly ? "warehouse" : "returns"}:${session}`}
      {...props}
      session={session}
    />
  );
}
function ReturnsWorkspace({
  snapshot,
  accountingSnapshot,
  run,
  busy,
  session,
  warehouseOnly = false,
}: ReturnsPanelProps & { session: string }) {
  const actor = useCommercialActor(snapshot);
  const financial = accountingSnapshot ?? snapshot;
  const current = useRef({ snapshot, session, actorId: actor.user?.id });
  current.current = { snapshot, session, actorId: actor.user?.id };
  const retryKeys = useRef(new Map<string, string>());
  const checkedRun = async (command: OpCommand) => {
    if (current.current.session !== session)
      throw new Error("تغيرت الجلسة؛ راجع المرتجع ووقّع من الحساب الحالي.");
    const before = current.current.snapshot;
    const record = command.id
      ? before.records.find((record) => record.id === command.id)
      : undefined;
    if (command.id && (!record || record.version !== command.version))
      throw new Error("تغيرت نسخة المرتجع؛ راجع السجل ووقّع من جديد.");
    const signatureError = operationsSignatureError(command.data.signature);
    if (signatureError) throw new Error(signatureError);
    const fingerprint = stable({
      action: command.action,
      id: command.id,
      version: command.version,
      data: command.data,
    });
    const effective = {
      ...command,
      key: retryKeys.current.get(fingerprint) || command.key,
    };
    retryKeys.current.set(fingerprint, effective.key);
    const result = await run(effective);
    if (current.current.session !== session)
      throw new Error(
        "تغيرت الجلسة أثناء الإجراء؛ لا يعرض تأكيد الحساب السابق.",
      );
    confirmReturnResponse(result, effective, before, current.current.actorId);
    const latest = command.id
      ? current.current.snapshot.records.find((row) => row.id === command.id)
      : undefined;
    if (
      record &&
      (!latest ||
        (latest.version !== record.version &&
          stable(latest) !== stable(result.record)))
    )
      throw new Error(
        "تغيرت نسخة المرتجع أثناء الإجراء؛ لم يعرض تأكيد قديم. احتُفظ بالحقول للمراجعة.",
      );
    retryKeys.current.delete(fingerprint);
    return result;
  };
  const commands = useCommands(checkedRun, busy, session);
  const [formId, setFormId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const returns = [
    ...new Map(
      [...financial.records, ...snapshot.records]
        .filter((record) => record.kind === "return")
        .map((record) => [record.id, record]),
    ).values(),
  ].filter((record) => !warehouseOnly || record.status !== "draft");
  const variants = useMemo(() => stockVariants(financial), [financial]);
  const through = commercialBusinessDate(financial.serverTime);
  const summary = useMemo(
    () =>
      through &&
      financial.permissions.some((permission) =>
        ["sales", "reports", "kpis"].includes(permission),
      )
        ? buildCommercialReports(financial, "1900-01-01", through).totals
        : null,
    [financial, through],
  );
  const editing = snapshot.records.find(
    (record) => record.kind === "return" && record.id === formId,
  );
  const query = search.trim().toLocaleLowerCase("ar");
  const filtered = returns.filter(
    (record) =>
      (filter === "all" || record.status === filter) &&
      (!query ||
        `${record.reference} ${record.data.customer?.name || ""} ${returnProduct(record.data)} ${record.data.invoiceNumber || ""}`
          .toLocaleLowerCase("ar")
          .includes(query)),
  );
  const relatedMovements = returnMovements(
    financial,
    new Set(returns.map((record) => record.id)),
  );
  const incoming = relatedMovements
    .filter((movement) => movement.type === "return")
    .reduce((sum, movement) => sum + number(movement.pairs), 0);
  const correction = relatedMovements
    .filter((movement) => movement.type !== "return")
    .reduce(
      (sum, movement) =>
        sum +
        (movement.type === "correction_out"
          ? -Math.abs(number(movement.pairs))
          : number(movement.pairs)),
      0,
    );
  if (!actor.allowed("returns") || (warehouseOnly && !actor.warehouse))
    return <Notice text="لا تملك صلاحية الوصول إلى المرتجعات." tone="error" />;
  return (
    <View style={[styles.stack, { direction: "rtl" }]}>
      <Card
        title={
          warehouseOnly
            ? "مرتجعات المستودع والمخزون الفعلي"
            : "المرتجعات وأثرها الفعلي"
        }
      >
        <Notice
          text={
            summary
              ? `المفوتر: ${money(summary.invoiceAmount)} ريال • المرتجع المستلم بعد التصحيحات: ${money(summary.returnAmount)} ريال • صافي المبيعات: ${money(summary.netSalesAmount)} ريال. يشمل التصحيحات الموثقة حتى ${through}.`
              : "لا يتوفر تاريخ خادم أو نطاق مالي مخوّل لتأكيد المجاميع؛ لا تعرض مبالغ غير مؤكدة كأصفار."
          }
        />
        <Notice
          text={`الوارد الفعلي من المرتجعات: ${pairsText(incoming)} • تصحيح كمي موثق: ${correction} زوج. لا أثر للمسودات أو المرفوضات ولا تنشئ القراءة حركة مخزون.`}
        />
        <Row>
          {!warehouseOnly && actor.salesWriter ? (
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
              ...(!warehouseOnly
                ? [{ label: "المسودات", value: "draft" }]
                : []),
              { label: "صندوق المستودع", value: "sent" },
              { label: "تم الاستلام", value: "received" },
              { label: "المرفوضة", value: "rejected" },
            ]}
          />
        </Row>
        <ReturnReports
          snapshot={financial}
          records={returns}
          busy={commands.disabled}
        />
      </Card>
      {!warehouseOnly &&
      formId &&
      (formId === "new" || (editing && actor.salesEdit(editing))) ? (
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
            const operational = snapshot.records.find(
              (row) => row.kind === "return" && row.id === record.id,
            );
            const original = financial.records.find(
              (row) => row.id === record.data.saleId,
            );
            const actual = relatedMovements.filter(
              (movement) =>
                movement.type === "return" && movement.recordId === record.id,
            );
            const actualIds = new Set(actual.map((movement) => movement.id));
            const adjustments = relatedMovements.filter(
              (movement) =>
                movement.type !== "return" &&
                (actualIds.has(movement.originalMovementId || "") ||
                  financial.records.some(
                    (row) =>
                      row.id === movement.recordId &&
                      row.kind === "correction" &&
                      (row.data.originalId === record.id ||
                        row.data.targetId === record.id),
                  )),
            );
            const stock = variants.find(
              (variant) =>
                variantKey(variant) === variantKey(record.data as any),
            );
            const canEdit =
              !warehouseOnly &&
              !!operational &&
              editable(operational, snapshot) &&
              actor.salesEdit(operational);
            const corrections = financial.records.filter(
              (row) =>
                row.kind === "correction" &&
                row.status === "applied" &&
                (row.data.originalId === record.id ||
                  row.data.targetId === record.id),
            );
            return (
              <View key={record.id} style={styles.item}>
                <Text style={styles.title}>
                  {record.reference} — {record.data.customer?.name || "—"}
                </Text>
                <RecordMeta
                  record={record}
                  snapshot={financial}
                  action={
                    record.status === "sent"
                      ? "استلام المستودع الفعلي أو رفض مسبب"
                      : canEdit
                        ? "مراجعة الطلب وتعديله ثم إرساله للمستودع"
                        : "مراجعة أثر المرتجع الفعلي وطباعته"
                  }
                />
                {record.status === "sent" ? (
                  <Text style={styles.meta}>
                    صندوق المستودع — بانتظار القرار • وقت الإرسال:{" "}
                    {dateTime(record.data.sentAt)}
                  </Text>
                ) : null}
                <Text style={styles.text}>
                  {returnProduct(record.data)} • الباركود:{" "}
                  {record.data.barcode || "غير مسجل"} • المطلوب إرجاعه:{" "}
                  {pairsText(number(record.data.pairs))}
                </Text>
                <Text style={styles.meta}>
                  الأصل المرتبط:{" "}
                  {original
                    ? original.data.invoiceNumber || original.reference
                    : record.data.saleId || "لا يوجد ربط أصل"}
                </Text>
                <Text style={styles.meta}>
                  المستلم فعليًا حسب الحركات:{" "}
                  {pairsText(
                    actual.reduce(
                      (sum, movement) => sum + number(movement.pairs),
                      0,
                    ),
                  )}{" "}
                  • الرصيد الحالي للمتغير: {pairsText(stock?.pairs ?? 0)}
                </Text>
                {record.data.invoiceNumber ? (
                  <Text style={styles.text}>
                    فاتورة المرتجع: {record.data.invoiceNumber} • التاريخ:{" "}
                    {record.data.invoiceDate} • قيمة الأصل:{" "}
                    {money(record.data.amount)} ريال
                  </Text>
                ) : null}
                {corrections.map((row) => (
                  <Notice
                    key={row.id}
                    text={`تصحيح موثق ${row.reference} • ${dateTime(row.data.correctedAt)} • السبب: ${row.data.reason || "غير مسجل"}. تبقى قيمة الأصل أعلاه؛ الملخص يحتسب الدلتا الفعلية.`}
                  />
                ))}
                {[...actual, ...adjustments].map((movement) => (
                  <Text key={movement.id} style={styles.meta}>
                    {movement.type === "return"
                      ? "حركة مرتجع فعلية"
                      : "حركة تصحيح فعلية"}
                    : {movement.id} • {dateTime(movement.at)} •{" "}
                    {returnProduct(movement)} • الأثر:{" "}
                    {movement.type === "correction_out"
                      ? -Math.abs(movement.pairs)
                      : movement.pairs}{" "}
                    زوج • المسؤول:{" "}
                    {financial.staff.find(
                      (person) => person.id === movement.actorId,
                    )?.name || `#${movement.actorId}`}
                  </Text>
                ))}
                {canEdit && operational ? (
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
                      key={`send:${record.id}:${record.version}`}
                      record={operational}
                      title={
                        record.status === "sent"
                          ? "إعادة إرسال وإشعار المستودع"
                          : "إرسال للمستودع"
                      }
                      commands={commands}
                    />
                  </Row>
                ) : null}
                {!warehouseOnly &&
                operational?.status === "sent" &&
                actor.salesEdit(operational) &&
                !canEdit ? (
                  <SendRecord
                    key={`notify:${record.id}:${record.version}`}
                    record={operational}
                    title="إعادة إشعار المستودع"
                    commands={commands}
                  />
                ) : null}
                {operational?.status === "sent" &&
                actor.warehouse &&
                editable(operational, snapshot) ? (
                  <ReturnDecision
                    key={record.id}
                    record={operational}
                    commands={commands}
                  />
                ) : null}
                <Text style={styles.meta}>
                  توقيع الطلب: {record.data.signature ? "موثق" : "غير مسجل"} •
                  توقيع الاستلام:{" "}
                  {record.data.receiveSignature ? "موثق" : "غير مسجل"} • توقيع
                  الرفض: {record.data.rejectionSignature ? "موثق" : "غير مسجل"}
                </Text>
              </View>
            );
          })
        )}
      </Card>
      <CommandConfirmation commands={commands} />
    </View>
  );
}
