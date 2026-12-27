import { displayText } from "@/lib/i18n/display-store";
import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord, OpSnapshot } from "@/shared/operations-model";
import { Attachments, Button, Card, Empty, Field, Notice, Row, Select, Signature } from "../operations-ui";
import { SavedDocuments, privateDocument, required, styles, useCommercialActor, type PanelProps, type useCommands } from "./common";
import { CustomerImportPanel } from "./warehouse-stock";

export const documentGroups = [
  { key: "commercialRegistration", label: "السجل التجاري" },
  { key: "taxNumber", label: "الرقم الضريبي" },
  { key: "nationalAddress", label: "العنوان الوطني" },
  { key: "shopLicense", label: "رخصة المحل" },
] as const;
export function customerCatalog(snapshot: OpSnapshot): OpRecord[] {
  return ((snapshot as OpSnapshot & { customerCatalog?: OpRecord[] }).customerCatalog ?? [])
    .filter(record => record.status === "active");
}
export function CustomerSelector({ snapshot, value, onChange }: {
  snapshot: OpSnapshot; value: string; onChange: (value: string) => void;
}) {
  const customers = customerCatalog(snapshot);
  return <View style={styles.stack}>
    <Select label="العميل من الدليل المعتمد" value={value} onChange={onChange} options={[
      { label: "اختر العميل المسجل", value: "" },
      ...customers.map(record => ({ value: record.id, label: `${record.data.name || record.reference} • ${record.data.phone || "هاتف غير مسجل"}` })),
    ]} />
    {!customers.length ? <Notice text="لا يوجد عميل نشط متاح في الدليل؛ راجع خدمة العملاء أو المستودع لتسجيله." /> : null}
    {value && !customers.some(record => record.id === value) ? <Notice text="العميل المحدد لم يعد متاحًا؛ اختره من الدليل الحالي." tone="error" /> : null}
  </View>;
}

type CustomerForm = {
  name: string; responsible: string; phone: string; commercialRegistration: string;
  taxNumber: string; nationalAddress: string; shopLicense: string; email: string;
};
const fields: { key: keyof CustomerForm; label: string }[] = [
  { key: "name", label: "اسم العميل / المنشأة" }, { key: "responsible", label: "الشخص المسؤول" },
  { key: "phone", label: "رقم التواصل" }, { key: "commercialRegistration", label: "رقم السجل التجاري" },
  { key: "taxNumber", label: "الرقم الضريبي" }, { key: "nationalAddress", label: "العنوان الوطني" },
  { key: "shopLicense", label: "رقم رخصة المحل" }, { key: "email", label: "البريد الإلكتروني (اختياري)" },
];
export function CustomerMasterForm({ record, snapshot, commands, onClose }: {
  record?: OpRecord; snapshot: OpSnapshot; commands: ReturnType<typeof useCommands>; onClose: () => void;
}) {
  const actor = useCommercialActor(snapshot);
  const [base] = useState(record);
  const [form, setForm] = useState<CustomerForm>(() => Object.fromEntries(fields.map(field => [field.key, String(record?.data[field.key] || "")])) as CustomerForm);
  const [documents, setDocuments] = useState<Record<string, any[]>>(() => Object.fromEntries(documentGroups.map(group => [group.key, record?.data.documents?.[group.key] || []])));
  const [signature, setSignature] = useState("");
  const [error, setError] = useState("");
  const stale = !!base && (!record || record.id !== base.id || record.version !== base.version);
  const update = (key: keyof CustomerForm, value: string) => { setSignature(""); setForm(current => ({ ...current, [key]: value })); };
  const save = async () => {
    if (!actor.customerWriter || stale || fields.some(field => field.key !== "email" && !required(form[field.key])) ||
      documentGroups.some(group => !documents[group.key]?.length || documents[group.key].some(file => !privateDocument(file))) ||
      (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) || !signature) {
      setError("استكمل جميع بيانات العميل وأرفق المجموعات الأربع من المستندات الخاصة، ثم وقّع أخيرًا. راجع البريد الاختياري وصلاحية نسخة السجل."); return;
    }
    setError("");
    await commands.execute("customer.save", { ...Object.fromEntries(fields.map(field => [field.key, form[field.key].trim()])), documents, signature }, base, onClose);
  };
  if (!actor.customerWriter) return null;
  return <Card title={base ? `استكمال العميل ${base.reference}` : "تسجيل عميل جديد"}>
    <Notice text="تسجيل كامل لخدمة العملاء والمستودع فقط. السجل المستورد غير المكتمل يبقى تحت المراجعة ولا يظهر للبائع حتى اعتماده بالحفظ." />
    <Row>{fields.map(field => <Field key={field.key} label={field.label} value={form[field.key]} onChange={value => update(field.key, value)} />)}</Row>
    {documentGroups.map(group => <View key={group.key} style={styles.item}>
      <Text style={styles.title}>{group.label} — مستند إلزامي</Text>
      <Attachments value={documents[group.key]} onChange={files => { setSignature(""); setDocuments(current => ({ ...current, [group.key]: files })); }} />
    </View>)}
    {stale ? <Notice text="تغيرت نسخة العميل؛ أغلق النموذج ثم افتحه لمراجعة النسخة الجديدة." tone="error" /> : null}
    <Text style={styles.meta}>الخطوة الأخيرة — توقيع تسجيل العميل</Text>
    <Signature value={signature} onChange={setSignature} />
    <Row><Button title="حفظ وتفعيل العميل" onPress={save} disabled={commands.disabled || stale} /><Button title="إلغاء تسجيل العميل" onPress={onClose} secondary disabled={commands.disabled} /></Row>
    {error || commands.errorFor(["customer.save"], base) ? <Notice text={error || commands.errorFor(["customer.save"], base)} tone="error" /> : null}
  </Card>;
}

