import { ORDER_SIZE_OPTIONS } from "./operations-order-input";

export const COMMERCIAL_IMPORT_LIMITS = {
  bytes: 10 * 1024 * 1024,
  rows: 500,
  columns: 32,
  text: 160,
  pairs: 2_147_483_647,
} as const;
export const COMMERCIAL_IMPORT_FIELDS = [
  "name",
  "size",
  "color",
  "colorNumber",
  "barcode",
  "grade",
  "pairs",
  "dozens",
  "quantity",
  "unit",
] as const;
export type CommercialImportField = (typeof COMMERCIAL_IMPORT_FIELDS)[number];
export const CUSTOMER_IMPORT_FIELDS = [
  "name",
  "responsible",
  "phone",
  "commercialRegistration",
  "taxNumber",
  "nationalAddress",
  "shopLicense",
  "email",
  "accountCode",
] as const;
export type CustomerImportField = (typeof CUSTOMER_IMPORT_FIELDS)[number];
export type CommercialImportMapping = Partial<
  Record<CommercialImportField | CustomerImportField, number>
>;
export type CustomerImportLine = Partial<
  Record<CustomerImportField, string>
> & { name: string };
export interface CustomerReviewedRow {
  rowNumber: number;
  customer?: CustomerImportLine;
  missingFields: string[];
  errors: ImportIssue[];
}
export interface StockReceiveLine {
  name: string;
  size: string;
  color: string;
  colorNumber?: string;
  barcode?: string;
  grade: "first" | "second";
  pairs: number;
}
export interface ImportIssue {
  row?: number;
  column?: number;
  field?: string;
  code: string;
  message: string;
}
export interface CommercialRawRow {
  rowNumber: number;
  cells: (string | number | null)[];
}
export interface CommercialReviewedRow {
  rowNumber: number;
  line?: StockReceiveLine;
  errors: ImportIssue[];
}
export interface CommercialImportSource {
  type: "file";
  fileKey: string;
  contentHash: string;
  sourceKey: string;
}
export interface CommercialImportRequest {
  key: string;
  mode: "stock" | "customers";
  sheetName?: string;
  headerRow?: number;
  mapping?: CommercialImportMapping;
}
export interface CommercialImportPreview {
  mode: "stock" | "customers";
  source: CommercialImportSource;
  file: { key: string; name: string; mime: string; size: number };
  format: "xlsx" | "pdf";
  sheets: string[];
  sheetName: string;
  headerRow: number;
  columns: string[];
  mapping: CommercialImportMapping;
  rawRows: CommercialRawRow[];
  rows: CommercialReviewedRow[];
  customerRows?: CustomerReviewedRow[];
  errors: ImportIssue[];
  warnings: string[];
}
const unsafe =
  /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const formula = /^[=+@-]/;
