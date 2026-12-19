import React, { useRef, useState } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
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
import { OrderReviewDetails, ProductionOrderInboxCard } from "./yarn";
import { OrderWarehouseProgress, orderReceiptTime } from "./order-details";
import { OrderQuantity } from "./order-quantity";
import { OrderComposition } from "./order-composition";
import { ProductionOrderDeletion } from "./order-deletion";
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

/** Mirrors the server's conservative pre-effect guard; the server remains authoritative. */
function orderHasVisibleEffects(
  snapshot: PanelProps["snapshot"],
  orderId: string,
) {
  return snapshot.records.some(
    (item) =>
      (item.kind === "batch" && item.data.orderId === orderId) ||
      (item.kind === "yarn_request" &&
        item.data.productionOrderId === orderId &&
        item.status !== "draft"),
  );
}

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
  resolutionNotes: "",
});
type SendConfirmation = {
  record: OpRecord;
  actorId: number;
  repeated: boolean;
};
function OrderSendConfirmation({
  confirmation,
  snapshot,
  onClose,
}: {
  confirmation: SendConfirmation | null;
  snapshot: PanelProps["snapshot"];
  onClose: () => void;
}) {
  const { user } = useAuth();
  if (
    !confirmation ||
    !user ||
    user.isActive === 0 ||
    confirmation.actorId !== user.id
  )
    return null;
  const { record, repeated } = confirmation;
  const recipient = snapshot.staff.find(
    (person) => person.id === record.assigneeId,
  );
  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <View
        style={{
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.35)",
          padding: 16,
          justifyContent: "center",
          alignItems: "center",
        }}
      >
        <View
          accessibilityViewIsModal
          style={{
            width: "100%",
            maxWidth: 440,
            maxHeight: "90%",
            backgroundColor: "white",
            borderRadius: 14,
            padding: 20,
            gap: 12,
            direction: "rtl",
          }}
        >
          <ScrollView contentContainerStyle={{ gap: 12 }}>
            <Text
              accessibilityRole="alert"
              style={[styles.title, { fontSize: 22, color: "#237451" }]}
            >
              تم الإرسال
            </Text>
            <Text style={styles.text}>
              {repeated
                ? "تم الإرسال مسبقًا؛ لم يتكرر الإرسال أو الإشعار."
                : "تم إرسال أمر الإنتاج بنجاح إلى المستلم."}
            </Text>
            <Text style={styles.text}>رقم الأمر: {record.reference}</Text>
            <Text style={styles.text}>
              المستلم:{" "}
              {recipient?.name ||
                `المستلم المعيّن (${record.assigneeId ?? "غير مسجل"})`}
            </Text>
            {record.data.sentAt ? (
              <Text style={styles.muted}>
                وقت الإرسال: {time(record.data.sentAt)} — بتوقيت الرياض
              </Text>
            ) : null}
          </ScrollView>
          <Button title="إغلاق تأكيد الإرسال" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}
