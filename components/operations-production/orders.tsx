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
import { orderReceiptIsCurrent } from "../../shared/operations-order-receipt";
import {
  canManageProducts,
  catalogProducts,
  legacyProduct,
  productCompositionComplete,
  productLabel,
  ProductCatalogPanel,
  ProductPicker,
} from "./product-catalog";

const customerFields = [
  ["name", "اسم العميل"],
  ["responsible", "الشخص المسؤول"],
  ["phone", "رقم الجوال"],
] as const;
const blank = () => ({
  productId: "",
  productVersion: 0,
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
  const privileged = canManageProducts(user);
  const products = catalogProducts(snapshot);
  const selectedProduct = products.find(
    (product) => product.id === form.productId,
  );
  const compositionLocked =
    !!form.productId && productCompositionComplete(selectedProduct) && !privileged;
  const canEditIdentity = (field: string) => {
    if (!form.productId) return privileged;
    return (
      legacyProduct(selectedProduct) &&
      !String(selectedProduct?.data[field] ?? "").trim()
    );
  };
  const selectProduct = (product: OpRecord) =>
    setForm((previous) => ({
      ...previous,
      productId: product.id,
      productVersion: product.version,
      name: String(product.data.name ?? ""),
      size: String(product.data.size ?? ""),
      color: String(product.data.color ?? ""),
      colorNumber: String(product.data.colorNumber ?? ""),
      type: String(product.data.type ?? ""),
      yarnComposition:
        Array.isArray(product.data.yarnComposition) &&
        product.data.yarnComposition.length
          ? product.data.yarnComposition.map(
              (component: OrderYarnComponent) => ({ ...component }),
            )
          : blank().yarnComposition,
    }));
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
    setForm((previous) => {
      if (
        ["name", "size", "color", "colorNumber", "type"].includes(field) &&
        !canEditIdentity(field)
      )
        return previous;
      if (
        field === "yarnComposition" &&
        (compositionLocked || (!form.productId && !privileged))
      )
        return previous;
      return { ...previous, [field]: value };
    });
  const validate = () => {
    if (!form.productId && !privileged)
      throw new Error(
        "اختر منتجًا محفوظًا؛ إنشاء منتج أو عينة جديدة للأدمن ومدير الإنتاج أو مشرف الإنتاج فقط",
      );
    if (
      form.productId &&
      (!selectedProduct || selectedProduct.version !== form.productVersion)
    )
      throw new Error(
        "تغيّر ملف المنتج أو لم يعد متاحًا؛ اختر المنتج المحفوظ مجددًا قبل الحفظ",
      );
    requireText(form.name, "اسم المنتج");
    requireText(form.size, "المقاس");
    requireText(form.color, "اسم اللون");
    requireText(form.type, "نوع المنتج");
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
      productId: form.productId || (record?.data.productId ? null : undefined),
      productVersion: form.productId ? form.productVersion : undefined,
      technicalSpecifications: orderTechnicalSpecifications(yarnComposition),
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
      <ProductPicker
        products={products}
        productId={form.productId}
        onSelect={selectProduct}
      />
      {form.productId ? (
        <Notice
          text={
            selectedProduct
              ? `المنتج المعتمد المختار: ${productLabel(selectedProduct)}. تُحفظ هويته وإصداره ومواصفاته تلقائيًا مع الأمر؛ تحفظ مواصفاته تلقائيًا دون إعادة تسمية هوية المنتج.`
              : "ملف المنتج المختار غير متاح؛ تبقى بيانات الأمر للقراءة. اختر منتجًا محفوظًا مجددًا قبل الحفظ."
          }
          tone={selectedProduct ? "success" : "warning"}
        />
      ) : (
        <Notice
          text={
            privileged
              ? "لم يُختر منتج محفوظ. الحفظ الصريح ينشئ ملف منتج جديدًا بالبيانات المكتملة؛ لن يُعاد تسمية أي منتج محفوظ."
              : "اختر منتجًا محفوظًا لملء الاسم والمقاس واللون والنوع وتركيبة الخيوط تلقائيًا. لا تملك صلاحية إنشاء منتج أو عينة حرة."
          }
        />
      )}
      {selectedProduct && selectedProduct.version !== form.productVersion ? (
        <Notice
          text={`اختر المنتج مجددًا لمراجعة النسخة الحالية؛ إصدار المنتج في الأمر ${form.productVersion} والإصدار الحالي ${selectedProduct.version}. لن تُستبدل البيانات التاريخية تلقائيًا.`}
          tone="warning"
        />
      ) : null}
      {legacyProduct(selectedProduct) ? (
        <Notice
          text="منتج قديم: استكمل الحقول الناقصة وتركيبة الخيوط بمجموع 100%؛ تُحفظ المواصفات تلقائيًا عند حفظ الأمر."
          tone="warning"
        />
      ) : null}
      {privileged ? (
        <Row>
          <Button
            title="إنشاء منتج / عينة جديدة"
            secondary
            disabled={action.disabled}
            onPress={() =>
              setForm((previous) => ({
                ...previous,
                productId: "",
                productVersion: 0,
                name: "",
                size: "",
                color: "",
                colorNumber: "",
                type: PRODUCT_TYPES[0],
                yarnComposition: blank().yarnComposition,
              }))
            }
          />
          {form.productId ? (
            <Button
              title="إنشاء متغير جديد من المنتج المختار"
              secondary
              disabled={action.disabled}
              onPress={() =>
                setForm((previous) => ({
                  ...previous,
                  productId: "",
                  productVersion: 0,
                }))
              }
            />
          ) : null}
        </Row>
      ) : null}
      <Row>
        {canEditIdentity("name") ? (
          <Field
            label="اسم المنتج"
            value={form.name}
            onChange={(value) => update("name", value)}
          />
        ) : (
          <Text style={styles.text}>
            اسم المنتج: {form.name || "اختر منتجًا محفوظًا"}
          </Text>
        )}
        {canEditIdentity("size") ? (
          <Select
            label="المقاس"
            value={form.size}
            onChange={(value) => update("size", value)}
            options={orderSizeOptions(form.size)}
          />
        ) : (
          <Text style={styles.text}>المقاس: {form.size || "غير مسجل"}</Text>
        )}
        {canEditIdentity("color") ? (
          <Field
            label="اسم اللون"
            value={form.color}
            onChange={(value) => update("color", value)}
          />
        ) : (
          <Text style={styles.text}>اسم اللون: {form.color || "غير مسجل"}</Text>
        )}
        {canEditIdentity("colorNumber") ? (
          <Field
            label="رقم اللون"
            value={form.colorNumber}
            onChange={(value) => update("colorNumber", value)}
          />
        ) : (
          <Text style={styles.text}>
            رقم اللون: {form.colorNumber || "غير مسجل"}
          </Text>
        )}
      </Row>
      <Row>
        <OrderQuantity
          value={form.pairs}
          onChange={(value) => update("pairs", value)}
        />
        {canEditIdentity("type") ? (
          <Select
            label="نوع المنتج"
            value={form.type}
            onChange={(value) => update("type", value)}
            options={PRODUCT_TYPES.map((value) => ({ label: value, value }))}
          />
        ) : (
          <Text style={styles.text}>نوع المنتج: {form.type || "غير مسجل"}</Text>
        )}
      </Row>
      {compositionLocked || (!form.productId && !privileged) ? (
        <Text style={styles.text}>
          المواصفات الفنية المحفوظة:{" "}
          {orderTechnicalSpecifications(form.yarnComposition) ||
            "اختر منتجًا محفوظًا"}
        </Text>
      ) : (
        <OrderComposition
          value={form.yarnComposition}
          onChange={(value) => update("yarnComposition", value)}
        />
      )}
      <Text style={styles.muted}>
        تُحفظ تركيبة الخيوط والمواصفات الفنية تلقائيًا مع هوية المنتج المختار.
        لتغيير هوية منتج محفوظ اختر متغيرًا جديدًا صراحةً؛ لا يُعاد تسمية المنتج
        الأصلي.
      </Text>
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
          disabled={action.disabled || (!form.productId && !privileged)}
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
          الحفظ يرسل الأمر مباشرة إلى مدير الإنتاج. بعد استلام أمر الإنتاج
          بالتوقيع يبدأ التنفيذ من نفس الأمر، وطلب المواد الخام اختياري عند
          الحاجة.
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
          <Text style={styles.muted}>
            ملف المنتج:{" "}
            {record.data.productId
              ? `${record.data.productId} · إصدار المنتج ${record.data.productVersion ?? "غير مسجل"}`
              : "أمر قديم دون ملف منتج مرتبط؛ تبقى بياناته محفوظة للقراءة"}
          </Text>
          <Text style={styles.text}>
            استلام أمر الإنتاج:{" "}
            {orderReceiptIsCurrent(record)
              ? `مستلم من ${record.data.receivedByName || record.data.receivedBy} · ${time(record.data.receivedAt)}`
              : "مرسل — لم يُستلم الإرسال الحالي بعد"}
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
      `تم حفظ ${record.reference} (${orderKindLabel(record.data.orderKind)}) وإرساله إلى مدير الإنتاج. يلزم استلام أمر الإنتاج بالتوقيع قبل التنفيذ؛ طلب المواد الخام اختياري.`,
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
        <Button
          title="ملف المنتجات"
          secondary={tab !== "products"}
          disabled={props.busy}
          onPress={() => setTab("products")}
        />
      </Row>
      {tab === "products" ? (
        <ProductCatalogPanel {...props} />
      ) : tab === "yarn" ? (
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