export function normalizeImportDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (n) => String(n.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (n) => String(n.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, ".");
}
function text(value: unknown, label: string, optional = false): string {
  if (value === undefined || value === null || value === "") {
    if (optional) return "";
    throw new Error(`${label} مطلوب`);
  }
  if (typeof value !== "string" && typeof value !== "number")
    throw new Error(`${label} غير صالح`);
  const result = String(value).trim();
  if (!result && !optional) throw new Error(`${label} مطلوب`);
  if (
    result.length > COMMERCIAL_IMPORT_LIMITS.text ||
    unsafe.test(result) ||
    formula.test(result)
  )
    throw new Error(`${label} يحتوي صيغة أو محتوى غير آمن أو طويل`);
  return result;
}
/** Exact base-10 arithmetic: never round fractional pairs, separators or scientific notation. */
export function importQuantityToPairs(
  value: unknown,
  unit: "pairs" | "dozens",
): number {
  if (typeof value !== "number" && typeof value !== "string")
    throw new Error("الكمية مطلوبة بوحدة واضحة");
  const raw = normalizeImportDigits(String(value).trim());
  if (!/^\d{1,10}(?:\.\d{1,6})?$/.test(raw))
    throw new Error("الكمية يجب أن تكون رقمًا غير سالب بلا فواصل أو صيغ");
  const [whole, fraction = ""] = raw.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const numerator = BigInt(whole + fraction) * (unit === "dozens" ? 12n : 1n);
  if (numerator % scale !== 0n)
    throw new Error("الكمية لا تساوي عددًا صحيحًا من الأزواج؛ لا يمكن تقريبها");
  const pairs = Number(numerator / scale);
  if (!Number.isSafeInteger(pairs) || pairs > COMMERCIAL_IMPORT_LIMITS.pairs)
    throw new Error("الكمية تتجاوز الحد المسموح");
  return pairs;
}
function gradeValue(value: unknown): StockReceiveLine["grade"] {
  const v = text(value, "النخب").toLowerCase();
  if (["first", "1", "أول", "اول", "نخب أول", "نخب اول"].includes(v))
    return "first";
  if (
    [
      "second",
      "2",
      "ثان",
      "ثاني",
      "ثانٍ",
      "نخب ثان",
      "نخب ثاني",
      "نخب ثانٍ",
    ].includes(v)
  )
    return "second";
  throw new Error("النخب يجب أن يكون أولًا أو ثانيًا صراحة");
}
export function validateStockReceiveLine(value: unknown): StockReceiveLine {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("صف المخزون غير صالح");
  const v = value as Record<string, unknown>;
  const name = text(v.name, "اسم المنتج"),
    size = text(v.size, "المقاس"),
    color = text(v.color, "اللون");
  if (!(ORDER_SIZE_OPTIONS as readonly string[]).includes(size))
    throw new Error("اختر مقاسًا من قائمة مقاسات أوامر الإنتاج");
  if (
    typeof v.pairs !== "number" ||
    !Number.isSafeInteger(v.pairs) ||
    v.pairs < 0 ||
    v.pairs > COMMERCIAL_IMPORT_LIMITS.pairs
  )
    throw new Error(
      "عدد الأزواج يجب أن يكون صحيحًا وغير سالب ضمن الحد المسموح",
    );
  const barcode = text(v.barcode, "الباركود", true),
    colorNumber = text(v.colorNumber, "رقم اللون", true);
  return {
    name,
    size,
    color,
    ...(colorNumber ? { colorNumber } : {}),
    ...(barcode ? { barcode } : {}),
    grade: gradeValue(v.grade),
    pairs: v.pairs,
  };
}
export const stockReceiveIdentity = (line: StockReceiveLine) =>
  JSON.stringify([
    line.name,
    line.size,
    line.color,
    line.colorNumber || "",
    line.grade,
  ]);
