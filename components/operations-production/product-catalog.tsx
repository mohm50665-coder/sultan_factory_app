import React, { useState } from "react";
import { Text, View } from "react-native";
import { useAuth } from "../../lib/auth-context";
import { operationDepartment } from "../../shared/operations-engine";
import { PRODUCT_TYPES } from "../../shared/operations-model";
import type {
  OpActor,
  OpRecord,
  OpSnapshot,
} from "../../shared/operations-model";
import { orderSizeOptions } from "../../shared/operations-order-input";
import {
  orderTechnicalSpecifications,
  validateOrderComposition,
} from "../../shared/operations-order-composition";
import type { OrderYarnComponent } from "../../shared/operations-order-composition";
import {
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
  PanelProps,
  requireSignature,
  requireText,
  styles,
  useAction,
} from "./common";
import { OrderComposition } from "./order-composition";

export function canManageProducts(actor?: OpActor | null): boolean {
  return (
    !!actor &&
    actor.isActive !== 0 &&
    (actor.role === "admin" ||
      (["manager", "supervisor"].includes(actor.role) &&
        operationDepartment(actor) === "production"))
  );
}

/** The server catalog includes virtual legacy records; never derive masters from orders or stock. */
export function catalogProducts(snapshot: OpSnapshot): OpRecord[] {
  const catalog = (snapshot as OpSnapshot & { productCatalog?: OpRecord[] })
    .productCatalog;
  return (
    catalog ??
    snapshot.records.filter((record) => String(record.kind) === "product")
  ).filter(
    (record) => String(record.kind) === "product" && record.status === "active",
  );
}

const normalized = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLocaleLowerCase();
export function searchProducts(
  products: OpRecord[],
  query: string,
  size = "",
): OpRecord[] {
  const term = normalized(query);
  if (term.length < 2) return [];
  return products.filter(
    (product) =>
      (!size || String(product.data.size ?? "") === size) &&
      normalized(
        [
          product.data.name,
          product.data.size,
          product.data.color,
          product.data.colorNumber,
          product.data.type,
          product.reference,
        ].join(" "),
      ).includes(term),
  );
}

export function productLabel(product: OpRecord): string {
  return `${product.data.name || "منتج قديم يحتاج استكمالًا"} · ${product.data.size || "المقاس غير مسجل"} · ${product.data.color || "اللون غير مسجل"}${product.data.colorNumber ? ` (${product.data.colorNumber})` : ""} · ${product.data.type || "النوع غير مسجل"} · الإصدار ${product.version}`;
}

export function legacyProduct(product?: OpRecord): boolean {
  return !!product && /^legacy-product-\d+$/.test(product.id);
}

export function ProductPicker({
  products,
  productId,
  onSelect,
}: {
  products: OpRecord[];
  productId: string;
  onSelect: (product: OpRecord) => void;
}) {
  const [query, setQuery] = useState("");
  const [size, setSize] = useState("");
  const matches = searchProducts(products, query, size);
  const selected = products.find((product) => product.id === productId);
  const options = [...matches];
  if (selected && !options.some((product) => product.id === selected.id))
    options.unshift(selected);
  return (
    <View style={styles.group}>
      <Row>
        <Field
          label="بحث عن منتج محفوظ"
          value={query}
          onChange={setQuery}
          placeholder="حرفان على الأقل من الاسم أو اللون؛ جميع النتائج دون حد"
        />
        <Select
          label="مقاس البحث (اختياري)"
          value={size}
          onChange={setSize}
          options={[
            { label: "جميع المقاسات", value: "" },
            ...orderSizeOptions(size),
          ]}
        />
      </Row>
      <Select
        label="المنتج المحفوظ"
        value={productId}
        onChange={(id) => {
          const product = products.find((item) => item.id === id);
          if (product) onSelect(product);
        }}
        options={[
          { label: "اختر منتجًا محفوظًا من نتائج البحث", value: "" },
          ...options.map((product) => ({
            label: productLabel(product),
            value: product.id,
          })),
        ]}
      />
      <Text style={styles.muted}>
        {query.trim().length < 2
          ? "اكتب حرفين على الأقل لعرض جميع المنتجات المطابقة، ثم اختر المنتج."
          : `نتائج البحث: ${matches.length} منتج — دون حد لعدد النتائج`}
      </Text>
    </View>
  );
}

export function productCompositionComplete(product?: OpRecord): boolean {
  try {
    validateOrderComposition(product?.data.yarnComposition);
    return true;
  } catch {
    return false;
  }
}

