import React, { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { pairsText } from "@/shared/operations-model";
import {
  Card,
  Button,
  Field,
  Select,
  Empty,
  Notice,
  Row,
} from "../operations-ui";
import { Collections } from "./collection";
import {
  DeliveryForm,
  MarketingDecision,
  MissingProduction,
} from "./order-actions";
import { OrderForm } from "./order-form";
import {
  ModulePrint,
  RecordMeta,
  SendRecord,
  dateTime,
  editable,
  linesOf,
  money,
  number,
  openDelivery,
  productText,
  remaining,
  stockVariants,
  styles,
  useCommands,
  useCommercialActor,
  variantKey,
  type PanelProps,
  type Variant,
} from "./common";

export function SalesPanel({ snapshot, run, busy }: PanelProps) {
  const actor = useCommercialActor(snapshot);
  const commands = useCommands(run, busy);
  const orders = snapshot.records.filter((r) => r.kind === "sales_order");
  const invoices = snapshot.records.filter((r) => r.kind === "invoice");
  const variants = useMemo(() => stockVariants(snapshot), [snapshot]);
  const [formId, setFormId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [deliveryId, setDeliveryId] = useState<string | null>(null);
  const editing = orders.find((r) => r.id === formId);
  const query = search.trim().toLocaleLowerCase("ar");
  const filtered = orders.filter(
    (r) =>
      (!query ||
        `${r.reference} ${r.data.customer?.name || ""} ${r.data.customer?.phone || ""} ${linesOf(
          r,
        )
          .map((l) => productText(l))
          .join(" ")}`
          .toLocaleLowerCase("ar")
          .includes(query)) &&
      (filter === "all" ||
        (filter === "marketing"
          ? r.status === "sent"
          : filter === "warehouse"
            ? openDelivery(r)
            : r.status === filter)),
  );
  const receivedReturns = snapshot.records.filter(
    (r) =>
      r.kind === "return" &&
      ["received", "accepted", "completed", "finalized"].includes(r.status),
  );
  const billed = invoices
    .filter(
      (r) =>
        !["draft", "pending", "rejected", "cancelled", "void"].includes(
          r.status,
        ),
    )
    .reduce((sum, r) => sum + number(r.data.amount), 0);
  const returnAmount = receivedReturns.reduce(
    (sum, r) => sum + number(r.data.amount),
    0,
  );
  if (!actor.allowed("sales"))
    return (
      <Notice
        text="لا تملك صلاحية الوصول إلى المبيعات والتحصيل."
        tone="error"
      />
    );
  return (
    <View style={styles.stack}>
      <Card title="المبيعات والتحصيل">
        <Notice
          text={`المفوتر الفعلي: ${money(billed)} ريال • المرتجعات المستلمة: ${money(returnAmount)} ريال • صافي المبيعات: ${money(billed - returnAmount)} ريال. من السجلات المخوّل بها فقط؛ الطلبات والتحصيل لا تدخل في صافي المبيعات.`}
        />
        <Row>
          {actor.salesWriter ? (
            <Button
              title="طلب عميل جديد"
              onPress={() => setFormId("new")}
              disabled={commands.disabled}
            />
          ) : null}
          <Field
            label="بحث الطلبات"
            value={search}
            onChange={setSearch}
            placeholder="العميل أو المنتج أو المرجع"
          />
          <Select
            label="صندوق / حالة"
            value={filter}
            onChange={setFilter}
            options={[
              { label: "كل الطلبات", value: "all" },
              { label: "المسودات", value: "draft" },
              { label: "اعتماد التسويق", value: "marketing" },
              { label: "صندوق المستودع المعتمد", value: "warehouse" },
              { label: "المرفوضة", value: "rejected" },
              { label: "تم التسليم", value: "delivered" },
            ]}
          />
        </Row>
        <ModulePrint
          title="المبيعات والتحصيل — الطلبات والفواتير والمخزون"
          rows={[
            ...orders,
            ...invoices,
            ...snapshot.records.filter(
              (r) => r.kind === "collection" || r.kind === "return",
            ),
            ...snapshot.movements,
          ]}
        />
        {commands.error ? <Notice text={commands.error} tone="error" /> : null}
      </Card>
      {formId && (formId === "new" || (editing && actor.salesEdit(editing))) ? (
        <View style={styles.stack}>
          {editing?.status === "sent" ? (
            <Notice text="يمكن تعديل الطلب المرسل قبل الاعتماد والفاتورة والصرف أو الإنتاج المرتبط فقط. الحفظ يعيده إلى المسودة؛ أعد الإرسال صراحةً من بطاقة السجل المحدث بتوقيع إرسال جديد." />
          ) : null}
          {editing && !editable(editing, snapshot) ? (
            <Notice
              text="تغيرت حالة الطلب أو ظهرت آثار منفذة؛ احتُفظ بمدخلاتك وتوقيعك للمراجعة، لكن حفظ التعديل معطل. لا تُعدل البيانات المعتمدة أو المصروفة مباشرةً."
              tone="warning"
            />
          ) : null}
          <OrderForm
            key={formId}
            record={editing}
            snapshot={snapshot}
            variants={variants}
            commands={{
              ...commands,
              disabled:
                commands.disabled ||
                (!!editing && !editable(editing, snapshot)),
            }}
            onClose={() => setFormId(null)}
          />
          {editing && !editable(editing, snapshot) ? (
            <Button
              title="إغلاق نموذج التعديل المحتفظ به"
              onPress={() => setFormId(null)}
              secondary
              disabled={commands.disabled}
            />
          ) : null}
        </View>
      ) : null}
      <Card
        title={
          filter === "warehouse"
            ? "صندوق المستودع — الطلبات المعتمدة"
            : "طلبات العملاء والإجراء المطلوب"
        }
      >
        {!filtered.length ? (
          <Empty text="لا توجد طلبات مطابقة في النطاق الجديد." />
        ) : (
          filtered.map((record) => {
            const lines = linesOf(record);
            const due = record.data.dueAt as string | undefined;
            const overdue =
              due &&
              !Number.isNaN(Date.parse(due)) &&
              !Number.isNaN(Date.parse(snapshot.serverTime)) &&
              Date.parse(snapshot.serverTime) > Date.parse(due) &&
              openDelivery(record);
            const canEdit =
              editable(record, snapshot) && actor.salesEdit(record);
            const action =
              record.status === "sent"
                ? canEdit
                  ? "قرار مدير التسويق / تعديل قبل الأثر ثم إعادة إرسال صريحة"
                  : "قرار مدير التسويق"
                : editable(record, snapshot)
                  ? "تعديل ثم إرسال إلى التسويق"
                  : openDelivery(record)
                    ? "تسليم المستودع وفوترة الفعلي / طلب إنتاج الناقص"
                    : "مراجعة الفواتير والعمليات المنفذة";
            return (
              <View key={record.id} style={styles.item}>
                <Text style={styles.title}>
                  {record.reference} — {record.data.customer?.name || "—"}
                </Text>
                <RecordMeta
                  record={record}
                  snapshot={snapshot}
                  action={action}
                />
                {record.data.customer?.phone ? (
                  <Text style={styles.meta}>
                    هاتف العميل: {record.data.customer.phone}
                  </Text>
                ) : null}
                {record.data.approvedAt || due ? (
                  <Notice
                    text={`اعتماد الخادم: ${dateTime(record.data.approvedAt)} • آخر موعد تسليم: ${dateTime(due)}${overdue ? " — تجاوز المهلة" : ""}. المهلة 48 ساعة باستبعاد الجمعة بتوقيت الرياض؛ مصدر الموعد هو الخادم.`}
                  />
                ) : null}
                {lines.map((line, index) => {
                  const stock = variants.find(
                    (v) => variantKey(v) === variantKey(line as Variant),
                  );
                  const outstanding = remaining(line);
                  const shortage = Math.max(
                    0,
                    outstanding - Math.max(0, stock?.pairs || 0),
                  );
                  const linked = snapshot.records.filter(
                    (r) =>
                      r.kind === "production_order" &&
                      r.data.salesOrderId === record.id &&
                      r.data.name === line.name &&
                      r.data.size === line.size &&
                      r.data.color === line.color &&
                      (r.data.salesLineIndex === undefined ||
                        r.data.salesLineIndex === index),
                  );
                  return (
                    <View key={index} style={styles.item}>
                      <Text style={styles.text}>
                        {productText(line)} • الباركود:{" "}
                        {line.barcode || "غير مسجل"}
                      </Text>
                      <Text style={styles.meta}>
                        المطلوب: {pairsText(number(line.pairs))} • المسلّم
                        فعليًا: {pairsText(number(line.deliveredPairs))} •
                        المتبقي: {pairsText(outstanding)}
                      </Text>
                      {openDelivery(record) ? (
                        <Text style={styles.meta}>
                          المتاح الفعلي:{" "}
                          {pairsText(Math.max(0, stock?.pairs || 0))} • الناقص
                          عن المخزون: {pairsText(shortage)}
                        </Text>
                      ) : null}
                      {linked.length ? (
                        <Text style={styles.meta}>
                          أوامر إنتاج مرتبطة:{" "}
                          {linked
                            .map(
                              (r) =>
                                `${r.reference} (${number(r.data.pairs)} زوج)`,
                            )
                            .join("، ")}
                        </Text>
                      ) : null}
                      {shortage >
                        linked.reduce(
                          (sum, r) => sum + number(r.data.pairs),
                          0,
                        ) &&
                      openDelivery(record) &&
                      actor.salesEdit(record) ? (
                        <MissingProduction
                          record={record}
                          index={index}
                          shortage={Math.max(
                            0,
                            shortage -
                              linked.reduce(
                                (sum, r) => sum + number(r.data.pairs),
                                0,
                              ),
                          )}
                          commands={commands}
                        />
                      ) : null}
                    </View>
                  );
                })}
                {canEdit ? (
                  <Row>
                    <Button
                      title={
                        record.status === "sent"
                          ? "تعديل المرسل قبل الأثر"
                          : "تعديل الطلب"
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
                          ? "إعادة إرسال وإشعار مدير التسويق"
                          : record.status === "rejected"
                            ? "إعادة الإرسال للتسويق"
                            : "إرسال إلى مدير التسويق"
                      }
                      commands={commands}
                    />
                  </Row>
                ) : null}
                {record.status === "sent" &&
                !canEdit &&
                actor.salesEdit(record) ? (
                  <SendRecord
                    key={`send:${record.id}`}
                    record={record}
                    title="إعادة إشعار مدير التسويق"
                    commands={commands}
                  />
                ) : null}
                {record.status === "sent" && actor.marketing ? (
                  <MarketingDecision
                    key={`${record.id}:${record.version}`}
                    record={record}
                    commands={commands}
                  />
                ) : null}
                {openDelivery(record) && actor.warehouse ? (
                  <>
                    <Button
                      title={
                        deliveryId === record.id
                          ? "إغلاق نموذج التسليم"
                          : "تسجيل التسليم الفعلي"
                      }
                      onPress={() =>
                        setDeliveryId(
                          deliveryId === record.id ? null : record.id,
                        )
                      }
                      secondary
                      disabled={commands.disabled}
                    />
                    {deliveryId === record.id ? (
                      <DeliveryForm
                        key={`${record.id}:${record.version}`}
                        record={record}
                        variants={variants}
                        commands={commands}
                      />
                    ) : null}
                  </>
                ) : null}
              </View>
            );
          })
        )}
      </Card>
      <Card title="الفواتير الفعلية وبنود البيع">
        {!invoices.length ? (
          <Empty text="لا توجد فواتير تسليم نهائية." />
        ) : (
          invoices.map((invoice) => {
            const orderId =
              invoice.data.salesOrderId ??
              invoice.data.orderId ??
              invoice.data.saleId;
            const order = orders.find((r) => r.id === orderId);
            const lines = linesOf(invoice);
            return (
              <View key={invoice.id} style={styles.item}>
                <Text style={styles.title}>
                  {invoice.data.invoiceNumber || invoice.reference} —{" "}
                  {invoice.data.customer?.name ||
                    order?.data.customer?.name ||
                    "—"}
                </Text>
                <RecordMeta
                  record={invoice}
                  snapshot={snapshot}
                  action="مراجعة الفاتورة الفعلية وطباعتها — لا تعديل مباشر"
                />
                <Text style={styles.text}>
                  التاريخ: {invoice.data.invoiceDate || "غير مسجل"} • المبلغ:{" "}
                  {money(invoice.data.amount)} ريال • طلب العميل:{" "}
                  {order?.reference || orderId || "غير مسجل"}
                </Text>
                {lines.map((line, index) => {
                  const source = line.name
                    ? line
                    : typeof line.index === "number" && order
                      ? linesOf(order)[line.index]
                      : line;
                  return (
                    <Text key={index} style={styles.text}>
                      {productText(source || line)} • المباع بهذه الفاتورة:{" "}
                      {pairsText(number(line.pairs))}
                      {order && typeof line.index === "number"
                        ? ` • باقي الطلب الحالي: ${pairsText(remaining(linesOf(order)[line.index] || {}))}`
                        : ""}
                    </Text>
                  );
                })}
                {!lines.length ? (
                  <Text style={styles.meta}>
                    تفاصيل الأزواج من حركة البيع المرتبطة:{" "}
                    {snapshot.movements
                      .filter(
                        (m) => m.type === "sale" && m.recordId === invoice.id,
                      )
                      .map((m) => `${productText(m)}: ${pairsText(m.pairs)}`)
                      .join("، ") || "غير مسجلة في الفاتورة الحالية"}
                  </Text>
                ) : null}
                <Text style={styles.meta}>
                  التوقيع: {invoice.data.signature ? "موثق" : "راجع سجل الحدث"}
                </Text>
              </View>
            );
          })
        )}
      </Card>
      {actor.salesWriter ? (
        <Collections snapshot={snapshot} orders={orders} commands={commands} />
      ) : null}
      <Card title="المخزون التام الفعلي — من الحركات الجديدة">
        {!variants.length ? (
          <Empty text="لم يسجل مخزون تام بعد. لا تستخدم بيانات الأرشيف." />
        ) : (
          variants.map((v) => (
            <View key={variantKey(v)} style={styles.item}>
              <Text style={styles.text}>
                {productText(v)} • {v.barcode || "بلا باركود"}
              </Text>
              <Text style={styles.meta}>
                الرصيد الحالي: {pairsText(v.pairs)}
              </Text>
            </View>
          ))
        )}
      </Card>
    </View>
  );
}