export function validateStockReceiveLines(values: unknown): StockReceiveLine[] {
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > COMMERCIAL_IMPORT_LIMITS.rows
  )
    throw new Error("يجب مراجعة 1 إلى 500 صف؛ قسّم الملفات الأكبر صراحة");
  const lines = values.map(validateStockReceiveLine),
    seen = new Set<string>();
  for (const line of lines) {
    const key = stockReceiveIdentity(line);
    if (seen.has(key))
      throw new Error(
        "يوجد صنف مكرر؛ راجع الصفوف وادمج الكمية يدويًا إن كان ذلك مقصودًا",
      );
    seen.add(key);
  }
  return lines;
}
const aliases: Record<CommercialImportField, string[]> = {
  name: [
    "name",
    "product",
    "product name",
    "اسم المنتج",
    "المنتج",
    "الصنف",
    "اسم الصنف",
  ],
  size: ["size", "المقاس"],
  color: ["color", "colour", "اللون"],
  colorNumber: ["color number", "colornumber", "رقم اللون"],
  barcode: ["barcode", "الباركود", "باركود"],
  grade: ["grade", "النخب", "نخب"],
  pairs: ["pairs", "pair", "أزواج", "ازواج", "عدد الأزواج", "الكمية بالزوج"],
  dozens: ["dozens", "dozen", "درزن", "درازن", "الكمية بالدرزن"],
  quantity: ["quantity", "qty", "الكمية"],
  unit: ["unit", "الوحدة"],
};
export function suggestCommercialImportMapping(
  columns: string[],
): CommercialImportMapping {
  const result: CommercialImportMapping = {};
  for (const field of COMMERCIAL_IMPORT_FIELDS) {
    const found = columns.flatMap((label, i) =>
      aliases[field].includes(label.trim().toLowerCase()) ? [i] : [],
    );
    // Duplicate labels must be explicitly mapped, never silently selected.
    if (found.length === 1) result[field] = found[0];
  }
  return result;
}
export function validateCommercialImportMapping(
  mapping: CommercialImportMapping,
  columnCount: number,
): ImportIssue[] {
  const errors: ImportIssue[] = [];
  const used = new Set<number>();
  for (const [field, index] of Object.entries(mapping)) {
    if (
      !(COMMERCIAL_IMPORT_FIELDS as readonly string[]).includes(field) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= columnCount
    )
      errors.push({
        field,
        code: "mapping",
        message: "مطابقة العمود غير صالحة",
      });
    if (used.has(index))
      errors.push({
        field,
        code: "mapping",
        message: "لا يجوز استخدام العمود نفسه لأكثر من حقل",
      });
    used.add(index);
  }
  for (const field of ["name", "size", "color", "grade"] as const)
    if (mapping[field] === undefined)
      errors.push({
        field,
        code: "mapping_required",
        message: `حدد عمود ${field} صراحة`,
      });
  const explicit = mapping.pairs !== undefined || mapping.dozens !== undefined;
  if (
    !explicit &&
    (mapping.quantity === undefined || mapping.unit === undefined)
  )
    errors.push({
      field: "quantity",
      code: "unit_required",
      message: "حدد عمود أزواج أو درازن، أو كمية مع وحدة صريحة؛ لن نخمن الوحدة",
    });
  if (
    explicit &&
    (mapping.quantity !== undefined || mapping.unit !== undefined)
  )
    errors.push({
      field: "quantity",
      code: "quantity_ambiguous",
      message: "اختر أعمدة أزواج/درازن أو كمية/وحدة، وليس كليهما",
    });
  return errors;
}
export function reviewCommercialImportRows(
  rawRows: CommercialRawRow[],
  mapping: CommercialImportMapping,
  columnCount: number,
): { rows: CommercialReviewedRow[]; errors: ImportIssue[] } {
  const errors = validateCommercialImportMapping(mapping, columnCount);
  if (!rawRows.length || rawRows.length > COMMERCIAL_IMPORT_LIMITS.rows)
    errors.push({
      code: "row_limit",
      message: "الملف يحتاج 1 إلى 500 صف بيانات؛ قسّم الملف الأكبر صراحة",
    });
  const seen = new Map<string, number>();
  const rows = rawRows.map((raw) => {
    const rowErrors: ImportIssue[] = [];
    const get = (field: CommercialImportField) =>
      mapping[field] === undefined ? undefined : raw.cells[mapping[field]!];
    let line: StockReceiveLine | undefined;
    try {
      if (errors.length) throw new Error("أكمل مطابقة الأعمدة أولًا");
      let pairs: number;
      if (mapping.pairs !== undefined || mapping.dozens !== undefined) {
        pairs =
          (mapping.pairs !== undefined
            ? importQuantityToPairs(get("pairs"), "pairs")
            : 0) +
          (mapping.dozens !== undefined
            ? importQuantityToPairs(get("dozens"), "dozens")
            : 0);
      } else {
        const unit = text(get("unit"), "الوحدة").toLowerCase();
        const pairsUnits = ["pairs", "pair", "زوج", "أزواج", "ازواج"],
          dozenUnits = ["dozen", "dozens", "درزن", "درازن"];
        if (![...pairsUnits, ...dozenUnits].includes(unit))
          throw new Error("الوحدة غامضة؛ اختر زوج أو درزن صراحة");
        pairs = importQuantityToPairs(
          get("quantity"),
          pairsUnits.includes(unit) ? "pairs" : "dozens",
        );
      }
      line = validateStockReceiveLine({
        name: get("name"),
        size: get("size"),
        color: get("color"),
        colorNumber: get("colorNumber"),
        barcode: get("barcode"),
        grade: get("grade"),
        pairs,
      });
      const key = stockReceiveIdentity(line),
        previous = seen.get(key);
      if (previous !== undefined)
        throw new Error(
          `الصنف مكرر مع الصف ${previous}؛ راجع الكمية ولا تؤكد التكرار`,
        );
      seen.set(key, raw.rowNumber);
    } catch (error) {
      rowErrors.push({
        row: raw.rowNumber,
        code: "invalid_row",
        message: error instanceof Error ? error.message : "صف غير صالح",
      });
    }
    return {
      rowNumber: raw.rowNumber,
      ...(line ? { line } : {}),
      errors: rowErrors,
    };
  });
  return { rows, errors: [...errors, ...rows.flatMap((row) => row.errors)] };
}

