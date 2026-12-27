import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { monthlyFinancialGoalMatches } from "@/shared/operations-goals";
import { Card, Field, Button, Select, Attachments, Signature, Notice, Empty, Row } from "../operations-ui";
import { CustomerSelector, customerCatalog } from "./customer-directory";
import { RecordMeta, SavedDocuments, dateTime, financiallyVoided, money, number, privateDocument, required, styles, useCommercialActor, validDate, type PanelProps, type useCommands } from "./common";

const methods = [{ label: "نقدي", value: "cash" }, { label: "شبكة", value: "network" }, { label: "تحويل", value: "transfer" }, { label: "إيصال", value: "receipt" }];
export function invoiceBalance(snapshot: PanelProps["snapshot"], invoice: OpRecord) {
  return Math.max(0, number(invoice.data.amount) - snapshot.records.filter(record => record.kind === "collection" && record.data.invoiceId === invoice.id && !financiallyVoided(snapshot, record) && !["cancelled", "void", "rejected", "draft"].includes(record.status)).reduce((sum, record) => sum + number(record.data.amount), 0));
}
export function Collections({ snapshot, accountingSnapshot, commands }: { snapshot: PanelProps["snapshot"]; accountingSnapshot?: PanelProps["snapshot"]; orders?: OpRecord[]; commands: ReturnType<typeof useCommands> }) {
  const actor = useCommercialActor(snapshot);
  const financial = accountingSnapshot ?? snapshot;
  const [customerId, setCustomerId] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [invoiceBase, setInvoiceBase] = useState<OpRecord | undefined>();
  const [planId, setPlanId] = useState("");
  const [planBase, setPlanBase] = useState<OpRecord | undefined>();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [receiptDate, setReceiptDate] = useState("");
  const [receiptAttachments, setReceiptAttachments] = useState<any[]>([]);
  const [transferAttachments, setTransferAttachments] = useState<any[]>([]);
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const invoices = snapshot.records.filter(record => record.kind === "invoice" && record.data.customerId === customerId && record.data.commercialWorkflowVersion === 2 && record.status === "issued" && !financiallyVoided(financial, record) && (actor.admin || record.data.salespersonId === actor.user?.id));
  const invoice = invoices.find(record => record.id === invoiceId);
  const stale = !!invoiceId && (!invoice || !invoiceBase || invoiceBase.version !== invoice.version);
  const goals = snapshot.records.filter(goal => monthlyFinancialGoalMatches(goal, "collection", receiptDate, snapshot.serverTime, actor.user?.id ?? 0, snapshot.records));
  const plan = goals.find(goal => goal.id === planId);
  const goalInvalid = planId ? !plan || !planBase || plan.version !== planBase.version : goals.length > 1;
  const records = financial.records.filter(record => record.kind === "collection");
  const mutate = (work: () => void) => { setSignature(""); setError(""); work(); };
  const save = async () => {
    if (!customerCatalog(snapshot).some(customer => customer.id === customerId) || !amount.trim() || !Number.isFinite(Number(amount)) || Number(amount) <= 0 ||
      !required(receiptNumber) || !validDate(receiptDate) || !receiptAttachments.length || receiptAttachments.some(file => !privateDocument(file, true)) ||
      (method === "transfer" && (!transferAttachments.length || transferAttachments.some(file => !privateDocument(file)))) ||
      stale || goalInvalid || (invoice && (Number(amount) > invoiceBalance(financial, invoice) || receiptDate < invoice.data.invoiceDate)) || !signature) {
      setError("اختر العميل وأدخل مبلغًا موجبًا ورقم السند وتاريخه وأرفق صورة سند التحصيل، وإثبات التحويل عند التحويل، ثم وقّع. المبلغ المخصص لفاتورة لا يتجاوز رصيدها."); return;
    }
    setError("");
    const transfer = method === "transfer" ? transferAttachments : [];
    await commands.execute("collection.save", { customerId, amount: Number(amount), method, receiptNumber: receiptNumber.trim(), receiptDate, receiptAttachments, transferAttachments: transfer, ...(invoiceId ? { invoiceId } : {}), ...(planId ? { planId } : {}), signature }, undefined, () => {
      setCustomerId(""); setInvoiceId(""); setInvoiceBase(undefined); setPlanId(""); setPlanBase(undefined); setAmount(""); setReceiptNumber(""); setReceiptDate(""); setReceiptAttachments([]); setTransferAttachments([]); setSignature("");
    });
  };
  return <View style={styles.stack}><Card title="تسجيل سند تحصيل">
    <CustomerSelector snapshot={snapshot} value={customerId} onChange={value => mutate(() => { setCustomerId(value); setInvoiceId(""); setInvoiceBase(undefined); })} />
    <Row><Field label="المبلغ المحصل (ريال)" value={amount} onChange={value => mutate(() => setAmount(value))} keyboardType="decimal-pad" /><Select label="طريقة التحصيل" value={method} onChange={value => mutate(() => { setMethod(value); setTransferAttachments([]); })} options={methods} /></Row>
    <Row><Field label="رقم سند التحصيل" value={receiptNumber} onChange={value => mutate(() => setReceiptNumber(value))} /><Field label="تاريخ سند التحصيل" value={receiptDate} type="date" onChange={value => mutate(() => setReceiptDate(value))} /></Row>
    <Select label="الهدف الشهري للتحصيل" value={planId} onChange={value => mutate(() => { setPlanId(value); setPlanBase(goals.find(goal => goal.id === value)); })} options={[
      { label: goals.length === 1 ? `الربط التلقائي بالهدف الوحيد: ${goals[0].reference}` : goals.length > 1 ? "اختر هدفًا صراحةً — توجد أهداف متداخلة" : "لا هدف مستلم مطابق للتاريخ والمسؤول", value: "" },
      ...goals.map(goal => ({ value: goal.id, label: `${goal.reference} — ${goal.data.name || goal.data.goalType}` })),
    ]} />
    {goalInvalid ? <Notice text="اختر هدفًا مستلمًا مطابقًا من القائمة وأعد التوقيع؛ لا يوزع التحصيل على أهداف متداخلة عشوائيًا." tone="warning" /> : null}
    <Select label="تخصيص لفاتورة محددة (اختياري)" value={invoiceId} onChange={value => mutate(() => { setInvoiceId(value); setInvoiceBase(invoices.find(record => record.id === value)); })} options={[{ label: "تحصيل غير مخصص — لا يوزع تلقائيًا", value: "" }, ...invoices.map(record => ({ value: record.id, label: `${record.data.invoiceNumber || record.reference} • رصيد ${money(invoiceBalance(financial, record))} ريال` }))]} />
    <Text style={styles.meta}>صورة سند التحصيل — إلزامية لجميع الطرق (صورة وليست PDF)</Text>
    <Attachments value={receiptAttachments} onChange={files => mutate(() => setReceiptAttachments(files))} />
    {method === "transfer" ? <><Text style={styles.meta}>إثبات التحويل — إلزامي للتحويل (صورة أو PDF)</Text><Attachments value={transferAttachments} onChange={files => mutate(() => setTransferAttachments(files))} /></> : null}
    <Notice text="التحصيل مستقل ولا يزيد المبيعات؛ لا يخفض دين فاتورة بعينها إلا عند اختيارها صراحةً. الارتباط بالهدف الشهري يحدده الخادم من الأهداف المخولة دون مسح التاريخ." />
    {stale ? <Notice text="تغيرت نسخة الفاتورة؛ أعد اختيارها وراجع رصيدها قبل التوقيع." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع التحصيل</Text><Signature value={signature} onChange={setSignature} />
    <Button title="حفظ التحصيل" onPress={save} disabled={commands.disabled || stale || !!goalInvalid} />
    {error || commands.errorFor(["collection.save"]) ? <Notice text={error || commands.errorFor(["collection.save"])} tone="error" /> : null}
  </Card><Card title="سندات التحصيل الفعلية">
    {!records.length ? <Empty text="لا توجد سندات تحصيل في النطاق الحالي." /> : records.map(record => <View key={record.id} style={styles.item}>
      <Text style={styles.title}>{record.data.receiptNumber || record.reference} — {record.data.customer?.name || "—"}</Text>
      <RecordMeta record={record} snapshot={financial} action="مراجعة السند المحفوظ وطباعته" />
      <Text style={styles.text}>{money(record.data.amount)} ريال • {methods.find(item => item.value === record.data.method)?.label || record.data.method} • {record.data.receiptDate || dateTime(record.createdAt)}</Text>
      <Text style={styles.meta}>الفاتورة المخصصة: {financial.records.find(invoice => invoice.id === record.data.invoiceId)?.data.invoiceNumber || record.data.invoiceId || "غير مخصص"} • التوقيع: {record.data.signature ? "موثق" : "غير مسجل"}</Text>
      <SavedDocuments title="سند التحصيل المحفوظ" files={record.data.receiptAttachments || record.data.attachments || []} />
      {record.data.transferAttachments?.length ? <SavedDocuments title="إثبات التحويل المحفوظ" files={record.data.transferAttachments} /> : null}
    </View>)}
  </Card></View>;
}