const blankProduct = () => ({
  name: "",
  size: "",
  color: "",
  colorNumber: "",
  type: PRODUCT_TYPES[0],
  yarnComposition: [{ name: "", percentage: "" }] as OrderYarnComponent[],
  signature: "",
});

function ProductForm(
  props: PanelProps & { record?: OpRecord; close: () => void },
) {
  const { record } = props;
  const { user } = useAuth();
  const [form, setForm] = useState(() => ({
    ...blankProduct(),
    ...Object.fromEntries(
      ["name", "size", "color", "colorNumber", "type"].map((field) => [
        field,
        record?.data[field] ??
          blankProduct()[field as keyof ReturnType<typeof blankProduct>],
      ]),
    ),
    yarnComposition:
      Array.isArray(record?.data.yarnComposition) &&
      record.data.yarnComposition.length
        ? record.data.yarnComposition.map((row: OrderYarnComponent) => ({
            ...row,
          }))
        : blankProduct().yarnComposition,
    signature: "",
  }));
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد الحفظ؛ احتُفظ بالبيانات والتوقيع");
    return result;
  }, props.busy);
  const update = (field: string, value: any) =>
    setForm((previous) => ({ ...previous, [field]: value }));
  const save = () =>
    action.perform(async () => {
      if (!canManageProducts(user))
        throw new Error(
          "إدارة ملف المنتجات للأدمن ومدير الإنتاج أو مشرف الإنتاج فقط",
        );
      requireText(form.name, "اسم المنتج");
      requireText(form.size, "المقاس");
      requireText(form.color, "اسم اللون");
      requireText(form.type, "نوع المنتج");
      requireSignature(form.signature);
      const yarnComposition = validateOrderComposition(form.yarnComposition);
      const result = await action.issue(
        "product.save",
        {
          name: form.name.trim(),
          size: form.size.trim(),
          color: form.color.trim(),
          colorNumber: form.colorNumber.trim(),
          type: form.type,
          yarnComposition,
          technicalSpecifications:
            orderTechnicalSpecifications(yarnComposition),
          signature: form.signature,
          ...(record
            ? { productId: record.id, productVersion: record.version }
            : {}),
        },
        record && !legacyProduct(record) ? record : undefined,
      );
      if (!result?.record?.id || result.record.status !== "active")
        throw new Error(
          "تعذر تأكيد حفظ المنتج؛ حدّث الملف قبل المحاولة مجددًا",
        );
      props.close();
    }, "تم حفظ المنتج ومواصفاته الفنية في ملف المنتجات.");
  return (
    <View style={styles.panel}>
      {action.notices}
      {legacyProduct(record) ? (
        <Notice text="هذا منتج قديم؛ الحفظ ينشئ ملفًا معتمدًا مرتبطًا به دون تغيير الأوامر السابقة." />
      ) : null}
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
      <Text style={styles.muted}>
        المواصفات الفنية مشتقة تلقائيًا من تركيبة الخيوط؛ يلزم مجموع 100% دون
        مقاس افتراضي.
      </Text>
      <Signature
        value={form.signature}
        onChange={(value) => update("signature", value)}
      />
      <Row>
        <Button
          title={record ? "حفظ تعديل المنتج" : "حفظ المنتج في الملف"}
          disabled={action.disabled || !canManageProducts(user)}
          onPress={() => save()}
        />
        <Button
          title="إلغاء"
          secondary
          disabled={action.disabled}
          onPress={props.close}
        />
      </Row>
    </View>
  );
}

