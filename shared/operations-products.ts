import { PRODUCT_TYPES, type OpActor, type OpData, type OpRecord, type ProductTechnicalProfile } from "./operations-model";
import { orderTechnicalSpecifications, validateOrderComposition } from "./operations-order-composition";
import { operationalBlockers } from "./operations-admin-lifecycle";

export const PRODUCT_IDENTITY_FIELDS = ["name", "size", "color", "colorNumber", "type"] as const;
export const PRODUCT_BASIC_FIELDS = [...PRODUCT_IDENTITY_FIELDS, "yarnComposition", "technicalSpecifications"] as const;

function productPermissionTools(actor: OpActor): OpData {
  let value = actor.toolPermissions;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as OpData : {};
}

/** Warehouse custody includes maintaining products, not delegating technical access to sales. */
export function canManageProducts(actor: OpActor): boolean {
  if (actor.isActive === 0) return false;
  if (actor.role === "admin") return true;
  const department = String(actor.department ?? "").trim(), tools = productPermissionTools(actor);
  if (["warehouse", "storage", "المستودع", "المستودعات", "التخزين"].includes(department))
    return tools.warehouse !== false && (tools.operations_configured !== true || tools.sales === true);
  return ["manager", "supervisor"].includes(actor.role) && ["production", "الإنتاج", "machines", "المكائن"].includes(department) &&
    (tools.operations_configured !== true || tools.orders === true);
}

/** Shared UI/server predicate; production managers retain their existing technical-cost access. */
export function canManageProductCosts(actor: OpActor): boolean {
  return canManageProducts(actor);
}

export function sameProductIdentity(a: OpData, b: OpData, allowMissing = false): boolean {
  return PRODUCT_IDENTITY_FIELDS.every(field => {
    const left = String(a[field] ?? "").trim(), right = String(b[field] ?? "").trim();
    return (allowMissing && !left) || left === right;
  });
}

export function sameYarnComposition(a: unknown, b: unknown): boolean {
  try {
    const key = (value: unknown) => JSON.stringify(validateOrderComposition(value)
      .map(row => [row.name, row.percentage]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
    return key(a) === key(b);
  } catch { return false; }
}

function requiredText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`حقل ${label} مطلوب وغير صالح`);
  return value.trim();
}

/** Only basic specifications are writable here; profile/costs use separate signed actions. */
export function normalizeProductBasics(data: OpData): OpData {
  const colorNumber = data.colorNumber ?? "";
  if (typeof colorNumber !== "string" || colorNumber.length > 100)
    throw new Error("رقم اللون يجب أن يكون نصًا لا يتجاوز 100 حرف");
  if (!PRODUCT_TYPES.includes(data.type)) throw new Error("نوع المنتج غير صالح");
  const yarnComposition = validateOrderComposition(data.yarnComposition);
  return {
    name: requiredText(data.name, "المنتج", 255),
    size: requiredText(data.size, "المقاس", 100),
    color: requiredText(data.color, "اللون", 100),
    colorNumber: colorNumber.trim(),
    type: data.type,
    yarnComposition,
    technicalSpecifications: orderTechnicalSpecifications(yarnComposition),
  };
}

function nonnegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 2_147_483_647)
    throw new Error(`قيمة ${label} يجب أن تكون رقمًا غير سالب`);
  return value;
}

/** Unknown inputs remain null, including when manufacturing is omitted; explicit zero is meaningful. */
export function normalizeTechnicalProfile(components: unknown, manufacturingCostPerPair?: unknown): ProductTechnicalProfile {
  if (!Array.isArray(components) || components.length > 11) throw new Error("مكونات الزوج غير صالحة");
  const names = new Set<string>();
  const rows = components.map(component => {
    if (!component || typeof component !== "object" || Array.isArray(component)) throw new Error("مكوّن غير صالح");
    const name = requiredText(component.name, "المكوّن", 100);
    if (names.has(name)) throw new Error("مكوّن مكرر");
    names.add(name);
    return { name, grams: nonnegative(component.grams, "وزن المكوّن"),
      unitPricePerKg: component.unitPricePerKg == null ? null : nonnegative(component.unitPricePerKg, "سعر الخيط للكيلوغرام") };
  });
  const pairWeightGrams = rows.reduce((sum, row) => sum + row.grams, 0);
  const manufacturing = manufacturingCostPerPair == null ? null : nonnegative(manufacturingCostPerPair, "تكلفة التصنيع للزوج");
  const priced = rows.some(row => row.grams > 0) && rows.every(row => row.grams === 0 || row.unitPricePerKg !== null);
  const yarnCostPerPair = priced ? rows.reduce((sum, row) => sum + row.grams * (row.unitPricePerKg ?? 0) / 1000, 0) : null;
  return { components: rows, pairWeightGrams, manufacturingCostPerPair: manufacturing, yarnCostPerPair,
    totalCostPerPair: yarnCostPerPair !== null && manufacturing !== null ? yarnCostPerPair + manufacturing : null,
    currency: "SAR" };
}

