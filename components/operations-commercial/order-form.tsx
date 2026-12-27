import React, { useState } from "react";
import { ScrollView, View } from "react-native";
import { Text, TextInput } from "@/components/localized-text";
import type { OpData, OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import { orderSizeOptions } from "@/shared/operations-order-input";
import { Card, Field, Button, Select, Quantity, Signature, Attachments, Notice, Row, Empty } from "../operations-ui";
import { CustomerSelector, customerCatalog } from "./customer-directory";
import { commercialV2, gradeName, linesOf, positivePairs, productText, required, styles, variantKey, type PanelProps, type Variant, type useCommands } from "./common";

type OrderLine = Variant & { key: string; selected: string | null; showMatches: boolean };
const newLine = (): OrderLine => ({ key: `${Date.now()}-${Math.random()}`, name: "", size: "", color: "", colorNumber: "", barcode: "", grade: "first", pairs: 0, selected: null, showMatches: false });
const normalize = (value: string) => value.trim().toLocaleLowerCase("ar");
/** All matching rows remain available; exact then prefix names rank before broad matches. */
export function rankedVariants(variants: Variant[], query: string) {
  const q = normalize(query);
  if (q.length < 2) return [];
  const score = (variant: Variant) => normalize(variant.name) === q ? 0 : normalize(variant.name).startsWith(q) ? 1 : normalize(variant.name).includes(q) ? 2 : 3;
  return variants.filter(variant => `${variant.name} ${variant.barcode} ${variant.size} ${variant.color} ${variant.colorNumber || ""}`.toLocaleLowerCase("ar").includes(q))
    .sort((a, b) => score(a) - score(b) || productText(a).localeCompare(productText(b), "ar"));
}
export function LineEditor({ line, variants, update, remove, disabled }: {
  line: OrderLine; variants: Variant[]; update: (values: Partial<OrderLine>) => void; remove: () => void; disabled: boolean;
}) {
  const matches = rankedVariants(variants, line.name);
  const selected = line.selected ? variants.find(variant => variantKey(variant) === line.selected) : undefined;
  const manual = (values: Partial<OrderLine>) => update({ ...values, selected: null, barcode: "" });
  return <View style={styles.item}>
    <Field label="اسم المنتج — اكتب أو اختر (حرفان فأكثر)" value={line.name} onChange={name => manual({ name, showMatches: true })} placeholder="اكتب اسم المنتج أو اختر النتيجة المطابقة" />
    {line.showMatches && normalize(line.name).length >= 2 ? <View style={styles.stack}>
      <Text style={styles.meta}>نتائج مطابقة مرتبة: {matches.length} — يمكن الاستمرار بالاسم المكتوب يدويًا</Text>
      {matches.length ? <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
        <View style={styles.stack}>{matches.map(variant => <Button key={variantKey(variant)} title={`${productText(variant)} • رقم اللون ${variant.colorNumber || "—"} • ${pairsText(variant.pairs)}`} secondary disabled={disabled} onPress={() => update({ ...variant, pairs: line.pairs, selected: variantKey(variant), showMatches: false })} />)}</View>
      </ScrollView> : <Empty text="لا توجد نتيجة مطابقة؛ يمكن تقديم الاسم المكتوب كطلب دون إنشاء مخزون." />}
      <Button title="متابعة بالاسم المكتوب" secondary onPress={() => update({ showMatches: false })} disabled={disabled} />
    </View> : null}
    <Row>
      <Select label="المقاس" value={line.size} onChange={size => manual({ size })} options={[{ label: "اختر المقاس", value: "" }, ...orderSizeOptions(line.size)]} />
      <Field label="اسم اللون" value={line.color} onChange={color => manual({ color })} />
      <Field label="رقم اللون" value={line.colorNumber || ""} onChange={colorNumber => manual({ colorNumber })} />
      <Select label="النخب" value={line.grade} onChange={grade => manual({ grade: grade as OrderLine["grade"] })} options={[{ label: "نخب أول", value: "first" }, { label: "نخب ثانٍ", value: "second" }]} />
    </Row>
    <Text style={styles.meta}>الباركود التلقائي — للقراءة فقط</Text>
    <TextInput accessibilityLabel="الباركود التلقائي" editable={false} value={line.barcode || "يُولّد ويُعاد من الخادم عند الحفظ"} style={{ minHeight: 44, borderWidth: 1, borderColor: "#DFE6E1", borderRadius: 8, padding: 10, color: "#5B6C62", textAlign: "right" }} />
    <Quantity label="كمية الطلب — درزن / زوج" value={line.pairs} onChange={pairs => update({ pairs })} />
    {selected ? <Notice text={`المتغير المحدد: ${gradeName(selected.grade)} • المتاح الفعلي الآن ${pairsText(selected.pairs)}. تأكيد الصرف من الخادم وقت التسليم.`} /> : <Text style={styles.meta}>هذا طلب وليس بيعًا فعليًا؛ حفظه لا ينشئ رصيدًا وهميًا ولا يخصم المخزون.</Text>}
    <Button title="حذف البند" onPress={remove} secondary danger disabled={disabled} />
  </View>;
}

export function OrderForm({ record, snapshot, variants, commands, onClose }: {
  record?: OpRecord; snapshot: PanelProps["snapshot"]; variants: Variant[]; commands: ReturnType<typeof useCommands>; onClose: () => void;
}) {
  const [editBase] = useState(record);
  const [customerId, setCustomerId] = useState(String(record?.data.customerId || ""));
  const [lines, setLines] = useState<OrderLine[]>(() => record ? linesOf(record).map(line => ({ ...newLine(), name: line.name || "", size: line.size || "", color: line.color || "", colorNumber: line.colorNumber || "", barcode: line.barcode || "", grade: line.grade === "second" ? "second" : "first", pairs: Number(line.pairs) || 0 })) : [newLine()]);
  const [signature, setSignature] = useState("");
  const [attachments, setAttachments] = useState<any[]>(record?.data.attachments || []);
  const [validation, setValidation] = useState("");
  const commandError = commands.errorFor(["sales.save"], editBase);
  const stale = !!editBase && (!record || editBase.id !== record.id || editBase.version !== record.version);
  const legacy = !!editBase && !commercialV2(editBase);
  const selectedCustomer = customerCatalog(snapshot).find(customer => customer.id === customerId);
  const mutate = (work: () => void) => { setSignature(""); setValidation(""); work(); };
  const save = async () => {
    if (stale) { setValidation("تغيرت نسخة الطلب؛ أغلقه وافتحه للمراجعة والتوقيع من جديد."); return; }
    if (!selectedCustomer && !(legacy && !customerId && required(editBase?.data.customer?.name) && required(editBase?.data.customer?.phone))) { setValidation("اختر عميلًا نشطًا من الدليل المعتمد."); return; }
    if (!lines.length || lines.some(line => !required(line.name) || !required(line.size) || !required(line.color) || !positivePairs(line.pairs))) { setValidation("أدخل اسم المنتج والمقاس واللون وكمية أزواج موجبة لكل بند؛ الباركود تلقائي."); return; }
    if (legacy && lines.some(line => !required(line.barcode))) { setValidation("هذا طلب سابق يحتفظ بمساره؛ اختر متغيرًا محفوظًا بباركود عند تعديل هويته، أو أنشئ طلبًا تجاريًا جديدًا للتوليد التلقائي."); return; }
    const identities = lines.map(line => JSON.stringify([line.name.trim(), line.size, line.color.trim(), line.colorNumber?.trim(), line.grade]));
    if (new Set(identities).size !== lines.length) { setValidation("ادمج كميات المتغير نفسه في بند واحد بدل تكراره."); return; }
    if (!required(signature)) { setValidation("وقّع نسخة الطلب بعد اكتمال البيانات والمرفقات."); return; }
    setValidation("");
    const data: OpData = { ...(legacy ? { customer: selectedCustomer ? { name: selectedCustomer.data.name, phone: selectedCustomer.data.phone } : editBase!.data.customer } : { customerId }), lines: lines.map(line => ({ name: line.name.trim(), size: line.size.trim(), color: line.color.trim(), colorNumber: line.colorNumber?.trim() || "", ...(line.barcode ? { barcode: line.barcode } : {}), grade: line.grade, pairs: line.pairs })), signature, attachments, ...(record?.data.planId ? { planId: record.data.planId } : {}) };
    await commands.execute("sales.save", data, editBase, onClose);
  };
  return <Card title={record ? `تعديل طلب ${record.reference}` : "طلب عميل جديد"}>
    {legacy ? <Notice text={`سجل سابق محفوظ دون ترحيل؛ العميل الأصلي: ${editBase?.data.customer?.name || "—"} • ${editBase?.data.customer?.phone || "—"}. يظل كما هو ما لم تختر عميلًا آخر من الدليل.`} /> : null}
    <CustomerSelector snapshot={snapshot} value={customerId} onChange={value => mutate(() => setCustomerId(value))} />
    <Notice text={legacy ? "هذا سجل سابق يحتفظ بمسار اعتماده وتسليمه القديم ولا يرحّل إلى المسار الجديد." : "يحفظ الطلب ثم يرسل لتعميد مدير التسويق. يعاد المعتمد لصاحبه ليرسله صراحةً للمستودع بتوقيع مستقل. الفاتورة الفعلية إجراء منفصل."} />
    {lines.map(line => <LineEditor key={line.key} line={line} variants={variants} update={values => mutate(() => setLines(current => current.map(row => row.key === line.key ? { ...row, ...values } : row)))} remove={() => mutate(() => setLines(current => current.filter(row => row.key !== line.key)))} disabled={commands.disabled || stale} />)}
    <Button title="إضافة بند للطلب" onPress={() => mutate(() => setLines(current => [...current, newLine()]))} secondary disabled={commands.disabled || stale} />
    <Text style={styles.meta}>صورة المنتج / مرفقات الطلب — اختيارية</Text>
    <Attachments value={attachments} onChange={files => mutate(() => setAttachments(files))} />
    {stale ? <Notice text="تغيرت نسخة الطلب؛ يلزم إعادة فتحه والتوقيع بعد المراجعة." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع صاحب الطلب</Text>
    <Signature value={signature} onChange={setSignature} />
    <Row><Button title="حفظ الطلب" onPress={save} disabled={commands.disabled || stale} /><Button title="إغلاق" onPress={onClose} secondary disabled={commands.disabled} /></Row>
    {validation || commandError ? <Notice text={validation || commandError} tone="error" /> : null}
  </Card>;
}