/** Require an authoritative stock receipt, event, canonical barcode lines and matching snapshot before showing success. */
export function assertStockReceiveResponse(
  result: any,
  command: {
    key: string;
    data: { lines: StockReceiveLine[]; source?: CommercialImportSource };
  },
): void {
  const record = result?.record,
    snapshot = result?.snapshot;
  const bad = () => {
    throw new Error(
      "لم يكتمل تأكيد استلام المخزون؛ احتُفظ بالقيم ومفتاح المحاولة. لا تؤكد نجاحًا غير موثق.",
    );
  };
  if (
    !record?.id ||
    record.kind !== "stock_entry" ||
    record.status !== "received" ||
    !Number.isSafeInteger(record.version) ||
    record.version < 1 ||
    typeof result.idempotent !== "boolean" ||
    !Number.isSafeInteger(snapshot?.revision) ||
    !Array.isArray(snapshot?.records) ||
    !Array.isArray(snapshot?.events) ||
    !Array.isArray(snapshot?.movements) ||
    !snapshot.records.some(
      (r: any) =>
        r.id === record.id &&
        r.kind === "stock_entry" &&
        r.version === record.version &&
        JSON.stringify(r.data?.lines) === JSON.stringify(record.data?.lines),
    )
  )
    bad();
  const saved = record.data?.lines;
  if (
    !Array.isArray(saved) ||
    saved.length !== command.data.lines.length ||
    !record.data?.signature
  )
    bad();
  for (let i = 0; i < command.data.lines.length; i++) {
    const expected = command.data.lines[i],
      actual = saved[i];
    if (
      !actual ||
      stockReceiveIdentity(actual) !== stockReceiveIdentity(expected) ||
      actual.pairs !== expected.pairs ||
      typeof actual.barcode !== "string" ||
      !actual.barcode
    )
      bad();
    const movements = snapshot.movements.filter(
      (m: any) =>
        m.recordId === record.id &&
        m.type === "in" &&
        m.barcode === actual.barcode &&
        m.grade === actual.grade,
    );
    if (
      movements.some(
        (m: any) => !Number.isSafeInteger(m.pairs) || m.pairs <= 0,
      ) ||
      movements.reduce((sum: number, m: any) => sum + m.pairs, 0) !==
        actual.pairs ||
      (actual.pairs === 0 && movements.length)
    )
      bad();
  }
  if (
    !snapshot.events.some(
      (e: any) =>
        e.recordId === record.id &&
        e.action === "stock.receive" &&
        (result.idempotent || e.key === command.key),
    )
  )
    bad();
  if (
    command.data.source &&
    record.data?.sourceKey !== command.data.source.sourceKey
  )
    bad();
}