export function CustomerDirectory({ snapshot, run, busy, commands }: PanelProps & { commands: ReturnType<typeof useCommands> }) {
  const actor = useCommercialActor(snapshot);
  const [formId, setFormId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const registered = actor.customerWriter ? snapshot.records.filter(record => String(record.kind) === "customer" && ["active", "needs_review"].includes(record.status)) : [];
  const rows = [...new Map([...customerCatalog(snapshot), ...registered].map(record => [record.id, record])).values()];
  const record = registered.find(row => row.id === formId);
  return <View style={styles.stack}>
    <Card title="دليل العملاء">
      <Row><Field label="بحث العملاء" value={query} onChange={setQuery} />{actor.customerWriter ? <Button title="تسجيل عميل كامل" onPress={() => setFormId("new")} disabled={commands.disabled} /> : null}</Row>
      {!rows.length ? <Empty text="لا يوجد عملاء متاحون في الدليل الحالي." /> : rows.filter(row => `${row.data.name} ${row.data.phone} ${row.reference} ${displayText(String(row.data.name || ""))}`.toLowerCase().includes(query.trim().toLowerCase())).map(row => <View key={row.id} style={styles.item}>
        <Text style={styles.title}>{row.data.name || row.reference} — {row.status === "needs_review" ? "يحتاج مراجعة واستكمال" : "نشط"}</Text>
        <Text style={styles.meta}>المصدر: {row.id.startsWith("legacy-customer-") || row.id.startsWith("customer-") || row.data.legacyCustomerId != null ? "عميل سابق موجود" : row.data.importSourceKey || row.data.importSource ? "مستورد من ملف" : "مسجل يدويًا"}</Text>
        <Text style={styles.text}>{row.data.responsible || "—"} • {row.data.phone || "—"}</Text>
        {actor.customerWriter ? <>
          {fields.filter(field => !["name", "responsible", "phone"].includes(field.key)).map(field => <Text key={field.key} style={styles.meta}>{field.label}: {row.data[field.key] || "غير مسجل"}</Text>)}
          {documentGroups.map(group => row.data.documents?.[group.key]?.length ? <SavedDocuments key={group.key} title={group.label} files={row.data.documents[group.key]} /> : null)}
          {row.status === "needs_review" ? <Button title="استكمال بيانات ومستندات العميل" secondary onPress={() => setFormId(row.id)} disabled={commands.disabled} /> : null}
          {row.status === "active" && row.data.commercialWorkflowVersion === 2 && !row.id.startsWith("legacy-customer-") ? <Button title="تعديل بيانات العميل" secondary onPress={() => setFormId(row.id)} disabled={commands.disabled} /> : null}
        </> : null}
      </View>)}
    </Card>
    {actor.customerWriter && formId && (formId === "new" || record) ? <CustomerMasterForm key={formId} record={record} snapshot={snapshot} commands={commands} onClose={() => setFormId(null)} /> : null}
    {actor.customerWriter ? <CustomerImportPanel snapshot={snapshot} run={run} busy={busy} /> : null}
  </View>;
}