/** Pricing cannot rewrite observed grams. Missing weights must be entered explicitly for the current composition. */
export function normalizeProductCostProfile(product: OpData, components: unknown, manufacturingCostPerPair: unknown): ProductTechnicalProfile {
  const profile = normalizeTechnicalProfile(components, manufacturingCostPerPair);
  const required = product.yarnComposition == null ? undefined : validateOrderComposition(product.yarnComposition).filter(row => row.percentage > 0);
  const saved = product.technicalProfile == null ? undefined
    : normalizeTechnicalProfile(product.technicalProfile.components, product.technicalProfile.manufacturingCostPerPair);
  if (!required?.length && !saved?.components.length)
    throw new Error("استكمل تركيبة المنتج قبل إدخال أوزان التكلفة؛ لا توجد أوزان فنية مسجلة");
  for (const row of required ?? [])
    if (!profile.components.some(component => component.name === row.name && component.grams > 0))
      throw new Error(`وزن موجب مطلوب للخيط ${row.name} في تركيبة المنتج`);
  for (const row of saved?.components ?? []) {
    const input = profile.components.find(component => component.name === row.name);
    if (!input || input.grams !== row.grams)
      throw new Error("أسماء وأوزان الخيوط الفنية المسجلة ثابتة عند التسعير؛ راجع الملف الفني في الإنتاج");
  }
  for (const row of profile.components)
    if (saved?.components.length ? !saved.components.some(component => component.name === row.name)
      : !required?.some(component => component.name === row.name))
      throw new Error("مكونات التكلفة لا تطابق تركيبة المنتج الحالية");
  return profile;
}

/** A legacy profile without a stored composition is safe only if its named gram ratios match exactly. */
export function productProfileCompatible(product: OpData, composition: unknown): boolean {
  if (!product.technicalProfile) return false;
  if (sameYarnComposition(product.yarnComposition, composition)) return true;
  if (product.yarnComposition != null) return false;
  try {
    const profile = normalizeTechnicalProfile(product.technicalProfile.components, product.technicalProfile.manufacturingCostPerPair);
    if (!(profile.pairWeightGrams > 0)) return false;
    // Legacy grams are observations, not an inferred composition. Preserve them when first
    // completing that same legacy identity; all subsequent saves compare its explicit composition.
    if (Number.isSafeInteger(product.legacyProductId) && product.legacyProductId > 0) return true;
    const expected = validateOrderComposition(composition);
    const positive = profile.components.filter(row => row.grams > 0);
    return positive.length === expected.length && expected.every(row => {
      const component = positive.find(item => item.name === row.name);
      return component && Math.abs(component.grams / profile.pairWeightGrams * 100 - row.percentage) <= 0.005;
    });
  } catch { return false; }
}

export function compatibleProductProfile(product: OpData, composition: unknown): ProductTechnicalProfile | undefined {
  if (!productProfileCompatible(product, composition)) return undefined;
  try { return normalizeTechnicalProfile(product.technicalProfile.components, product.technicalProfile.manufacturingCostPerPair); }
  catch { return undefined; }
}

export interface LegacySavedProduct extends OpData { id: number; name: string; }
function object(value: unknown): OpData {
  if (typeof value === "string") { try { return object(JSON.parse(value)); } catch { return {}; } }
  return value && typeof value === "object" && !Array.isArray(value) ? value as OpData : {};
}
function timestamp(value: unknown): string {
  const date = new Date(value as string | number | Date);
  return value != null && Number.isFinite(date.getTime()) ? date.toISOString() : "1970-01-01T00:00:00.000Z";
}

/** No writes to the old products table: these records are lookup-only until an order materializes one. */
export function legacyProductRecord(product: LegacySavedProduct): OpRecord {
  const details = object(product.yarnDetails);
  const data: OpData = { legacyProductId: product.id, name: product.name, size: product.size ?? "", color: product.color ?? "" };
  for (const field of ["type", "colorNumber", "yarnComposition", "technicalProfile"])
    if (product[field] != null || details[field] != null) data[field] = structuredClone(product[field] ?? details[field]);
  if (data.yarnComposition == null && Array.isArray(details.yarns)) {
    try { data.yarnComposition = validateOrderComposition(details.yarns); } catch { /* Keep incomplete legacy basics incomplete. */ }
  }
  if (!data.technicalProfile) {
    const legacyNames: Record<string, string> = { yarnRubber: "مطاط", yarnSpandex: "إسباندكس", yarnNylon: "نايلون", yarnCotton: "قطن", yarnBamboo: "بامبو", yarnSpan: "إسبان" };
    const inputs = Array.isArray(product.yarnDetails) ? product.yarnDetails
      : Array.isArray(details.components) ? details.components
      : Object.entries(legacyNames).map(([key, name]) => ({ name, grams: details[key] }));
    const components = inputs.flatMap(row => {
      const name = row?.name;
      const grams = Number(row?.grams);
      return typeof name === "string" && name.trim() && Number.isFinite(grams) && grams > 0 ? [{ name, grams }] : [];
    });
    if (components.length) {
      try { data.technicalProfile = normalizeTechnicalProfile(components); }
      catch { /* Invalid legacy observations are not promoted. */ }
    }
  }
  return { id: `legacy-product-${product.id}`, kind: "product", reference: `LEGACY-PRODUCT-${product.id}`,
    status: product.isActive === 0 ? "deleted" : "active", version: 1,
    ownerId: Number(product.createdBy) || 0, assigneeId: null,
    createdAt: timestamp(product.createdAt), updatedAt: timestamp(product.updatedAt ?? product.createdAt), data };
}

/** Tombstones also suppress their legacy counterpart. Real state always wins over virtual/catalog copies. */
export function buildProductCatalog(records: OpRecord[], legacyProducts: (LegacySavedProduct | OpRecord)[] = []): OpRecord[] {
  const real = records.filter(record => record.kind === "product" && !record.id.startsWith("legacy-product-"));
  const legacyIds = new Set(real.map(record => record.data.legacyProductId).filter(id => id != null));
  const ids = new Set(real.map(record => record.id));
  const virtual = legacyProducts.map(product => product.kind === "product" && typeof product.id === "string"
    ? product as OpRecord : legacyProductRecord(product as LegacySavedProduct));
  const available = (record: OpRecord) => record.status === "active" && operationalBlockers(records, record).length === 0;
  return structuredClone([...real.filter(available), ...virtual.filter(record =>
    available(record) && !ids.has(record.id) && !legacyIds.has(record.data.legacyProductId))]);
}