function ProductCard(props: PanelProps & { record: OpRecord }) {
  const { record } = props;
  const { user } = useAuth();
  const privileged = canManageProducts(user);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reason, setReason] = useState("");
  const [signature, setSignature] = useState("");
  const action = useAction(async (command) => {
    const result = await props.run(command);
    if (!result) throw new Error("تعذر تأكيد الحذف؛ احتُفظ بالسبب والتوقيع");
    return result;
  }, props.busy);
  const remove = () =>
    action.perform(async () => {
      if (!privileged) throw new Error("لا تملك صلاحية حذف المنتج");
      requireText(reason, "سبب حذف المنتج");
      requireSignature(signature);
      await action.issue(
        "product.delete",
        {
          productId: record.id,
          productVersion: record.version,
          reason: reason.trim(),
          signature,
        },
        legacyProduct(record) ? undefined : record,
      );
      setDeleting(false);
      setReason("");
      setSignature("");
    }, "تم حذف المنتج من الاختيار الجديد؛ تبقى بيانات الأوامر السابقة محفوظة.");
  return (
    <Card title={productLabel(record)}>
      {action.notices}
      {editing ? (
        <ProductForm
          key={`${record.id}:${record.version}`}
          {...props}
          close={() => setEditing(false)}
        />
      ) : (
        <>
          <Text style={styles.text}>
            ملف المنتج: {record.reference || record.id} · الإصدار{" "}
            {record.version}
          </Text>
          <Text style={styles.text}>
            المواصفات الفنية:{" "}
            {orderTechnicalSpecifications(record.data.yarnComposition) ||
              record.data.technicalSpecifications ||
              "غير مكتملة — استكمل تركيبة الخيوط بنسبة 100%"}
          </Text>
          {legacyProduct(record) ? (
            <Text style={styles.muted}>
              منتج قديم؛ يلزم استكمال الحقول الناقصة قبل استخدامه في أمر جديد.
            </Text>
          ) : null}
          {privileged ? (
            <Row>
              <Button
                title="تعديل ملف المنتج"
                secondary
                disabled={props.busy || action.disabled}
                onPress={() => {
                  setDeleting(false);
                  setEditing(true);
                }}
              />
                <Button
                  title={deleting ? "إلغاء حذف المنتج" : "حذف المنتج من الملف"}
                  danger
                  secondary
                  disabled={action.disabled}
                  onPress={() => setDeleting(!deleting)}
                />
            </Row>
          ) : null}
          {deleting && privileged ? (
            <View style={styles.group}>
              <Notice
                text="الحذف موثّق ولا يغيّر هوية أو مواصفات الأوامر السابقة."
                tone="warning"
              />
              <Field
                label="سبب حذف المنتج"
                value={reason}
                onChange={setReason}
                multiline
              />
              <Signature value={signature} onChange={setSignature} />
              <Button
                title="تأكيد حذف المنتج"
                danger
                disabled={action.disabled}
                onPress={() => remove()}
              />
            </View>
          ) : null}
        </>
      )}
    </Card>
  );
}

export function ProductCatalogPanel(props: PanelProps) {
  const { user } = useAuth();
  const privileged = canManageProducts(user);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [size, setSize] = useState("");
  const products = catalogProducts(props.snapshot);
  const matches =
    query.trim().length >= 2
      ? searchProducts(products, query, size)
      : products.filter((product) => !size || product.data.size === size);
  return (
    <View style={styles.panel}>
      <Notice text="ملف المنتجات المعتمدة: الهوية وتركيبة الخيوط والمواصفات الفنية فقط. اختيار منتج في أمر الإنتاج يملأ بياناته تلقائيًا دون تغيير ملفه." />
      {!privileged ? (
        <Text style={styles.muted}>
          الملف للقراءة والاختيار؛ الإضافة والتعديل والحذف للأدمن ومدير الإنتاج
          أو مشرف الإنتاج.
        </Text>
      ) : null}
      <Row>
        {privileged ? (
          <Button
            title={open ? "إخفاء نموذج المنتج" : "إضافة منتج إلى الملف"}
            disabled={props.busy}
            onPress={() => setOpen(!open)}
          />
        ) : null}
        <Field
          label="بحث في ملف المنتجات"
          value={query}
          onChange={setQuery}
          placeholder="حرفان على الأقل للبحث؛ تعرض جميع النتائج"
        />
        <Select
          label="تصفية المنتجات بالمقاس (اختياري)"
          value={size}
          onChange={setSize}
          options={[
            { label: "جميع المقاسات", value: "" },
            ...orderSizeOptions(size),
          ]}
        />
      </Row>
      {open && privileged ? (
        <Card title="منتج جديد">
          <ProductForm {...props} close={() => setOpen(false)} />
        </Card>
      ) : null}
      {query.trim().length === 1 ? (
        <Text style={styles.muted}>
          أدخل حرفين على الأقل لتصفية النتائج بالبحث.
        </Text>
      ) : null}
      {!matches.length ? (
        <Empty text="لا توجد منتجات مطابقة في الملف المعتمد." />
      ) : (
        matches.map((record) => (
          <ProductCard
            key={`${record.id}:${record.version}`}
            {...props}
            record={record}
          />
        ))
      )}
    </View>
  );
}
