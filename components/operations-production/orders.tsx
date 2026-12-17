import React, { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useAuth } from "../../lib/auth-context";
import {
  ORDER_KINDS,
  PRODUCT_TYPES,
  orderKindLabel,
  pairsText,
} from "../../shared/operations-model";
import type { OpRecord } from "../../shared/operations-model";
import {
  orderReceiptAt,
  orderReceiptParts,
  orderSizeOptions,
} from "../../shared/operations-order-input";
import {
  orderTechnicalSpecifications,
  validateOrderComposition,
} from "../../shared/operations-order-composition";
import type { OrderYarnComponent } from "../../shared/operations-order-composition";
import { DateField } from "../date-field";
import { TimeField } from "../time-field";
import {
  Attachments,
  Button,
  Card,
  Empty,
  Field,
  Notice,
  Row,
  Select,
  Signature,
} from "../operations-ui";
import {
  directorStaff,
  Header,
  integer,
  PanelProps,
  RecordPrint,
  requireSignature,
  requireText,
  styles,
  time,
  useAction,
  workerOptions,
} from "./common";
import { YarnPanel } from "./yarn";
import { OrderWarehouseProgress, orderReceiptTime } from "./order-details";
import { OrderQuantity } from "./order-quantity";
import { OrderComposition } from "./order-composition";

