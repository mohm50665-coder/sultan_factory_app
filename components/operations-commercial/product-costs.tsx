import { displayText } from "@/lib/i18n/display-store";
import React, { useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/localized-text";
import type { OpCommand, OpData, OpRecord, OpSnapshot, ProductTechnicalProfile } from "@/shared/operations-model";
import { buildProductCatalog, compatibleProductProfile, normalizeTechnicalProfile, sameProductIdentity, sameYarnComposition } from "@/shared/operations-products";
import { orderTechnicalSpecifications, validateOrderComposition } from "@/shared/operations-order-composition";
import { Button, Card, Empty, Field, Notice, Row, Signature } from "../operations-ui";
import { Check, CommandConfirmation, dateTime, styles, useCommercialActor, useCommercialSession, useCommands, type PanelProps } from "./common";

type CostRow = { name: string; grams: string; price: string; fixed: boolean };
const fingerprint = (record: OpRecord) => JSON.stringify([record.id, record.version, record.status, record.data]);
const quantity = (value: number) => value.toLocaleString("ar-SA", { maximumFractionDigits: 4 });
const costText = (value: number | null | undefined) => value == null ? "غير محسوب" : `${quantity(value)} ريال`;
const legacy = (record: OpRecord) => /^legacy-product-\d+$/.test(record.id);

function warehouseEnabled(value: unknown): boolean {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return false; }
  }
  return !value || typeof value !== "object" || (value as OpData).warehouse !== false;
}
function composition(data: OpData) {
  try { return validateOrderComposition(data.yarnComposition); } catch { return []; }
}
function profileOf(record: OpRecord) {
  const profile = compatibleProductProfile(record.data, record.data.yarnComposition);
  const required = composition(record.data);
  // Actual gram ratios need not equal the requested percentages, but an obsolete yarn cannot be reused.
  if (required.length && profile?.components.some(row => row.grams > 0 && !required.some(item => item.name === row.name))) return undefined;
  return profile;
}
function initialRows(record: OpRecord): CostRow[] {
  const profile = profileOf(record);
  const rows: CostRow[] = (profile?.components ?? []).map(row => ({
    name: row.name, grams: String(row.grams), price: row.unitPricePerKg == null ? "" : String(row.unitPricePerKg), fixed: true,
  }));
  for (const row of rows.length ? [] : composition(record.data)) {
    if (!rows.some(saved => saved.name === row.name)) rows.push({ name: row.name, grams: "", price: "", fixed: false });
  }
  return rows;
}
function numericInput(value: string, label: string, required = false): number | null {
  const text = value.trim().replace(/[٠-٩]/g, char => String(char.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, char => String(char.charCodeAt(0) - 1776)).replace(/٫/g, ".");
  if (!text && !required) return null;
  if (!/^\d+(?:\.\d+)?$/.test(text) || !Number.isFinite(Number(text)) || Number(text) > 2_147_483_647 || (required && Number(text) <= 0))
    throw new Error(required ? `أدخل وزنًا موجبًا صريحًا للخيط ${label} بالجرام.` : `أدخل ${label} رقمًا غير سالب أو اتركه فارغًا إن لم يسجل بعد.`);
  return Number(text);
}
function draftProfile(rows: CostRow[], manufacturing: string): ProductTechnicalProfile {
  if (!rows.length) throw new Error("لا توجد تركيبة أو أوزان مسجلة؛ استكمل الملف الفني من أمر الإنتاج أولًا.");
  return normalizeTechnicalProfile(rows.map(row => ({ name: row.name,
    grams: numericInput(row.grams, row.name, !row.fixed), unitPricePerKg: numericInput(row.price, `سعر الكيلوجرام للخيط ${row.name}`),
  })), numericInput(manufacturing, "تكلفة التصنيع للزوج"));
}

/** Source references come only from explicitly linked, authorized production records, never stock or invoices. */
function productSources(snapshot: OpSnapshot, product: OpRecord) {
  const ids = new Set([product.id, ...(product.data.legacyProductId ? [`legacy-product-${product.data.legacyProductId}`] : [])]);
  return snapshot.records.filter(record => ["production_order", "batch"].includes(record.kind) &&
    ids.has(record.data.productId ?? record.data.productSnapshot?.id) && sameProductIdentity(product.data, record.data) &&
    (product.data.yarnComposition == null || sameYarnComposition(product.data.yarnComposition, record.data.yarnComposition)));
}
function barcodes(snapshot: OpSnapshot, product: OpRecord) {
  return [...new Set([product.data.barcode, product.data.legacyBarcode,
    ...productSources(snapshot, product).map(record => record.data.barcode)].filter(value => typeof value === "string" && value.trim()))];
}
function sameWeights(a: ProductTechnicalProfile, b: ProductTechnicalProfile) {
  return a.components.length === b.components.length && a.components.every(row =>
    b.components.some(other => other.name === row.name && other.grams === row.grams));
}
function sourceBatch(snapshot: OpSnapshot, product: OpRecord, profile?: ProductTechnicalProfile) {
  if (!profile || !product.data.technicalSavedAt) return undefined;
  return productSources(snapshot, product).filter(record => {
    if (record.kind !== "batch" || !record.data.endedAt) return false;
    const actual = compatibleProductProfile(record.data, product.data.yarnComposition);
    return actual && sameWeights(actual, profile) &&
      (record.data.correctedAt || record.data.endedAt) === product.data.technicalSavedAt &&
      (!product.data.technicalSignature || record.data.signature === product.data.technicalSignature);
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** A generic commercial receipt alone is insufficient for a signed technical-cost update. */
function assertCostResponse(result: any, command: OpCommand, base: OpRecord, actorId: number) {
  const saved = result?.record as OpRecord | undefined;
  const reject = () => { throw new Error("تعذر تأكيد تكلفة المنتج وملفه الفني؛ احتُفظ بالبيانات والتوقيع لإعادة المحاولة."); };
  if (!saved || saved.kind !== "product" || saved.status !== "active" || !saved.reference || !saved.data ||
    !Number.isSafeInteger(saved.version) || typeof result.idempotent !== "boolean") return reject();
  if (legacy(base) ? (!saved.id || saved.id.startsWith("legacy-product-") || saved.data.legacyProductId !== base.data.legacyProductId)
    : (saved.id !== base.id || saved.version <= base.version)) return reject();
  if (!sameProductIdentity(saved.data, base.data) ||
    (base.data.yarnComposition != null && !sameYarnComposition(saved.data.yarnComposition, base.data.yarnComposition)) ||
    saved.data.costSignature !== command.data.signature || saved.data.costUpdatedBy !== actorId ||
    typeof saved.data.costUpdatedAt !== "string" || !Number.isFinite(Date.parse(saved.data.costUpdatedAt))) return reject();
  const expected = normalizeTechnicalProfile(command.data.components, command.data.manufacturingCostPerPair);
  const actual = saved.data.technicalProfile as ProductTechnicalProfile | undefined;
  if (!actual || !Array.isArray(actual.components) || actual.components.length !== expected.components.length ||
    expected.components.some(row => !actual.components.some(other => other.name === row.name && other.grams === row.grams && other.unitPricePerKg === row.unitPricePerKg)) ||
    (["pairWeightGrams", "manufacturingCostPerPair", "yarnCostPerPair", "totalCostPerPair", "currency"] as const).some(field => actual[field] !== expected[field])) return reject();
}

/** Remount drafts and pending receipts on every account/permission/session generation, including A → B → A. */
export function ProductCostsPanel(props: PanelProps) {
  const session = useCommercialSession();
  return <ProductCostsWorkspace key={session} {...props} session={session} />;
}
function ProductCostsWorkspace({ snapshot, run, busy, session }: PanelProps & { session: string }) {
  const actor = useCommercialActor(snapshot);
  const canWrite = actor.warehouse && snapshot.permissions.includes("warehouse") && warehouseEnabled(actor.user?.toolPermissions);
  // The catalog supplies identities even before production or warehouse stock. Real records/tombstones win over catalog copies.
  const products = buildProductCatalog(snapshot.records, snapshot.productCatalog ?? []);
  const current = useRef({ products, canWrite, actorId: actor.user?.id });
  current.current = { products, canWrite, actorId: actor.user?.id };
  const guardedRun: PanelProps["run"] = async command => {
    const state = current.current;
    const base = state.products.find(product => product.id === (command.id ?? command.data.productId));
    if (!state.canWrite || !state.actorId || !base || base.version !== (command.version ?? command.data.productVersion))
      throw new Error("تغيرت صلاحية المستودع أو نسخة المنتج؛ أعد فتح المنتج ومراجعته.");
    const result = await run(command);
    assertCostResponse(result, command, base, state.actorId);
    return result;
  };
  const commands = useCommands(guardedRun, busy, `${session}:warehouse-costs:${canWrite}`);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const selected = products.find(product => product.id === selectedId);
  const search = query.trim().toLocaleLowerCase("ar");
  const filtered = products.filter(product => [product.data.name, product.data.size, product.data.color,
    displayText(String(product.data.name || "")), displayText(String(product.data.size || "")), displayText(String(product.data.color || "")),
    product.data.colorNumber, product.reference, product.id, ...barcodes(snapshot, product)].join(" ").toLocaleLowerCase("ar").includes(search));
  if (!canWrite) return <Notice text="تكلفة المنتجات متاحة للمستودع المخوّل فقط؛ لا يملك المندوب صلاحية تعديلها." tone="error" />;
  return <View style={styles.stack}>
    <Card title="تكلفة المنتجات">
      <Text style={styles.meta}>دليل المنتج المعتمد من أمر الإنتاج، بما فيه المنتجات ذات المخزون الصفري. العرض والبحث لا ينشئان منتجًا أو حركة مخزون.</Text>
      <Row><Field label="بحث الاسم / المقاس / اللون / رقمه / الباركود" value={query} onChange={setQuery} /></Row>
      {!filtered.length ? <Empty text="لا توجد منتجات مطابقة في الدليل المصرح به." /> : filtered.map(product => {
        const profile = profileOf(product);
        return <View key={product.id} style={styles.item}>
          <Text style={styles.title}>{product.data.name || "غير مسجل"} • {product.data.size || "غير مسجل"} • {product.data.color || "غير مسجل"}</Text>
          <Text style={styles.meta}>رقم اللون: {product.data.colorNumber || "غير مسجل"} • النوع: {product.data.type || "غير مسجل"} • {product.reference}</Text>
          <CostSummary profile={profile} />
          <Row><Button title={`فتح المنتج ${product.reference}`} secondary onPress={() => { setSelectedId(product.id); setEditing(false); }} disabled={commands.disabled} /></Row>
        </View>;
      })}
    </Card>
    {selectedId && !selected ? <Notice text="لم يعد المنتج متاحًا في النسخة الحالية؛ أغلقه واختر منتجًا من الدليل مجددًا." tone="warning" /> : null}
    {selected ? <Card title={`ملف تكلفة المنتج — ${selected.data.name || selected.reference}`}>
      <ProductCostDetails product={selected} snapshot={snapshot} />
      <Row><Button title={editing ? "إغلاق تعديل التكلفة" : "تعديل تكلفة المنتج"} onPress={() => setEditing(value => !value)} secondary disabled={commands.disabled} />
        <Button title="إغلاق المنتج" onPress={() => { setSelectedId(null); setEditing(false); }} secondary disabled={commands.disabled} /></Row>
      {editing ? <ProductCostEditor key={selected.id} product={selected} commands={commands} onSaved={saved => {
        setEditing(false); setSelectedId(saved.id);
      }} /> : null}
    </Card> : null}
    <CommandConfirmation commands={commands} />
  </View>;
}
function CostSummary({ profile }: { profile?: ProductTechnicalProfile }) {
  return <View style={styles.stack}>
    <Text style={styles.text}>وزن الزوج: {profile && profile.pairWeightGrams > 0 ? `${quantity(profile.pairWeightGrams)} جرام` : "غير مسجل"}</Text>
    <Text style={styles.text}>تكلفة الزوج: {costText(profile?.totalCostPerPair)} • تكلفة الدرزن (12 زوجًا): {costText(profile?.totalCostPerPair == null ? null : profile.totalCostPerPair * 12)}</Text>
  </View>;
}
function ProductCostDetails({ product, snapshot }: { product: OpRecord; snapshot: OpSnapshot }) {
  const data = product.data;
  const profile = profileOf(product);
  const yarns = composition(data);
  const sources = productSources(snapshot, product);
  const batch = sourceBatch(snapshot, product, profile);
  const sourceOrder = batch ? sources.find(record => record.kind === "production_order" && record.id === batch.data.orderId) : undefined;
  const technicalUser = snapshot.staff.find(person => person.id === data.technicalSavedBy);
  const costUser = snapshot.staff.find(person => person.id === data.costUpdatedBy);
  return <View style={styles.stack}>
    <Text style={styles.text}>المنتج: {data.name || "غير مسجل"} • المقاس: {data.size || "غير مسجل"} • اللون: {data.color || "غير مسجل"} • رقم اللون: {data.colorNumber || "غير مسجل"}</Text>
    <Text style={styles.meta}>النوع: {data.type || "غير مسجل"} • الباركود: {barcodes(snapshot, product).join("، ") || "غير مسجل"} • الإصدار: {product.version}</Text>
    <Text style={styles.text}>تركيبة النسب: {yarns.length ? yarns.map(row => `${row.name} ${quantity(row.percentage)}%`).join(" + ") : "غير مسجلة؛ لا تستنتج من الأوزان"}</Text>
    <Text style={styles.meta}>المواصفات الفنية: {data.technicalSpecifications || orderTechnicalSpecifications(data.yarnComposition) || "غير مسجلة"}</Text>
    {!profile?.components.length ? <Notice text="لم تسجل أوزان فنية متوافقة بعد. النسب ليست أوزانًا؛ لا يُفترض وزن الزوج أو أسعار الخيوط." /> : profile.components.map(row => <View key={row.name} style={styles.item}>
      <Text style={styles.text}>الخيط: {row.name} • الوزن الفعلي للزوج: {quantity(row.grams)} جرام</Text>
      <Text style={styles.meta}>سعر الكيلوجرام: {costText(row.unitPricePerKg)} • تكلفة الخيط للزوج: {costText(row.unitPricePerKg == null ? null : row.grams * row.unitPricePerKg / 1000)}</Text>
    </View>)}
    <Text style={styles.meta}>تكلفة الخيوط للزوج: {costText(profile?.yarnCostPerPair)} • التصنيع للزوج: {costText(profile?.manufacturingCostPerPair)}</Text>
    <CostSummary profile={profile} />
    <Text style={styles.meta}>آخر حفظ فني: {dateTime(data.technicalSavedAt)} • المسؤول: {technicalUser?.name || (data.technicalSavedBy ? `#${data.technicalSavedBy}` : "غير مسجل")}</Text>
    <Text style={styles.meta}>مصدر الأوزان: {batch ? `دفعة ${batch.reference}${sourceOrder ? ` ← أمر ${sourceOrder.reference}` : ""}` : profile ? "ملف المنتج المحفوظ؛ مرجع دفعة مطابق غير متاح في السجلات المصرح بها" : "غير مسجل"}</Text>
    <Text style={styles.meta}>آخر تحديث تكلفة: {dateTime(data.costUpdatedAt)} • المسؤول: {costUser?.name || data.costUpdatedByName || (data.costUpdatedBy ? `#${data.costUpdatedBy}` : "غير مسجل")} • التوقيع: {data.costSignature ? "موثق" : "غير مسجل"}</Text>
    <Text style={styles.meta}>مسار الملف الفني وتعديل التركيبة: أمر الإنتاج ← التنفيذ. لا تضيف شاشة التكلفة نوع خيط حرًا ولا تغيّر وزنًا فنيًا محفوظًا.</Text>
  </View>;
}
function ProductCostEditor({ product, commands, onSaved }: {
  product: OpRecord; commands: ReturnType<typeof useCommands>; onSaved: (saved: OpRecord) => void;
}) {
  const [base] = useState(product);
  const [rows, setRows] = useState(() => initialRows(base));
  const [manufacturing, setManufacturing] = useState(() => {
    const value = profileOf(base)?.manufacturingCostPerPair;
    return value == null ? "" : String(value);
  });
  const [reviewed, setReviewed] = useState(false);
  const [signature, setSignature] = useState("");
  const [revision, setRevision] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [baseFingerprint] = useState(() => fingerprint(base));
  const invalidated = useRef(false);
  if (baseFingerprint !== fingerprint(product)) invalidated.current = true;
  const stale = invalidated.current;
  const live = useRef({ stale, disabled: commands.disabled, revision, reviewed, signature });
  live.current = { stale, disabled: commands.disabled, revision, reviewed, signature };
  let profile: ProductTechnicalProfile | undefined;
  let validation = "";
  try {
    if (base.data.technicalProfile && !profileOf(base)) throw new Error("الملف الفني المحفوظ لا يطابق التركيبة الحالية؛ راجعه من أمر الإنتاج قبل التسعير.");
    const saved = profileOf(base);
    if (saved?.components.length && composition(base.data).some(row => !saved.components.some(item => item.name === row.name && item.grams > 0)))
      throw new Error("الأوزان الفنية المحفوظة لا تغطي كل خيوط التركيبة بأوزان موجبة؛ راجع الملف الفني من أمر الإنتاج قبل التسعير.");
    profile = draftProfile(rows, manufacturing);
  } catch (error) { validation = error instanceof Error ? error.message : "راجع الأوزان والأسعار."; }
  const invalidate = () => { setReviewed(false); setSignature(""); setRevision(value => value + 1); setAttempted(false); };
  const changeRow = (index: number, field: "grams" | "price", value: string) => {
    if (commands.disabled || stale || (field === "grams" && rows[index].fixed)) return;
    invalidate(); setRows(current => current.map((row, i) => i === index ? { ...row, [field]: value } : row));
  };
  const save = async () => {
    setAttempted(true);
    const now = live.current;
    if (now.stale || now.disabled || now.revision !== revision || !now.reviewed || !now.signature || validation || !profile) return;
    const data: OpData = { components: profile.components, manufacturingCostPerPair: profile.manufacturingCostPerPair, signature: now.signature };
    if (legacy(base)) Object.assign(data, { productId: base.id, productVersion: base.version });
    await commands.execute("product.cost", data, legacy(base) ? undefined : base, result => onSaved(result.record));
  };
  const error = commands.errorFor(["product.cost"], legacy(base) ? undefined : base);
  return <View style={styles.item}>
    <Text style={styles.title}>تعديل تكلفة المنتج — أسعار بالريال السعودي</Text>
    <Text style={styles.meta}>السعر الفارغ غير مسجل، والصفر الصريح مقبول. الأوزان المحفوظة للقراءة فقط؛ أي وزن ناقص يدخل صراحةً للخيط المحدد في التركيبة دون اشتقاقه من النسب.</Text>
    {rows.map((row, index) => <View key={row.name} style={styles.item}>
      <Text style={styles.text}>{row.name}</Text>
      <Row>{row.fixed ? <Text style={styles.meta}>وزن {row.name} المحفوظ: {quantity(Number(row.grams))} جرام — للقراءة فقط</Text> :
        <Field label={`وزن ${row.name} للزوج (جرام)`} value={row.grams} keyboardType="decimal-pad" compact onChange={value => changeRow(index, "grams", value)} />}
        <Field label={`سعر كيلو ${row.name} (ريال)`} value={row.price} keyboardType="decimal-pad" compact onChange={value => changeRow(index, "price", value)} /></Row>
    </View>)}
    <Row><Field label="تكلفة التصنيع للزوج (ريال)" value={manufacturing} keyboardType="decimal-pad" compact onChange={value => {
      if (commands.disabled || stale) return;
      invalidate(); setManufacturing(value);
    }} /></Row>
    <CostSummary profile={profile} />
    <Text style={styles.meta}>المعادلة: مجموع (جرامات كل خيط × سعر الكيلوجرام ÷ 1000) + تصنيع الزوج. الدرزن = تكلفة الزوج × 12.</Text>
    <Check label="راجعت الأوزان والأسعار وتكلفة التصنيع للنسخة الحالية" checked={reviewed && !stale} disabled={commands.disabled || stale || !!validation} onChange={value => {
      if (live.current.stale || live.current.disabled) return;
      setReviewed(value); setSignature(""); setRevision(current => current + 1);
    }} />
    {reviewed && !stale && !validation ? <><Text style={styles.meta}>التوقيع آخر خطوة؛ أي تغيير في البيانات أو النسخة أو الحساب أو الجلسة يبطل المراجعة السابقة.</Text>
      <Signature key={revision} value={signature} onChange={value => {
        if (!live.current.stale && !live.current.disabled && live.current.revision === revision && live.current.reviewed) setSignature(value);
      }} /></> : null}
    <Row><Button title="تأكيد حفظ تكلفة المنتج" onPress={save} disabled={commands.disabled || stale || !!validation || !reviewed || !signature} /></Row>
    {validation ? <Notice text={validation} tone="warning" /> : null}
    {stale ? <Notice text="تغيرت نسخة المنتج أو بياناته؛ أُبطلت المراجعة والتوقيع. أغلق التعديل وافتحه مجددًا لمراجعة النسخة الحالية." tone="error" /> : null}
    {attempted && !validation && !stale && (!reviewed || !signature) ? <Notice text="راجع البيانات ثم أضف توقيعك الأخير قبل التأكيد." tone="error" /> : null}
    {error ? <Notice text={error} tone="error" /> : null}
  </View>;
}
