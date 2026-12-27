import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import { monthlyFinancialGoalMatches } from "@/shared/operations-goals";
import { Attachments, Button, Card, Field, Notice, Quantity, Row, Select, Signature } from "../operations-ui";
import { CustomerSelector, customerCatalog } from "./customer-directory";
import { SavedDocuments, financiallyVoided, linesOf, money, number, positivePairs, privateDocument, required, styles, useCommercialActor, validDate, type PanelProps, type useCommands } from "./common";

const saleLink = (record: OpRecord) => record.data.saleId || record.data.salesOrderId || record.data.orderId;
export function availableToInvoice(snapshot: PanelProps["snapshot"], sale: OpRecord) {
  const delivered = linesOf(sale).reduce((sum, line) => sum + number(line.deliveredPairs), 0);
  const invoiced = snapshot.records.filter(record => record.kind === "invoice" && saleLink(record) === sale.id && !financiallyVoided(snapshot, record) && !["void", "cancelled", "rejected", "draft"].includes(record.status))
    .reduce((sum, record) => sum + (record.data.pairs == null ? linesOf(record).reduce((total, line) => total + number(line.pairs), 0) : number(record.data.pairs)), 0);
  return Math.max(0, delivered - invoiced);
}
export function InvoiceForm({ snapshot, commands }: { snapshot: PanelProps["snapshot"]; commands: ReturnType<typeof useCommands> }) {
  const actor = useCommercialActor(snapshot);
  const [customerId, setCustomerId] = useState("");
  const [saleId, setSaleId] = useState("");
  const [saleBase, setSaleBase] = useState<OpRecord | undefined>();
  const [planId, setPlanId] = useState("");
  const [planBase, setPlanBase] = useState<OpRecord | undefined>();
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [pairs, setPairs] = useState(0);
  const [amount, setAmount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [dueDate, setDueDate] = useState("");
  const [attachments, setAttachments] = useState<any[]>([]);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const selectedCustomer = customerCatalog(snapshot).find(record => record.id === customerId);
  const sales = snapshot.records.filter(record => record.kind === "sales_order" && record.ownerId === actor.user?.id && !["rejected", "filed"].includes(record.status) &&
    (record.data.customerId === customerId && !!customerId || (record.data.commercialWorkflowVersion !== 2 && selectedCustomer &&
      record.data.customer?.name === selectedCustomer.data.name && record.data.customer?.phone === selectedCustomer.data.phone &&
      snapshot.records.some(invoice => invoice.kind === "invoice" && saleLink(invoice) === record.id))));
  const sale = sales.find(record => record.id === saleId);
  const stale = !!saleId && (!sale || !saleBase || sale.version !== saleBase.version);
  const legacyInvoices = sale && sale.data.commercialWorkflowVersion !== 2 ? snapshot.records.filter(record => record.kind === "invoice" && saleLink(record) === sale.id) : [];
  const maximum = sale ? availableToInvoice(snapshot, sale) : null;
  const goals = snapshot.records.filter(goal => monthlyFinancialGoalMatches(goal, "sales", invoiceDate, snapshot.serverTime, actor.user?.id ?? 0, snapshot.records));
  const plan = goals.find(goal => goal.id === planId);
  const goalInvalid = planId ? !plan || !planBase || plan.version !== planBase.version : goals.length > 1;
  const mutate = (work: () => void) => { setSignature(""); setError(""); work(); };
  const save = async () => {
    if (!actor.salesWriter || !customerCatalog(snapshot).some(customer => customer.id === customerId) || stale || goalInvalid || legacyInvoices.length ||
      !required(invoiceNumber) || !validDate(invoiceDate) || !positivePairs(pairs) || (maximum !== null && pairs > maximum) ||
      !amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0 ||
      (paymentMethod === "credit" && (!validDate(dueDate) || dueDate < invoiceDate)) ||
      !attachments.length || attachments.some(file => !privateDocument(file)) || !signature) {
      setError("اختر العميل وأدخل رقم الفاتورة وتاريخها وكمية صحيحة ومبلغًا موجبًا وأرفق صورة أو PDF ثم وقّع. الآجل يحتاج تاريخ استحقاق، والمرتبط لا يتجاوز المصروف غير المفوتر ولا يكرر فاتورة سابقة."); return;
    }
    setError("");
    await commands.execute("invoice.save", { customerId, ...(saleId ? { saleId } : {}), ...(planId ? { planId } : {}), invoiceNumber: invoiceNumber.trim(), invoiceDate, pairs, amount: Number(amount), paymentMethod, ...(paymentMethod === "credit" ? { dueDate } : {}), attachments, signature }, undefined, () => {
      setCustomerId(""); setSaleId(""); setSaleBase(undefined); setPlanId(""); setPlanBase(undefined); setInvoiceNumber(""); setInvoiceDate(""); setPairs(0); setAmount(""); setPaymentMethod("cash"); setDueDate(""); setAttachments([]); setSignature("");
    });
  };
  if (!actor.salesWriter) return null;
  return <Card title="تسجيل فاتورة فعلية">
    <CustomerSelector snapshot={snapshot} value={customerId} onChange={value => mutate(() => { setCustomerId(value); setSaleId(""); setSaleBase(undefined); })} />
    <Select label="ربط طلب عميل (اختياري)" value={saleId} onChange={value => mutate(() => { setSaleId(value); setSaleBase(sales.find(record => record.id === value)); })} options={[
      { label: "فاتورة فعلية خارجية غير مرتبطة بطلب", value: "" },
      ...sales.map(record => ({ value: record.id, label: `${record.reference} • متاح للفوترة ${pairsText(availableToInvoice(snapshot, record))}` })),
    ]} />
    <Notice text={sale ? `الحد المتاح من المصروف الفعلي غير المفوتر: ${pairsText(maximum || 0)}. الفاتورة لا تنشئ حركة مخزون جديدة.` : "فاتورة فعلية خارجية غير مرتبطة بطلب — لا تخصيص مخزون ولا حركة مخزون ولا ربط تخميني."} />
    {legacyInvoices.length ? <View style={styles.item}><Notice text="لهذا الطلب فاتورة مستودع سابقة؛ اعرض المستند الموجود ولا تنشئ فاتورة مكررة." tone="warning" />{legacyInvoices.map(invoice => <View key={invoice.id}><Text style={styles.text}>{invoice.data.invoiceNumber || invoice.reference} • {money(invoice.data.amount)} ريال</Text><SavedDocuments title="مستند الفاتورة السابقة" files={invoice.data.attachments || []} /></View>)}</View> : null}
    <Row><Field label="رقم الفاتورة الفعلية" value={invoiceNumber} onChange={value => mutate(() => setInvoiceNumber(value))} /><Field label="تاريخ الفاتورة الفعلية" value={invoiceDate} onChange={value => mutate(() => setInvoiceDate(value))} type="date" /><Field label="قيمة الفاتورة (ريال)" value={amount} onChange={value => mutate(() => setAmount(value))} keyboardType="decimal-pad" /></Row>
    <Select label="الهدف الشهري للمبيعات" value={planId} onChange={value => mutate(() => { setPlanId(value); setPlanBase(goals.find(goal => goal.id === value)); })} options={[
      { label: goals.length === 1 ? `الربط التلقائي بالهدف الوحيد: ${goals[0].reference}` : goals.length > 1 ? "اختر هدفًا صراحةً — توجد أهداف متداخلة" : "لا هدف مستلم مطابق للتاريخ والمسؤول", value: "" },
      ...goals.map(goal => ({ value: goal.id, label: `${goal.reference} — ${goal.data.name || goal.data.goalType}` })),
    ]} />
    {goalInvalid ? <Notice text="اختر هدفًا مستلمًا مطابقًا من القائمة وأعد التوقيع؛ لا يختار النظام هدفًا عشوائيًا ولا يعتمد نسخة تغيرت." tone="warning" /> : null}
    <Quantity label="الكمية المفوترة — درزن / زوج" value={pairs} onChange={value => mutate(() => setPairs(value))} />
    <Select label="طريقة سداد الفاتورة" value={paymentMethod} onChange={value => mutate(() => { setPaymentMethod(value); setDueDate(""); })} options={[{ label: "نقدي", value: "cash" }, { label: "تحويل", value: "transfer" }, { label: "آجل", value: "credit" }]} />
    {paymentMethod === "credit" ? <Field label="تاريخ استحقاق الفاتورة الآجلة" value={dueDate} type="date" onChange={value => mutate(() => setDueDate(value))} /> : null}
    <Text style={styles.meta}>مستند الفاتورة الفعلية — صورة أو PDF إلزامي</Text>
    <Attachments value={attachments} onChange={files => mutate(() => setAttachments(files))} />
    {stale ? <Notice text="تغيرت نسخة الطلب المرتبط؛ أعد اختياره وراجع الحد المتاح قبل التوقيع." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع تسجيل الفاتورة</Text>
    <Signature value={signature} onChange={setSignature} />
    <Button title="حفظ الفاتورة الفعلية" onPress={save} disabled={commands.disabled || stale || !!goalInvalid || !!legacyInvoices.length} />
    {error || commands.errorFor(["invoice.save"]) ? <Notice text={error || commands.errorFor(["invoice.save"])} tone="error" /> : null}
  </Card>;
}