function OrderForm({
  snapshot,
  accountingSnapshot,
  run,
  busy,
  record,
  close,
  onSaved,
}: PanelProps & {
  record?: OpRecord;
  close?: () => void;
  onSaved?: (record: OpRecord, repeated?: boolean) => void;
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
      resolutionNotes: "",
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
    !!form.productId &&
    productCompositionComplete(selectedProduct) &&
    !privileged;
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
    if (record) {
      if (["completed", "filed"].includes(record.status))
        throw new Error(
          "الأمر نهائي للقراءة والطباعة؛ لا يمكن تعديله أو إرساله",
        );
      if (orderHasVisibleEffects(accountingSnapshot ?? snapshot, record.id))
        throw new Error("لا يمكن تعديل أمر له آثار إنتاج أو صرف");
      if (
        Number(form.assigneeId) !== record.assigneeId &&
        (!user ||
          user.isActive === 0 ||
          (user.role !== "admin" && record.ownerId !== user.id))
      )
        throw new Error("تغيير المستلم للمنشئ أو الأدمن فقط");
      if (record.status === "returned") {
        if (
          !user ||
          user.isActive === 0 ||
          (user.role !== "admin" && record.ownerId !== user.id)
        )
          throw new Error("معالجة الأمر المعاد للمنشئ أو الأدمن فقط");
        requireText(form.resolutionNotes, "بيان معالجة الملاحظة");
      }
    }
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
      if (
        !saved?.record?.id ||
        saved.record.status !== "sent" ||
        (record && saved.record.id !== record.id) ||
        orderReceiptIsCurrent(saved.record)
      )
        throw new Error(
          "تعذر تأكيد تحويل الأمر إلى مدير الإنتاج؛ بقي النموذج دون مسح",
        );
      editBase.current = saved.record;
      if (!record) setForm(blank());
      close?.();
      if (saved.idempotent === true) onSaved?.(saved.record, true);
      else onSaved?.(saved.record);
    }, "تم حفظ الأمر وإرساله إلى مدير الإنتاج.");
  return (
    <View style={styles.panel}>
      {record?.status === "returned" ? (
        <>
          <OrderReviewDetails record={record} />
          <Notice text="تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة. عدّل بيانات الأمر لمعالجة سبب عدم الموافقة وملاحظات التعديل، ثم اكتب بيان المعالجة ووقّع من جديد. الحفظ يعيد إرسال نفس المرجع ويطلب استلامًا جديدًا، دون تنفيذ إنتاج أو صرف." />
        </>
      ) : null}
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
      {record?.status === "returned" ? (
        <Field
          label="بيان معالجة الملاحظة"
          value={form.resolutionNotes}
          onChange={(value) => update("resolutionNotes", value)}
          multiline
        />
      ) : null}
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
      {action.notices}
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
    onSaved?: (record: OpRecord, repeated?: boolean) => void;
    onSent?: (record: OpRecord, repeated: boolean) => void;
    onDeleted?: (message: string, record: OpRecord) => void;
  },
) {
  const { record, snapshot } = props;
  const [editing, setEditing] = useState(false);
  const [resending, setResending] = useState(false);
  const [receiver, setReceiver] = useState(String(record.assigneeId ?? ""));
  const [signature, setSignature] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [filing, setFiling] = useState(false);
  const [filingReason, setFilingReason] = useState("");
  const [filingSignature, setFilingSignature] = useState("");
  const { user } = useAuth();
  const [sendConfirmation, setSendConfirmation] =
    useState<SendConfirmation | null>(null);
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد الإرسال؛ احتُفظ بالتوقيع");
    return result;
  }, props.busy);
  const completed = record.status === "completed";
  const filed = record.status === "filed";
  const returned = record.status === "returned";
  const hasEffects = orderHasVisibleEffects(
    props.accountingSnapshot ?? snapshot,
    record.id,
  );
  const creator =
    !!user &&
    user.isActive !== 0 &&
    (user.role === "admin" || record.ownerId === user.id);
  const mutable = !completed && !filed && !hasEffects && (!returned || creator);
  const recipientDecision =
    record.status === "sent" &&
    record.data.returnPending !== true &&
    !hasEffects &&
    record.assigneeId === user?.id &&
    canManageProducts(user);
  const send = () =>
    action.perform(async () => {
      if (!mutable || filing)
        throw new Error(
          "لا يتيح هذا الأمر التعديل أو إعادة الإرسال؛ المعاد للمنشئ أو الأدمن فقط قبل الآثار، والنهائي للقراءة",
        );
      if (receiver && Number(receiver) !== record.assigneeId && !creator)
        throw new Error("تغيير المستلم للمنشئ أو الأدمن فقط");
      if (returned) requireText(resolutionNotes, "بيان معالجة الملاحظة");
      requireSignature(signature);
      const result = await action.issue(
        "order.send",
        {
          signature,
          ...(receiver ? { assigneeId: Number(receiver) } : {}),
          ...(returned ? { resolutionNotes: resolutionNotes.trim() } : {}),
        },
        record,
      );
      if (
        !result?.record ||
        result.record.id !== record.id ||
        result.record.status !== "sent" ||
        orderReceiptIsCurrent(result.record)
      )
        throw new Error(
          "تعذر تأكيد إعادة الإرسال؛ بقيت الحقول والتوقيع دون مسح",
        );
      setSignature("");
      setResolutionNotes("");
      setResending(false);
      if (props.onSent) props.onSent(result.record, result.idempotent === true);
      else if (user)
        setSendConfirmation({
          record: result.record,
          actorId: user.id,
          repeated: result.idempotent === true,
        });
    }, "تم الإرسال");
  const file = () =>
    action.perform(async () => {
      if (!returned || !creator || hasEffects)
        throw new Error(
          "حفظ الطلب دون تنفيذ للمنشئ أو الأدمن فقط لأمر معاد قبل أي آثار",
        );
      requireText(filingReason, "سبب حفظ الطلب دون تنفيذ");
      requireSignature(filingSignature);
      const result = await action.issue(
        "order.file",
        { reason: filingReason.trim(), signature: filingSignature },
        record,
      );
      if (
        !result?.record ||
        result.record.id !== record.id ||
        result.record.status !== "filed" ||
        result.record.data.filingReason !== filingReason.trim()
      )
        throw new Error(
          "تعذر تأكيد الحفظ دون تنفيذ؛ بقي السبب والتوقيع دون مسح",
        );
      setFiling(false);
      setFilingReason("");
      setFilingSignature("");
    }, "تم حفظ الطلب دون تنفيذ؛ المرجع نهائي للقراءة والطباعة دون إنتاج أو صرف.");
  return (
    <Card title={record.reference}>
      <OrderSendConfirmation
        confirmation={
          sendConfirmation?.record.id === record.id ? sendConfirmation : null
        }
        snapshot={snapshot}
        onClose={() => setSendConfirmation(null)}
      />
      <Header record={record} snapshot={snapshot} />
      {editing && mutable ? (
        <OrderForm {...props} close={() => setEditing(false)} />
      ) : (
        <>
          <OrderReviewDetails record={record} />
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
              ? `تم الاستلام والحفظ من ${record.data.receivedByName || record.data.receivedBy} · ${time(record.data.receivedAt)}`
              : returned
                ? "تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة — غير جاهز للإنتاج"
                : filed
                  ? "محفوظ دون تنفيذ — لا استلام أو إنتاج"
                  : "مرسل — بانتظار الاستلام والموافقة"}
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
          {!resending ? (
            <ProductionOrderInboxCard {...props} decisionOnly />
          ) : null}
          {completed ? (
            <Notice text="أمر الإنتاج منتهي؛ لا يتاح تعديله أو إعادة إرساله. تبقى التفاصيل وسجل الإجراءات متاحين للطباعة." />
          ) : filed ? (
            <Notice text="محفوظ دون تنفيذ: حالة نهائية مستقلة عن منتهي؛ لا تعديل أو إرسال أو إنتاج. تبقى التفاصيل والسبب وسجل الإجراءات متاحة للطباعة." />
          ) : !mutable ? (
            <Notice
              text={
                returned
                  ? "تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة؛ لا يملك حسابك صلاحية التعديل أو الحفظ النهائي دون تنفيذ. يتابعه المنشئ أو الأدمن فقط."
                  : "لا يمكن تعديل الأمر أو إعادة إرساله لوجود آثار إنتاج أو صرف."
              }
              tone="warning"
            />
          ) : !filing && (!recipientDecision || resending) ? (
            <>
              {returned ? (
                <Notice
                  text="تم الحفظ بدون تنفيذ — معاد إلى المرسل للمعالجة. عالج سبب عدم الموافقة وملاحظات التعديل ثم أعد الإرسال ببيان معالجة إلزامي وتوقيع جديد لاستلام جديد، أو اختر الحفظ النهائي دون تنفيذ بسبب وتوقيع. لا تُنشأ آثار إنتاج أو صرف."
                  tone="warning"
                />
              ) : null}
              <Select
                label="مدير الإنتاج المستلم"
                value={receiver}
                onChange={setReceiver}
                options={workerOptions(
                  directorStaff(snapshot),
                  "اختيار تلقائي حسب صلاحية الخادم",
                )}
              />
              {returned ? (
                <Field
                  label="بيان معالجة الملاحظة"
                  value={resolutionNotes}
                  onChange={setResolutionNotes}
                  multiline
                />
              ) : null}
              <Signature value={signature} onChange={setSignature} />
              {resending ? (
                <Button
                  title="السابق"
                  secondary
                  disabled={action.disabled}
                  onPress={() => setResending(false)}
                />
              ) : null}
            </>
          ) : null}
        </>
      )}
      <RecordPrint
        record={record}
        snapshot={snapshot}
        disabled={props.busy}
        renderActions={(printActions) =>
          editing || filed ? (
            <View style={styles.orderActions}>{printActions}</View>
          ) : (
            <ProductionOrderDeletion
              record={record}
              snapshot={props.accountingSnapshot ?? snapshot}
              run={props.run}
              busy={action.disabled}
              onDeleted={(message, deleted) =>
                props.onDeleted?.(message, deleted)
              }
              onEdit={() => {
                if (mutable && !filing && !action.disabled) setEditing(true);
              }}
              editDisabled={!mutable || filing}
              renderActions={(deletionActions) => (
                <View
                  accessibilityLabel={`إجراءات أمر الإنتاج ${record.reference}`}
                  style={styles.orderActions}
                >
                  {!filed ? (
                    <View style={styles.orderAction}>
                      <Button
                        title={
                          record.status === "draft"
                            ? "إرسال إلى مدير الإنتاج"
                            : "إعادة إرسال وإشعار المستلم"
                        }
                        onPress={() => {
                          if (action.disabled || !mutable || filing) return;
                          if (recipientDecision && !resending)
                            setResending(true);
                          else void send();
                        }}
                        disabled={action.disabled || !mutable || filing}
                      />
                    </View>
                  ) : null}
                  {returned && creator && !hasEffects ? (
                    <View style={styles.orderAction}>
                      <Button
                        title="حفظ الطلب دون تنفيذ"
                        secondary
                        disabled={action.disabled}
                        onPress={() => {
                          if (!action.disabled) setFiling(!filing);
                        }}
                      />
                    </View>
                  ) : null}
                  {printActions}
                  {deletionActions}
                </View>
              )}
            />
          )
        }
      />
      {!editing && filing && returned && creator && !hasEffects ? (
        <View style={styles.group}>
          <Notice
            text="الحفظ دون تنفيذ نهائي؛ لا يلغي المرجع ولا يسجل إنتاجًا أو مخزونًا. اكتب السبب ثم وقّع وأكّد القرار الأخير."
            tone="warning"
          />
          <Field
            label="سبب حفظ الطلب دون تنفيذ"
            value={filingReason}
            onChange={setFilingReason}
            multiline
          />
          <Signature value={filingSignature} onChange={setFilingSignature} />
          <Button
            title="تأكيد حفظ الطلب دون تنفيذ"
            disabled={action.disabled}
            onPress={() => void file()}
          />
          <Button
            title="السابق"
            secondary
            disabled={action.disabled}
            onPress={() => setFiling(false)}
          />
        </View>
      ) : null}
      {!editing ? action.notices : null}
    </Card>
  );
}
export function OrdersPanel(props: PanelProps) {
  const [newOpen, setNewOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState("orders");
  const [savedMessage, setSavedMessage] = useState("");
  const [deletionMessage, setDeletionMessage] = useState("");
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const { user } = useAuth();
  const [sendConfirmation, setSendConfirmation] =
    useState<SendConfirmation | null>(null);
  const sent = (record: OpRecord, repeated = false) => {
    if (user) setSendConfirmation({ record, actorId: user.id, repeated });
  };
  const deleted = (message: string, record: OpRecord) => {
    setDeletionMessage(message);
    setSavedMessage("");
    setDeletedIds((previous) => [...new Set([...previous, record.id])]);
  };
  const saved = (record: OpRecord, repeated = false) => {
    setNewOpen(false);
    setTab("orders");
    sent(record, repeated);
    setSavedMessage(
      `تم حفظ ${record.reference} (${orderKindLabel(record.data.orderKind)}) وإرساله إلى مدير الإنتاج. تابع الاستلام والموافقة أو ملاحظات المستلم هنا؛ التنفيذ وطلب المواد من شاشة الإنتاج للمخوّلين.`,
    );
  };
  const orders = props.snapshot.records
    .filter(
      (record) =>
        record.kind === "production_order" &&
        record.status !== "deleted" &&
        record.data.adminLifecycle?.state !== "deleted" &&
        !deletedIds.includes(record.id),
    )
    .filter((record) =>
      `${record.reference} ${record.data.name} ${record.status}`.includes(
        filter,
      ),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const followUp = orders.filter(
    (record) =>
      tab !== "filed" &&
      record.status === "returned" &&
      !!user &&
      (record.ownerId === user.id || user.role === "admin"),
  );
  const filedOrders = orders.filter(
    (record) =>
      record.status === "filed" &&
      !!user &&
      (record.ownerId === user.id || user.role === "admin"),
  );
  const otherOrders = orders.filter(
    (record) =>
      record.status !== "filed" &&
      !followUp.some((item) => item.id === record.id),
  );
  const visibleOrders = tab === "filed" ? filedOrders : otherOrders;
  return (
    <View style={styles.panel}>
      <OrderSendConfirmation
        confirmation={sendConfirmation}
        snapshot={props.snapshot}
        onClose={() => setSendConfirmation(null)}
      />
      {savedMessage ? <Notice text={savedMessage} tone="success" /> : null}
      {deletionMessage ? (
        <Notice text={deletionMessage} tone="success" />
      ) : null}
      <Row>
        <Button
          title="أوامر الإنتاج"
          secondary={tab !== "orders"}
          disabled={props.busy}
          onPress={() => setTab("orders")}
        />
        <Button
          title="الأوامر المحفوظة"
          secondary={tab !== "filed"}
          disabled={props.busy}
          onPress={() => setTab("filed")}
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
      ) : (
        <>
          <Row>
            {tab === "orders" ? (
              <Button
                title={newOpen ? "إخفاء نموذج الأمر" : "أمر إنتاج جديد"}
                onPress={() => setNewOpen(!newOpen)}
                disabled={props.busy}
              />
            ) : null}
            <Field
              label="بحث في أوامر الإنتاج"
              value={filter}
              onChange={setFilter}
              placeholder="المرجع أو اسم المنتج"
            />
          </Row>
          {tab === "orders" && newOpen ? (
            <Card title="أمر إنتاج جديد">
              <OrderForm {...props} onSaved={saved} />
            </Card>
          ) : null}
          {!visibleOrders.length && !followUp.length ? (
            <Empty
              text={
                tab === "filed"
                  ? "لا توجد أوامر محفوظة نهائيًا تملك صلاحية عرضها."
                  : "لا توجد أوامر إنتاج ضمن السجلات المخوّل بها."
              }
            />
          ) : (
            <>
              {followUp.length ? (
                <View style={styles.group}>
                  <Text style={styles.title}>
                    متابعة المنشئ — تم الحفظ بدون تنفيذ، معاد إلى المرسل
                    للمعالجة
                  </Text>
                  <Notice
                    text="تم الحفظ بدون تنفيذ: الأوامر التالية معادة إلى المرسل للمعالجة وليست نهائية أو جاهزة للإنتاج؛ عالج سبب عدم الموافقة وملاحظات التعديل وأعد الإرسال صراحةً لاستلام جديد، أو اختر الحفظ النهائي دون تنفيذ."
                    tone="warning"
                  />
                  {followUp.map((record) => (
                    <OrderCard
                      key={record.id}
                      {...props}
                      record={record}
                      onSaved={saved}
                      onSent={sent}
                      onDeleted={deleted}
                    />
                  ))}
                </View>
              ) : null}
              {visibleOrders.map((record) => (
                <OrderCard
                  key={record.id}
                  {...props}
                  record={record}
                  onSaved={saved}
                  onSent={sent}
                  onDeleted={deleted}
                />
              ))}
            </>
          )}
        </>
      )}
    </View>
  );
}
