import React, { useState } from "react";
import { Image, View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { PRODUCT_TYPES, pairsText } from "@/shared/operations-model";
import { orderReceiptAt } from "@/shared/operations-order-input";
import { validateOrderComposition, type OrderYarnComponent } from "@/shared/operations-order-composition";
import { OrderComposition } from "../operations-production/order-composition";
import { DateField } from "../date-field";
import { TimeField } from "../time-field";
import { Field, Attachments, Button, Select, Quantity, Signature, Notice, Row } from "../operations-ui";
import { Check, commercialV2, dateTime, linesOf, positivePairs, productText, remaining, required, styles, validDate, variantKey, type Variant, type useCommands } from "./common";

export function ApprovalProvenance({ record }: { record: OpRecord }) {
  const data = record.data;
  if (!data.approvedAt && !data.rejectionSignature) return null;
  const approved = !!data.approvedAt;
  const signature = approved ? data.approvalSignature : data.rejectionSignature;
  return <View style={styles.item}>
    <Text style={styles.title}>{approved ? "تعميد مدير التسويق" : "قرار رفض مدير التسويق"}</Text>
    <Text style={styles.meta}>{approved ? data.approvedByName || `المستخدم #${data.approvedBy || "—"}` : data.rejectedByName || `المستخدم #${data.rejectedBy || "—"}`} • {dateTime(approved ? data.approvedAt : data.rejectedAt)}</Text>
    {!approved ? <Notice text={`سبب الرفض: ${data.reason || "غير مسجل"}`} tone="warning" /> : null}
    <Text style={styles.meta}>توقيع القرار: {signature ? "موثق" : "غير مسجل"}</Text>
    {typeof signature === "string" && /^data:image\/(png|jpeg);base64,/.test(signature) ? <Image accessibilityLabel="توقيع مدير التسويق المحفوظ" source={{ uri: signature }} resizeMode="contain" style={{ height: 70, width: 180, alignSelf: "flex-end" }} /> : null}
  </View>;
}
export function MarketingDecision({ record, commands }: { record: OpRecord; commands: ReturnType<typeof useCommands> }) {
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [base, setBase] = useState(record);
  const [signature, setSignature] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const stale = base.version !== record.version || base.id !== record.id;
  const decide = async () => {
    if (!decision || stale || !signature || (decision === "reject" && !required(reason))) { setError("راجع نسخة الطلب الحالية ثم أضف سبب الرفض عند الرفض ووقّع أخيرًا."); return; }
    setError("");
    await commands.execute(decision === "approve" ? "sales.approve" : "sales.reject", { signature, ...(decision === "reject" ? { reason: reason.trim() } : {}) }, base, () => { setSignature(""); setReason(""); setDecision(null); });
  };
  const choose = (value: "approve" | "reject") => { setBase(record); setSignature(""); setReason(""); setError(""); setDecision(value); };
  return <View style={styles.stack}>
    <Text style={styles.title}>قرار مدير التسويق</Text>
    <Row><Button title={commercialV2(record) ? "تعميد وإعادة لصاحب الطلب" : "اعتماد وإرسال للمستودع"} onPress={() => choose("approve")} secondary disabled={commands.disabled} /><Button title="رفض مسبب" onPress={() => choose("reject")} secondary disabled={commands.disabled} /></Row>
    {decision ? <>
      <Notice text={commercialV2(record) ? "التعميد يعيد الطلب لصاحبه؛ لا يظهر للمستودع ولا تبدأ المهلة حتى إرساله الصريح للمستودع." : "هذا سجل سابق؛ يستمر مسار اعتماد المستودع القديم دون ترحيل التاريخ."} />
      {decision === "reject" ? <Field label="سبب رفض الطلب" value={reason} onChange={value => { setSignature(""); setReason(value); }} multiline /> : null}
      {stale ? <Notice text="تغيرت نسخة الطلب؛ اختر القرار مجددًا بعد المراجعة." tone="error" /> : null}
      <Text style={styles.meta}>الخطوة الأخيرة — توقيع قرار المدير</Text><Signature value={signature} onChange={setSignature} />
      <Row><Button title={decision === "approve" ? "تأكيد تعميد الطلب" : "تأكيد رفض الطلب"} onPress={decide} disabled={commands.disabled || stale || !signature} danger={decision === "reject"} /><Button title="إلغاء قرار التسويق" onPress={() => { setDecision(null); setSignature(""); }} secondary disabled={commands.disabled} /></Row>
      {error || commands.errorFor(["sales.approve", "sales.reject"], base) ? <Notice text={error || commands.errorFor(["sales.approve", "sales.reject"], base)} tone="error" /> : null}
    </> : null}
  </View>;
}

export function OwnerResolution({ record, commands }: { record: OpRecord; commands: ReturnType<typeof useCommands> }) {
  const [base, setBase] = useState(record);
  const [open, setOpen] = useState(false);
  const [signature, setSignature] = useState("");
  const action = record.status === "approved_returned" ? "sales.sendWarehouse" : "sales.file";
  const title = action === "sales.sendWarehouse" ? "إرسال الطلب المعتمد للمستودع" : "حفظ الطلب المرفوض دون تنفيذ";
  const stale = base.id !== record.id || base.version !== record.version;
  return <View style={styles.stack}>
    {!open ? <Button title={title} secondary disabled={commands.disabled} onPress={() => { setBase(record); setSignature(""); setOpen(true); }} /> : <>
      <Notice text={action === "sales.sendWarehouse" ? "راجع تعميد المدير أعلاه. تأكيد الإرسال يبدأ مهلة المستودع من وقت الخادم ويحفظ توقيع المدير كما هو." : "الطلب مرفوض؛ الحفظ يغلقه للقراءة فقط دون تنفيذ أو إعادة إرسال أو أثر مخزون أو مالي."} />
      {stale ? <Notice text="تغيرت نسخة الطلب؛ أغلق القرار وراجعه مجددًا." tone="error" /> : null}
      <Text style={styles.meta}>الخطوة الأخيرة — توقيع صاحب الطلب</Text><Signature value={signature} onChange={setSignature} />
      <Row><Button title={`تأكيد ${title}`} disabled={commands.disabled || !signature || stale} onPress={async () => { if (!signature || stale) return; await commands.execute(action, { signature }, base, () => { setOpen(false); setSignature(""); }); }} /><Button title="إلغاء إجراء صاحب الطلب" secondary onPress={() => { setOpen(false); setSignature(""); }} disabled={commands.disabled} /></Row>
      {commands.errorFor([action], base) ? <Notice text={commands.errorFor([action], base)} tone="error" /> : null}
    </>}
  </View>;
}

export function MissingProduction({ record, index, shortage, commands }: { record: OpRecord; index: number; shortage: number; commands: ReturnType<typeof useCommands> }) {
  const [open, setOpen] = useState(false);
  const [base, setBase] = useState(record);
  const [pairs, setPairs] = useState(shortage);
  const [dueAt, setDueAt] = useState("");
  const [receiptTime, setReceiptTime] = useState("");
  const [design, setDesign] = useState<any[]>(record.data.attachments ?? []);
  const [type, setType] = useState(PRODUCT_TYPES[0]);
  const [composition, setComposition] = useState<OrderYarnComponent[]>(() => {
    const line = linesOf(record)[index];
    const saved = line?.yarnComposition ?? line?.productSnapshot?.data?.yarnComposition ?? line?.productSnapshot?.yarnComposition;
    return Array.isArray(saved) && saved.length ? saved.map(row => ({ name: row.name, percentage: row.percentage })) : [{ name: "", percentage: "" }];
  });
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const stale = base.version !== record.version || base.id !== record.id;
  const mutate = (work: () => void) => { setSignature(""); setError(""); work(); };
  const create = async () => {
    if (stale || !positivePairs(pairs) || pairs > shortage || !validDate(dueAt) || !receiptTime || !signature || (!commercialV2(record) && !design.length)) { setError("حدد كمية لا تتجاوز النقص وتاريخ ووقت الاستلام ثم وقّع. صورة المنتج اختيارية للطلب التجاري الجديد فقط."); return; }
    let yarnComposition;
    try { yarnComposition = validateOrderComposition(composition); }
    catch (error) { setError(error instanceof Error ? error.message : "أكمل تركيب الخيوط بمجموع 100% ثم وقّع."); return; }
    setError("");
    await commands.execute("sales.toProduction", { index, pairs, dueAt: orderReceiptAt(dueAt, receiptTime), type, yarnComposition, signature, attachments: design }, base, () => { setOpen(false); setSignature(""); });
  };
  return <View style={styles.stack}>{open ? <>
    <Quantity label="الكمية الناقصة المطلوب إنتاجها" value={pairs} onChange={value => mutate(() => setPairs(value))} />
    <DateField label="تاريخ الاستلام المطلوب" value={dueAt} onChange={value => mutate(() => setDueAt(value))} defaultToToday={false} />
    <TimeField label="وقت الاستلام المطلوب — بتوقيت الرياض" value={receiptTime} onChange={value => mutate(() => setReceiptTime(value))} />
    <Select label="نوع المنتج" value={type} onChange={value => mutate(() => setType(value))} options={PRODUCT_TYPES.map(value => ({ label: value, value }))} />
    <OrderComposition value={composition} onChange={value => mutate(() => setComposition(value))} />
    <Text style={styles.meta}>التصميم أو صورة المنتج — {commercialV2(record) ? "اختياري" : "إلزامي للسجل السابق"}</Text>
    <Attachments value={design} onChange={files => mutate(() => setDesign(files))} />
    <Notice text="ينشئ أمر إنتاج مرتبطًا يحتاج تعميد التسويق ضمن مسار الإنتاج القائم، ولا يضيف مخزونًا." />
    {stale ? <Notice text="تغيرت نسخة الطلب؛ أعد فتح طلب الإنتاج بعد المراجعة." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع طلب الإنتاج</Text><Signature value={signature} onChange={setSignature} />
    <Row><Button title="إنشاء أمر إنتاج مرتبط" onPress={create} disabled={commands.disabled || stale} /><Button title="إلغاء طلب الإنتاج" onPress={() => { setOpen(false); setSignature(""); }} secondary disabled={commands.disabled} /></Row>
    {error || commands.errorFor(["sales.toProduction"], base, index) ? <Notice text={error || commands.errorFor(["sales.toProduction"], base, index)} tone="error" /> : null}
  </> : <Button title="طلب إنتاج من الناقص" onPress={() => { setBase(record); setPairs(shortage); setSignature(""); setOpen(true); }} secondary disabled={commands.disabled || shortage <= 0} />}</View>;
}

export function DeliveryForm({ record, variants, commands }: { record: OpRecord; variants: Variant[]; commands: ReturnType<typeof useCommands> }) {
  const [base] = useState(record);
  const lines = linesOf(base);
  const modern = commercialV2(base);
  const [selected, setSelected] = useState<Record<number, number>>({});
  const [mode, setMode] = useState("partial");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const stale = base.version !== record.version || base.id !== record.id;
  const mutate = (work: () => void) => { setSignature(""); setError(""); work(); };
  const available = (index: number) => Math.max(0, variants.find(variant => variantKey(variant) === variantKey(lines[index] as Variant))?.pairs || 0);
  const maximum = (index: number) => Math.min(available(index), remaining(lines[index]));
  const deliver = async () => {
    const issued = Object.entries(selected).map(([index, pairs]) => ({ index: Number(index), pairs }));
    if (stale || !issued.length || issued.some(line => !positivePairs(line.pairs) || line.pairs > maximum(line.index))) { setError("اختر البنود المتاحة وأدخل كميات فعلية لا تتجاوز المتاح أو باقي الطلب، وراجع نسخة الطلب."); return; }
    const byVariant = new Map<string, number>();
    for (const line of issued) { const key = variantKey(lines[line.index] as Variant); byVariant.set(key, (byVariant.get(key) || 0) + line.pairs); }
    if ([...byVariant].some(([key, pairs]) => pairs > (variants.find(variant => variantKey(variant) === key)?.pairs || 0))) { setError("مجموع كميات المتغير نفسه يتجاوز المخزون المتاح."); return; }
    if (mode === "full" && lines.some((line, index) => remaining(line) > 0 && selected[index] !== remaining(line))) { setError("التسليم الكلي يتطلب كل الكمية المتبقية لكل البنود."); return; }
    if (!signature || (!modern && (!required(invoiceNumber) || !validDate(invoiceDate) || !amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0))) { setError(modern ? "توقيع التسليم الفعلي إلزامي." : "رقم الفاتورة وتاريخها ومبلغها الموجب والتوقيع إلزامية للمسار السابق."); return; }
    setError("");
    await commands.execute("sales.deliver", { lines: issued, mode, signature, ...(modern ? { ...(notes.trim() ? { notes: notes.trim() } : {}), attachments } : { invoiceNumber: invoiceNumber.trim(), invoiceDate, amount: Number(amount) }) }, base, () => { setSelected({}); setSignature(""); setInvoiceNumber(""); setInvoiceDate(""); setAmount(""); setNotes(""); setAttachments([]); });
  };
  return <View style={styles.stack}>
    <Text style={styles.title}>تسليم المستودع — الكميات الفعلية</Text>
    {lines.map((line, index) => remaining(line) > 0 ? <View key={index} style={styles.item}>
      <Check checked={selected[index] !== undefined} onChange={checked => mutate(() => setSelected(current => { const next = { ...current }; if (checked) next[index] = maximum(index); else delete next[index]; return next; }))} label={productText(line)} disabled={commands.disabled || maximum(index) <= 0 || stale} />
      <Text style={styles.meta}>باقي الطلب: {pairsText(remaining(line))} • المتاح: {pairsText(available(index))}</Text>
      {selected[index] !== undefined ? <Quantity label="الكمية الفعلية المصروفة الآن" value={selected[index]} onChange={pairs => mutate(() => setSelected(current => ({ ...current, [index]: pairs })))} /> : null}
    </View> : null)}
    <Select label="نوع التسليم" value={mode} onChange={value => mutate(() => setMode(value))} options={[{ label: "جزئي", value: "partial" }, { label: "كلي", value: "full" }]} />
    {modern ? <>
      <Field label="ملاحظات الصرف (اختياري)" value={notes} onChange={value => mutate(() => setNotes(value))} multiline />
      <Text style={styles.meta}>مستندات التسليم — اختيارية</Text><Attachments value={attachments} onChange={files => mutate(() => setAttachments(files))} />
      <Notice text="يسجل مستند صرف sales_dispatch وحركة مخزون للكميات الفعلية فقط؛ لا يصدر فاتورة ولا يسجل قيمة مالية. تسجيل الفاتورة من تبويب الفواتير." />
    </> : <Row><Field label="رقم الفاتورة النهائية" value={invoiceNumber} onChange={value => mutate(() => setInvoiceNumber(value))} /><Field label="تاريخ الفاتورة" value={invoiceDate} onChange={value => mutate(() => setInvoiceDate(value))} type="date" /><Field label="قيمة المفوتر فقط (ريال)" value={amount} onChange={value => mutate(() => setAmount(value))} keyboardType="decimal-pad" /></Row>}
    {stale ? <Notice text="تغيرت نسخة الطلب؛ أغلق نموذج التسليم وافتحه بعد المراجعة." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع التسليم</Text><Signature value={signature} onChange={setSignature} />
    <Button title={modern ? "تأكيد صرف المستودع دون فاتورة" : "تأكيد التسليم وإصدار الفاتورة"} onPress={deliver} disabled={commands.disabled || stale || !Object.keys(selected).length} />
    {error || commands.errorFor(["sales.deliver"], base) ? <Notice text={error || commands.errorFor(["sales.deliver"], base)} tone="error" /> : null}
  </View>;
}