const customerFields = [
  ["name", "اسم العميل"],
  ["responsible", "الشخص المسؤول"],
  ["phone", "رقم الجوال"],
] as const;
const blank = () => ({
  name: "",
  size: "",
  color: "",
  colorNumber: "",
  pairs: 0,
  type: PRODUCT_TYPES[0],
  yarnComposition: [{ name: "", percentage: "" }] as OrderYarnComponent[],
  source: "warehouse",
  customer: Object.fromEntries(customerFields.map(([field]) => [field, ""])),
  receiptDate: "",
  receiptTime: "",
  signature: "",
  attachments: [] as any[],
  assigneeId: "",
  planId: "",
  orderKind: "product",
  instructions: "",
});
function OrderForm({
  snapshot,
  run,
  busy,
  record,
  close,
  onSaved,
}: PanelProps & {
  record?: OpRecord;
  close?: () => void;
  onSaved?: (record: OpRecord) => void;
}) {
  const [form, setForm] = useState(() => {
    if (!record) return blank();
    // Legacy duration is not a receipt time and must never return in a new payload.
    const { durationHours: _duration, dueAt, ...data } = record.data;
    const receipt = orderReceiptParts(dueAt);
    return {
      ...blank(),
      ...data,
      yarnComposition:
        Array.isArray(data.yarnComposition) && data.yarnComposition.length
          ? data.yarnComposition.map((component: OrderYarnComponent) => ({
              ...component,
            }))
          : blank().yarnComposition,
      customer: Object.fromEntries(
        customerFields.map(([field]) => [
          field,
          record.data.customer?.[field] ?? "",
        ]),
      ),
      receiptDate: receipt.date,
      receiptTime: receipt.time,
      assigneeId: String(record.assigneeId ?? ""),
      planId: String(record.data.planId ?? ""),
      signature: "",
    };
  });
  const editBase = useRef(record);
  const { user } = useAuth();
  const goals = snapshot.records.filter((goal) => {
    if (
      goal.kind !== "goal" ||
      !["production", "custom"].includes(goal.data.goalType) ||
      !user ||
      (user.role !== "admin" &&
        goal.ownerId !== user.id &&
        goal.assigneeId !== user.id)
    )
      return false;
    if (goal.data.goalType === "custom" && form.type !== "تصنيع خاص")
      return false;
    return (
      ["name", "size", "color", "type"].every((field) => {
        const value = String(form[field as keyof typeof form] ?? "").trim();
        const expected = String(goal.data[field] ?? "").trim();
        return !value || !expected || value === expected;
      }) &&
      (!form.assigneeId ||
        !(goal.data.assigneeId ?? goal.assigneeId) ||
        Number(form.assigneeId) ===
          Number(goal.data.assigneeId ?? goal.assigneeId))
    );
  });
  const action = useAction(async (command) => {
    const result = await run(command);
    if (!result)
      throw new Error("تعذر تأكيد العملية؛ بقي النموذج والتوقيع دون مسح");
    return result;
  }, busy);
  const update = (field: string, value: any) =>
    setForm((previous) => ({ ...previous, [field]: value }));
  const validate = () => {
    requireText(form.name, "اسم المنتج");
    requireText(form.size, "المقاس");
    requireText(form.color, "اسم اللون");
    if (!integer(form.pairs) || form.pairs <= 0)
      throw new Error("عدد الأزواج يجب أن يكون عددًا صحيحًا موجبًا");
    const dueAt = orderReceiptAt(form.receiptDate, form.receiptTime);
    requireText(form.customer.name, "اسم العميل");
    requireText(form.customer.phone, "رقم الجوال");
    if (form.source === "custom")
      requireText(form.customer.responsible, "الشخص المسؤول");
    if (!Array.isArray(form.attachments) || !form.attachments.length)
      throw new Error(
        "التصميم أو صورة المنتج إلزامي؛ أرفق صورة من الجهاز أو الكاميرا أو ملف PDF قبل الحفظ",
      );
    requireSignature(form.signature);
    if (form.planId && !goals.some((goal) => goal.id === form.planId))
      throw new Error(
        "الهدف المختار غير متاح أو لا يطابق المنتج والنوع والمسؤول؛ اختر هدفًا مطابقًا أو ألغ الربط",
      );
    const yarnComposition = validateOrderComposition(form.yarnComposition);
    const { receiptDate: _date, receiptTime: _time, ...payload } = form;
    return {
      ...payload,
      yarnComposition,
      planId: form.planId || null,
      customer: {
        name: form.customer.name,
        responsible: form.customer.responsible,
        phone: form.customer.phone,
      },
      name: form.name.trim(),
      dueAt,
      ...(form.assigneeId
        ? { assigneeId: Number(form.assigneeId) }
        : { assigneeId: undefined }),
    };
  };
  const save = () =>
    action.perform(async () => {
      const saved = await action.issue(
        "order.submit",
        validate(),
        editBase.current,
      );
      if (!saved?.record?.id || saved.record.status !== "sent")
        throw new Error(
          "تعذر تأكيد تحويل الأمر إلى مدير الإنتاج؛ بقي النموذج دون مسح",
        );
      editBase.current = saved.record;
      if (!record) setForm(blank());
      close?.();
      onSaved?.(saved.record);
    }, "تم حفظ الأمر وإرساله إلى مدير الإنتاج.");
  return (
    <View style={styles.panel}>
      {action.notices}
      <Select
        label="نوع أمر الإنتاج"
        value={form.orderKind}
        onChange={(value) => update("orderKind", value)}
        options={[...ORDER_KINDS]}
      />
      <Row>
        <Field
          label="اسم المنتج"
          value={form.name}
          onChange={(value) => update("name", value)}
        />
        <Select
          label="المقاس"
          value={form.size}
          onChange={(value) => update("size", value)}
          options={orderSizeOptions(form.size)}
        />
        <Field
          label="اسم اللون"
          value={form.color}
          onChange={(value) => update("color", value)}
        />
        <Field
          label="رقم اللون"
          value={form.colorNumber}
          onChange={(value) => update("colorNumber", value)}
        />
      </Row>
      <Row>
        <OrderQuantity
          value={form.pairs}
          onChange={(value) => update("pairs", value)}
        />
        <Select
          label="نوع المنتج"
          value={form.type}
          onChange={(value) => update("type", value)}
          options={PRODUCT_TYPES.map((value) => ({ label: value, value }))}
        />
      </Row>
      <OrderComposition
        value={form.yarnComposition}
        onChange={(value) => update("yarnComposition", value)}
      />
      <Select
        label="مصدر الطلب"
        value={form.source}
        onChange={(value) => update("source", value)}
        options={[
          { label: "المستودع", value: "warehouse" },
          { label: "المندوب", value: "representative" },
          { label: "تصنيع خاص / عميل", value: "custom" },
        ]}
      />
      <Text style={styles.muted}>
        {integer(form.pairs) ? pairsText(form.pairs) : "أدخل كمية صحيحة"} ·
        الأسعار والفواتير ليست جزءًا من أمر الإنتاج.
      </Text>
      <Text style={styles.title}>موعد الاستلام المطلوب — بتوقيت الرياض</Text>
      <Row>
        <View
          style={{
            flexGrow: 1,
            flexBasis: 160,
            minWidth: 130,
            maxWidth: "100%",
          }}
        >
          <DateField
            label="تاريخ الاستلام المطلوب"
            value={form.receiptDate}
            onChange={(value) => update("receiptDate", value)}
            defaultToToday={false}
          />
        </View>
        <View
          style={{
            flexGrow: 1,
            flexBasis: 160,
            minWidth: 130,
            maxWidth: "100%",
          }}
        >
          <TimeField
            label="وقت الاستلام المطلوب"
            value={form.receiptTime}
            onChange={(value) => update("receiptTime", value)}
          />
        </View>
      </Row>
      <Text style={styles.muted}>
        وقت التسليم الآلي:{" "}
        {record?.data.sentAt
          ? time(record.data.sentAt)
          : "يسجله النظام عند حفظ وإرسال الأمر إلى مدير الإنتاج"}
      </Text>
      <Text style={styles.title}>
        بيانات العميل طالب الإنتاج — الاسم والجوال إلزاميان
      </Text>
      <Row>
        {customerFields.map(([field, label]) => (
          <Field
            key={field}
            label={label}
            value={form.customer[field] ?? ""}
            keyboardType={field === "phone" ? "phone-pad" : "default"}
            onChange={(value) =>
              update("customer", { ...form.customer, [field]: value })
            }
          />
        ))}
      </Row>
      <Select
        label="مدير الإنتاج المستلم"
        value={form.assigneeId}
        onChange={(value) => update("assigneeId", value)}
        options={workerOptions(
          directorStaff(snapshot),
          "اختيار تلقائي حسب صلاحية الخادم",
        )}
      />
      <Select
        label="هدف الإنتاج المرتبط (اختياري)"
        value={form.planId}
        onChange={(value) => update("planId", value)}
        options={[
          { label: "بدون ربط هدف", value: "" },
          ...goals.map((goal) => ({
            label: `${goal.reference} · ${goal.data.name} · ${goal.data.startDate} إلى ${goal.data.endDate}`,
            value: goal.id,
          })),
          ...(form.planId && !goals.some((goal) => goal.id === form.planId)
            ? [
                {
                  label: "الهدف الحالي غير متاح أو غير مطابق — اختر مجددًا",
                  value: form.planId,
                },
              ]
            : []),
        ]}
      />
      <Text style={styles.muted}>
        تظهر أهداف الإنتاج والتصنيع الخاص المخوّل بها والمطابقة للبيانات
        المدخلة؛ ينتقل الربط إلى دفعة الإنتاج دون تغيير الهدف.
      </Text>
      <Field
        label="تعليمات ومواصفات التنفيذ"
        value={form.instructions}
        onChange={(value) => update("instructions", value)}
        multiline
        placeholder="التفاصيل الإضافية المطلوبة للمنتج أو العينة"
      />
      <Signature
        value={form.signature}
        onChange={(value) => update("signature", value)}
      />
      <Text style={styles.title}>التصميم أو صورة المنتج — إلزامي</Text>
      <Attachments
        value={form.attachments}
        onChange={(value) => update("attachments", value)}
      />
      <Row>
        <Button
          title={
            record
              ? "حفظ التعديل وإرساله لمدير الإنتاج"
              : "حفظ وإرسال أمر الإنتاج"
          }
          onPress={() => void save()}
          disabled={action.disabled}
        />
        {close ? (
          <Button
            title="إلغاء التعديل"
            secondary
            onPress={close}
            disabled={action.disabled}
          />
        ) : null}
      </Row>
      {!record ? (
        <Text style={styles.muted}>
          الحفظ يرسل الأمر مباشرة إلى مدير الإنتاج. يطلب المواد الخام من
          المستودع عند الحاجة فقط، وإلا يبدأ الإنتاج من نفس الأمر.
        </Text>
      ) : null}
    </View>
  );
}
function OrderCard(
  props: PanelProps & {
    record: OpRecord;
    onSaved?: (record: OpRecord) => void;
  },
) {
  const { record, snapshot } = props;
  const [editing, setEditing] = useState(false);
  const [receiver, setReceiver] = useState(String(record.assigneeId ?? ""));
  const [signature, setSignature] = useState("");
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد الإرسال؛ احتُفظ بالتوقيع");
    return result;
  }, props.busy);
  const completed = record.status === "completed";
  const send = () =>
    action.perform(async () => {
      if (completed)
        throw new Error("أمر الإنتاج منتهي؛ لا يمكن إرساله مجددًا");
      requireSignature(signature);
      await action.issue(
        "order.send",
        { signature, ...(receiver ? { assigneeId: Number(receiver) } : {}) },
        record,
      );
      setSignature("");
    });
  return (
    <Card title={record.reference}>
      <Header record={record} snapshot={snapshot} />
      {editing && !completed ? (
        <OrderForm {...props} close={() => setEditing(false)} />
      ) : (
        <>
          {action.notices}
          <Text style={styles.text}>
            نوع الأمر: {orderKindLabel(record.data.orderKind)}
          </Text>
          <Text style={styles.text}>
            {record.data.name} · {record.data.size} · {record.data.type}
          </Text>
          <Text style={styles.text}>
            المواصفات الفنية:{" "}
            {orderTechnicalSpecifications(record.data.yarnComposition) ||
              "غير مسجلة"}
          </Text>
          <Text style={styles.text}>اسم اللون: {record.data.color}</Text>
          {record.data.colorNumber != null && record.data.colorNumber !== "" ? (
            <Text style={styles.text}>
              رقم اللون: {record.data.colorNumber}
            </Text>
          ) : null}
          <Text style={styles.text}>
            {pairsText(Number(record.data.pairs ?? 0))} · موعد الاستلام المطلوب:{" "}
            {orderReceiptTime(record.data.dueAt)} · بتوقيت الرياض
          </Text>
          <Text style={styles.text}>
            وقت التسليم الآلي:{" "}
            {record.data.sentAt
              ? time(record.data.sentAt)
              : "لم يتم التسليم بعد"}
          </Text>
          <OrderWarehouseProgress record={record} />
          {record.data.customer ? (
            <Text style={styles.text}>
              {customerFields
                .filter(([field]) => record.data.customer[field])
                .map(
                  ([field, label]) =>
                    `${label}: ${record.data.customer[field]}`,
                )
                .join(" · ")}
            </Text>
          ) : null}
          {record.data.instructions ? (
            <Text style={styles.text}>
              تعليمات التنفيذ: {record.data.instructions}
            </Text>
          ) : null}
          {completed ? (
            <Notice text="أمر الإنتاج منتهي؛ لا يتاح تعديله أو إعادة إرساله. تبقى التفاصيل وسجل الإجراءات متاحين للطباعة." />
          ) : (
            <>
              <Select
                label="مدير الإنتاج المستلم"
                value={receiver}
                onChange={setReceiver}
                options={workerOptions(
                  directorStaff(snapshot),
                  "اختيار تلقائي حسب صلاحية الخادم",
                )}
              />
              <Signature value={signature} onChange={setSignature} />
            </>
          )}
          <Row>
            <Button
              title="تعديل الأمر"
              secondary
              onPress={() => {
                if (!completed) setEditing(true);
              }}
              disabled={action.disabled || completed}
            />
            <Button
              title={
                record.status === "draft"
                  ? "إرسال إلى مدير الإنتاج"
                  : "إعادة إرسال وإشعار المستلم"
              }
              onPress={() => void send()}
              disabled={action.disabled || completed}
            />
          </Row>
        </>
      )}
      <RecordPrint record={record} snapshot={snapshot} disabled={props.busy} />
    </Card>
  );
}
export function OrdersPanel(props: PanelProps) {
  const [newOpen, setNewOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState("orders");
  const [savedMessage, setSavedMessage] = useState("");
  const saved = (record: OpRecord) => {
    setNewOpen(false);
    setTab("yarn");
    setSavedMessage(
      `تم حفظ ${record.reference} (${orderKindLabel(record.data.orderKind)}) وإرساله إلى مدير الإنتاج. طلب المواد الخام اختياري؛ يمكن بدء الإنتاج مباشرة من الأمر.`,
    );
  };
  const orders = props.snapshot.records
    .filter((record) => record.kind === "production_order")
    .filter((record) =>
      `${record.reference} ${record.data.name} ${record.status}`.includes(
        filter,
      ),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <View style={styles.panel}>
      {savedMessage ? <Notice text={savedMessage} tone="success" /> : null}
      <Row>
        <Button
          title="أوامر الإنتاج"
          secondary={tab !== "orders"}
          disabled={props.busy}
          onPress={() => setTab("orders")}
        />
        <Button
          title="عهدة الإنتاج والمواد الخام"
          secondary={tab !== "yarn"}
          disabled={props.busy}
          onPress={() => setTab("yarn")}
        />
      </Row>
      {tab === "yarn" ? (
        <YarnPanel {...props} />
      ) : (
        <>
          <Row>
            <Button
              title={newOpen ? "إخفاء نموذج الأمر" : "أمر إنتاج جديد"}
              onPress={() => setNewOpen(!newOpen)}
              disabled={props.busy}
            />
            <Field
              label="بحث في أوامر الإنتاج"
              value={filter}
              onChange={setFilter}
              placeholder="المرجع أو اسم المنتج"
            />
          </Row>
          {newOpen ? (
            <Card title="أمر إنتاج جديد">
              <OrderForm {...props} onSaved={saved} />
            </Card>
          ) : null}
          {!orders.length ? (
            <Empty text="لا توجد أوامر إنتاج ضمن السجلات المخوّل بها." />
          ) : (
            orders.map((record) => (
              <OrderCard
                key={record.id}
                {...props}
                record={record}
                onSaved={saved}
              />
            ))
          )}
        </>
      )}
    </View>
  );
}