const customerAliases: Record<CustomerImportField, string[]> = {
  name: [
    "name",
    "customer",
    "customer name",
    "اسم العميل",
    "العميل",
    "اسم المنشأة",
  ],
  responsible: [
    "responsible",
    "contact",
    "contact person",
    "المسؤول",
    "الشخص المسؤول",
  ],
  phone: ["phone", "mobile", "الهاتف", "رقم التواصل", "الجوال"],
  commercialRegistration: [
    "commercialregistration",
    "commercial registration",
    "cr",
    "السجل التجاري",
    "رقم السجل التجاري",
  ],
  taxNumber: ["taxnumber", "tax number", "vat", "الرقم الضريبي"],
  nationalAddress: ["nationaladdress", "national address", "العنوان الوطني"],
  shopLicense: ["shoplicense", "shop license", "رخصة المحل", "رقم رخصة المحل"],
  email: ["email", "البريد", "البريد الإلكتروني"],
  accountCode: [
    "accountcode",
    "account code",
    "customer code",
    "كود الحساب",
    "رقم الحساب",
    "كود العميل",
  ],
};
export function suggestCustomerImportMapping(
  columns: string[],
): CommercialImportMapping {
  const mapping: CommercialImportMapping = {};
  for (const field of CUSTOMER_IMPORT_FIELDS) {
    const matches = columns.flatMap((c, i) =>
      customerAliases[field].includes(c.trim().toLowerCase()) ? [i] : [],
    );
    if (matches.length === 1) mapping[field] = matches[0];
  }
  return mapping;
}
export function reviewCustomerImportRows(
  rawRows: CommercialRawRow[],
  mapping: CommercialImportMapping,
  columnCount: number,
): { customerRows: CustomerReviewedRow[]; errors: ImportIssue[] } {
  const errors: ImportIssue[] = [],
    used = new Set<number>(),
    seen = new Set<string>();
  if (mapping.name === undefined)
    errors.push({
      field: "name",
      code: "mapping_required",
      message: "حدد عمود اسم العميل",
    });
  if (!rawRows.length || rawRows.length > COMMERCIAL_IMPORT_LIMITS.rows)
    errors.push({ code: "row_limit", message: "الملف يحتاج 1 إلى 500 عميل" });
  for (const [field, index] of Object.entries(mapping)) {
    if (
      !(CUSTOMER_IMPORT_FIELDS as readonly string[]).includes(field) ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= columnCount ||
      used.has(index)
    )
      errors.push({
        field,
        code: "mapping",
        message: "مطابقة أعمدة العميل غير صالحة أو مكررة",
      });
    used.add(index);
  }
  const customerRows = rawRows.map((raw) => {
    const rowErrors: ImportIssue[] = [],
      customer: Record<string, string> = {};
    for (const field of CUSTOMER_IMPORT_FIELDS)
      if (mapping[field] !== undefined) {
        try {
          const original = raw.cells[mapping[field]!];
          if (
            [
              "phone",
              "commercialRegistration",
              "taxNumber",
              "shopLicense",
              "accountCode",
            ].includes(field) &&
            typeof original === "number"
          )
            throw new Error(
              "معرّف محفوظ كرقم؛ راجع وأدخل نصه الأصلي صراحةً حتى لا تضيع الأصفار البادئة أو الدقة",
            );
          const v = text(original, field, field !== "name");
          if (v) customer[field] = v;
        } catch (e) {
          rowErrors.push({
            row: raw.rowNumber,
            field,
            code: "invalid_customer",
            message: e instanceof Error ? e.message : "بيانات غير صالحة",
          });
        }
      }
    if (!customer.name)
      rowErrors.push({
        row: raw.rowNumber,
        field: "name",
        code: "name_required",
        message: "اسم العميل مطلوب لحفظ مسودة المراجعة",
      });
    if (customer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email))
      rowErrors.push({
        row: raw.rowNumber,
        field: "email",
        code: "email",
        message: "البريد الإلكتروني غير صالح",
      });
    const key = customer.commercialRegistration
      ? `cr:${customer.commercialRegistration}`
      : JSON.stringify([
          customer.name,
          customer.phone || "",
          customer.accountCode || "",
        ]);
    if (seen.has(key))
      rowErrors.push({
        row: raw.rowNumber,
        code: "duplicate_customer",
        message: "عميل مكرر في الملف؛ راجع الصفوف",
      });
    seen.add(key);
    const missingFields = [
      "responsible",
      "phone",
      "commercialRegistration",
      "taxNumber",
      "nationalAddress",
      "shopLicense",
    ].filter((field) => !customer[field]);
    missingFields.push(
      "مستند السجل التجاري",
      "مستند الرقم الضريبي",
      "مستند العنوان الوطني",
      "مستند رخصة المحل",
    );
    return {
      rowNumber: raw.rowNumber,
      ...(customer.name ? { customer: customer as CustomerImportLine } : {}),
      missingFields,
      errors: rowErrors,
    };
  });
  return {
    customerRows,
    errors: [...errors, ...customerRows.flatMap((row) => row.errors)],
  };
}
