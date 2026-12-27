import React, { useMemo, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpRecord } from "@/shared/operations-model";
import { pairsText } from "@/shared/operations-model";
import { buildCommercialReports, commercialBusinessDate } from "@/shared/operations-commercial-reports";
import { Card, Button, Field, Select, Empty, Notice, Row } from "../operations-ui";
import { Collections } from "./collection";
import { ApprovalProvenance, DeliveryForm, MarketingDecision, MissingProduction, OwnerResolution } from "./order-actions";
import { OrderForm } from "./order-form";
import { CustomerDirectory } from "./customer-directory";
import { InvoiceForm } from "./invoice-form";
import { WarehouseStockPanel } from "./warehouse-stock";
import { CommercialReportsPanel } from "./commercial-reports";
import { ProductCostsPanel } from "./product-costs";
import { ReturnsPanel } from "./returns";
import { CommercialTabs, CommandConfirmation, ModulePrint, RecordMeta, SavedDocuments, SendRecord, commercialV2, dateTime, editable, linesOf, money, number, openDelivery, productText, remaining, stockVariants, styles, useCommands, useCommercialActor, useCommercialSession, variantKey, type PanelProps, type Variant } from "./common";

/** Remount every editor/decision immediately on account, permissions or session change. */
export function SalesPanel(props: PanelProps) {
  const session = useCommercialSession();
  return <SalesWorkspace key={session} {...props} session={session} />;
}
export function WarehousePanel(props: PanelProps) {
  const session = useCommercialSession();
  return <SalesWorkspace key={`warehouse:${session}`} {...props} session={session} workspace="warehouse" />;
}
function SalesWorkspace({ snapshot, accountingSnapshot, run, busy, session, workspace = "sales" }: PanelProps & { session: string; workspace?: "sales" | "warehouse" }) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy, session);
  const warehouseWorkspace = workspace === "warehouse";
  const [tab, setTab] = useState(warehouseWorkspace ? "warehouse" : actor.salesWriter || actor.marketing ? "orders" : actor.warehouse ? "warehouse" : "customers");
  const [formId, setFormId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [deliveryId, setDeliveryId] = useState<string | null>(null);
  const [deliveryBase, setDeliveryBase] = useState<OpRecord | undefined>();
  const [editBase, setEditBase] = useState<OpRecord | undefined>();
  const variants = useMemo(() => stockVariants(snapshot), [snapshot]);
  const orders = snapshot.records.filter(record => record.kind === "sales_order" && (!warehouseWorkspace ||
    ["approved", "partial", "partially_delivered", "delivered"].includes(record.status) &&
    (!commercialV2(record) || !!record.data.warehouseReceivedAt)));
  const financial = accountingSnapshot ?? snapshot;
  const invoices = financial.records.filter(record => record.kind === "invoice");
  const editing = orders.find(record => record.id === formId);
  const query = search.trim().toLocaleLowerCase("ar");
  const filtered = orders.filter(record => (!query || `${record.reference} ${record.data.customer?.name || ""} ${record.data.customer?.phone || ""} ${linesOf(record).map(line => productText(line)).join(" ")}`.toLocaleLowerCase("ar").includes(query)) &&
    (filter === "all" || (filter === "marketing" ? record.status === "sent" : filter === "warehouse" ? openDelivery(record) : record.status === filter)));
  const through = commercialBusinessDate(financial.serverTime);
  const summary = useMemo(() => through ? buildCommercialReports(financial, "1900-01-01", through).totals : null, [financial, through]);
  const allowed = warehouseWorkspace ? actor.warehouse && snapshot.permissions.includes("warehouse") : actor.allowed("sales") || actor.customerWriter || actor.warehouse;
  if (!allowed) return <Notice text="لا تملك صلاحية الوصول إلى المبيعات والتحصيل." tone="error" />;
  const tabs = warehouseWorkspace ? [
    { value: "warehouse", label: "المخزون وتسجيل المنتجات" },
    { value: "costs", label: "تكلفة المنتجات" },
    { value: "orders", label: "طلبات المستودع المعتمدة" },
    { value: "returns", label: "المرتجعات" },
    { value: "reports", label: "التقارير والطباعة" },
  ] : [
    ...(actor.allowed("sales") || actor.warehouse ? [{ value: "orders", label: "طلبات العملاء" }] : []),
    ...(actor.allowed("sales") ? [{ value: "invoices", label: "الفواتير الفعلية" }, ...(actor.salesWriter ? [{ value: "collections", label: "التحصيل" }] : [])] : []),
    { value: "customers", label: "دليل العملاء" },
    ...(actor.warehouse || actor.allowed("sales") ? [{ value: "warehouse", label: actor.warehouse ? "المستودع وتسجيل المنتجات" : "أرصدة المستودع" }] : []),
    ...(actor.allowed("sales") ? [{ value: "reports", label: "التقارير والطباعة" }] : []),
  ];
  const openEditor = (record?: OpRecord) => { setEditBase(record); setFormId(record?.id || "new"); };
  const staleEditor = !!editBase && (!editing || editBase.version !== editing.version);
  return <View style={styles.stack}>
    <Card title={warehouseWorkspace ? "المستودعات" : "المبيعات والتحصيل"}>
      {!warehouseWorkspace && actor.allowed("sales") ? <Notice text={summary ? `المفوتر الفعلي: ${money(summary.invoiceAmount)} ريال • المرتجعات المستلمة: ${money(summary.returnAmount)} ريال • صافي المبيعات: ${money(summary.netSalesAmount)} ريال. يشمل التصحيحات الموثقة حتى ${through}؛ طلبات العملاء والصرف والتحصيل لا تُحسب كفاتورة.` : "تعذر تأكيد تاريخ الملخص المحاسبي من الخادم؛ لا تعرض الأرصدة كأصفار."} /> : null}
      <CommercialTabs tabs={tabs} value={tab} onChange={setTab} />
    </Card>
    {tab === "orders" ? <>
      <Card title="طلبات العملاء والإجراء المطلوب">
        <Row>{actor.salesWriter && !warehouseWorkspace ? <Button title="طلب عميل جديد" onPress={() => openEditor()} disabled={commands.disabled} /> : null}<Field label="بحث الطلبات" value={search} onChange={setSearch} placeholder="العميل أو المنتج أو المرجع" /><Select label="صندوق / حالة" value={filter} onChange={setFilter} options={[
          { label: "كل الطلبات", value: "all" }, { label: "المسودات", value: "draft" }, { label: "اعتماد التسويق", value: "marketing" }, { label: "معتمد بانتظار إرسال صاحبه", value: "approved_returned" }, { label: "صندوق المستودع المعتمد", value: "warehouse" }, { label: "المرفوضة", value: "rejected" }, { label: "محفوظة دون تنفيذ", value: "filed" }, { label: "تم التسليم", value: "delivered" },
        ]} /></Row>
        <ModulePrint title="طلبات العملاء وحالاتها" rows={orders} />
      </Card>
      {!warehouseWorkspace && formId && actor.salesWriter && (formId === "new" || (editing && actor.salesEdit(editing))) ? <View style={styles.stack}>
        {editing && (!editable(editing, snapshot) || staleEditor) ? <Notice text="تغيرت حالة الطلب أو نسخته؛ لا يمكن حفظ التعديل حتى إغلاقه وإعادة مراجعته." tone="warning" /> : null}
        <OrderForm key={formId} record={editing} snapshot={snapshot} variants={variants} commands={{ ...commands, disabled: commands.disabled || staleEditor || (!!editing && !editable(editing, snapshot)) }} onClose={() => { setFormId(null); setEditBase(undefined); }} />
      </View> : null}
      <Card title={filter === "warehouse" ? "صندوق المستودع — المرسل إليه صراحةً" : "سجلات طلبات العملاء"}>
        {!filtered.length ? <Empty text="لا توجد طلبات مطابقة في النطاق الحالي." /> : filtered.map(record => {
          const modern = commercialV2(record);
          const canEdit = !warehouseWorkspace && editable(record, snapshot) && actor.salesEdit(record);
          const owner = !warehouseWorkspace && actor.own(record) && actor.salesWriter;
          const canShortage = owner && (modern ? ["draft", "sent", "approved_returned", "approved", "partial"].includes(record.status) : openDelivery(record));
          const due = record.data.dueAt as string | undefined;
          const overdue = due && Number.isFinite(Date.parse(due)) && Date.parse(snapshot.serverTime) > Date.parse(due) && openDelivery(record);
          const action = record.status === "filed" ? "للقراءة فقط — دون أي أثر" : modern && record.status === "rejected" ? "حفظ صاحب الطلب دون تنفيذ فقط" : record.status === "approved_returned" ? "إرسال صاحب الطلب إلى المستودع بتوقيع جديد" : record.status === "sent" ? "قرار مدير التسويق" : canEdit ? "تعديل ثم إرسال إلى التسويق" : openDelivery(record) ? modern ? "صرف المستودع فقط؛ الفاتورة الفعلية منفصلة" : "تسليم المستودع وفوترة الفعلي" : "مراجعة العمليات المنفذة";
          return <View key={record.id} style={styles.item}>
            <Text style={styles.title}>{record.reference} — {record.data.customer?.name || "—"}</Text>
            <RecordMeta record={record} snapshot={snapshot} action={action} />
            <Text style={styles.meta}>هاتف العميل: {record.data.customer?.phone || "غير مسجل"}</Text>
            <ApprovalProvenance record={record} />
            {due || record.data.warehouseReceivedAt ? <Notice text={`إرسال المستودع: ${dateTime(record.data.warehouseReceivedAt)} • آخر موعد تسليم: ${dateTime(due)}${overdue ? " — تجاوز المهلة" : ""}. المهلة 48 ساعة باستبعاد الجمعة بتوقيت الرياض؛ مصدر الموعد هو الخادم.`} /> : modern && record.status === "approved_returned" ? <Notice text="اعتمد المدير الطلب وأعاده لصاحبه. لم يرسل للمستودع ولم تبدأ مهلة التسليم بعد." /> : null}
            {record.status === "filed" ? <Notice text="محفوظ دون تنفيذ؛ لا تعديل أو إرسال أو إنتاج أو صرف أو أثر مالي." /> : null}
            {linesOf(record).map((line, index) => {
              const stock = variants.find(variant => variantKey(variant) === variantKey(line as Variant));
              const shortage = Math.max(0, remaining(line) - Math.max(0, stock?.pairs || 0));
              const linked = snapshot.records.filter(link => link.kind === "production_order" && link.data.salesOrderId === record.id && link.data.name === line.name && link.data.size === line.size && link.data.color === line.color && (link.data.salesLineIndex === undefined || link.data.salesLineIndex === index) && !(link.status === "filed" && link.data.filingStage === "approval"));
              const outstandingShortage = Math.max(0, shortage - linked.reduce((sum, link) => sum + number(link.data.pairs), 0));
              return <View key={index} style={styles.item}>
                <Text style={styles.text}>{productText(line)} • رقم اللون: {line.colorNumber || "—"} • الباركود التلقائي: {line.barcode || "غير مسجل"}</Text>
                <Text style={styles.meta}>المطلوب: {pairsText(number(line.pairs))} • المسلم فعليًا: {pairsText(number(line.deliveredPairs))} • المتبقي: {pairsText(remaining(line))}</Text>
                {canShortage || openDelivery(record) ? <Text style={styles.meta}>المتاح الفعلي: {pairsText(Math.max(0, stock?.pairs || 0))} • النقص: {pairsText(shortage)}</Text> : null}
                {linked.length ? <Text style={styles.meta}>أوامر إنتاج مرتبطة: {linked.map(link => `${link.reference} (${pairsText(number(link.data.pairs))})`).join("، ")}</Text> : null}
                {canShortage && outstandingShortage > 0 ? <MissingProduction record={record} index={index} shortage={outstandingShortage} commands={commands} /> : null}
              </View>;
            })}
            {record.data.attachments?.length ? <SavedDocuments files={record.data.attachments} title="مرفقات الطلب" /> : null}
            {canEdit ? <Row><Button title={record.status === "sent" ? "تعديل المرسل قبل الأثر" : "تعديل الطلب"} onPress={() => openEditor(record)} secondary disabled={commands.disabled} /><SendRecord record={record} title={record.status === "sent" ? "إعادة إرسال وإشعار مدير التسويق" : "إرسال إلى مدير التسويق"} commands={commands} /></Row> : null}
            {modern && owner && ["approved_returned", "rejected"].includes(record.status) ? <OwnerResolution record={record} commands={commands} /> : null}
            {!warehouseWorkspace && record.status === "sent" && actor.marketing && (!modern || actor.user?.id !== record.ownerId) ? <MarketingDecision record={record} commands={commands} /> : null}
            {openDelivery(record) && actor.warehouse ? <>
              <Button title={deliveryId === record.id ? "إغلاق نموذج التسليم" : "تسجيل التسليم الفعلي"} secondary disabled={commands.disabled} onPress={() => { setDeliveryBase(record); setDeliveryId(deliveryId === record.id ? null : record.id); }} />
              {deliveryId === record.id ? <DeliveryForm key={`${record.id}:${deliveryBase?.version}`} record={record} variants={variants} commands={commands} /> : null}
            </> : null}
          </View>;
        })}
      </Card>
    </> : null}
    {!warehouseWorkspace && tab === "invoices" ? <>
      {actor.salesWriter ? <InvoiceForm snapshot={snapshot} commands={commands} /> : null}
      <Card title="الفواتير الفعلية المحفوظة">
        <ModulePrint title="الفواتير الفعلية" rows={invoices} />
        {!invoices.length ? <Empty text="لا توجد فواتير فعلية مسجلة." /> : invoices.map(invoice => {
          const orderId = invoice.data.saleId || invoice.data.salesOrderId || invoice.data.orderId;
          const order = orders.find(record => record.id === orderId);
          return <View key={invoice.id} style={styles.item}>
            <Text style={styles.title}>{invoice.data.invoiceNumber || invoice.reference} — {invoice.data.customer?.name || order?.data.customer?.name || "—"}</Text>
            <RecordMeta record={invoice} snapshot={financial} action="عرض المستند الفعلي وطباعته — لا تعديل مباشر" />
            <Text style={styles.text}>التاريخ: {invoice.data.invoiceDate || "غير مسجل"} • المبلغ: {money(invoice.data.amount)} ريال • الكمية: {pairsText(number(invoice.data.pairs ?? linesOf(invoice).reduce((sum, line) => sum + number(line.pairs), 0)))}</Text>
            <Text style={styles.meta}>الدفع: {({ cash: "نقدي", transfer: "تحويل", credit: "آجل" } as Record<string, string>)[invoice.data.paymentMethod] || "مسار سابق"} • الاستحقاق: {invoice.data.dueDate || "—"} • الطلب: {order?.reference || orderId || "فاتورة خارجية غير مرتبطة"}</Text>
            {linesOf(invoice).map((line, index) => <Text key={index} style={styles.meta}>{productText(line.name ? line : order ? linesOf(order)[line.index] || line : line)} • {pairsText(number(line.pairs))}</Text>)}
            <SavedDocuments title="مستند الفاتورة الفعلية" files={invoice.data.attachments || []} />
            <Text style={styles.meta}>التوقيع: {invoice.data.signature ? "موثق" : "راجع سجل الحدث"}</Text>
          </View>;
        })}
      </Card>
    </> : null}
    {!warehouseWorkspace && tab === "collections" && actor.salesWriter ? <Collections snapshot={snapshot} accountingSnapshot={financial} commands={commands} /> : null}
    {!warehouseWorkspace && tab === "customers" ? <CustomerDirectory snapshot={snapshot} run={run} busy={busy} commands={commands} /> : null}
    {tab === "warehouse" && (actor.warehouse || actor.allowed("sales")) ? <WarehouseStockPanel snapshot={snapshot} run={run} busy={busy} /> : null}
    {warehouseWorkspace && tab === "costs" && actor.warehouse ? <ProductCostsPanel snapshot={snapshot} accountingSnapshot={financial} run={run} busy={busy} /> : null}
    {warehouseWorkspace && tab === "returns" && actor.warehouse ? <ReturnsPanel snapshot={snapshot} accountingSnapshot={financial} run={run} busy={busy} warehouseOnly /> : null}
    {tab === "reports" && (actor.allowed("sales") || warehouseWorkspace && actor.warehouse) ? <CommercialReportsPanel snapshot={financial} run={run} busy={busy} /> : null}
    <CommandConfirmation commands={commands} />
  </View>;
}
