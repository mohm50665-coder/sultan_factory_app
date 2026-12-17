export const ORDER_YARN_TYPES = [
  "قطن ممشط",
  "بامبو",
  "نايلون",
  "اسبان",
  "اسباندكس 70/40",
  "اسباندكس 70/20",
  "مطاط 110",
] as const;

export type OrderYarnComponent = { name: string; percentage: number | string };
export type OrderYarnComposition = { name: string; percentage: number }[];

function percentageUnits(value: unknown): number {
  if (typeof value !== "number" && typeof value !== "string")
    throw new Error("أدخل نسبة مئوية صحيحة لكل نوع خيط");
  const text = String(value)
    .trim()
    .replace(/[٠-٩]/g, (char) => String(char.charCodeAt(0) - "٠".charCodeAt(0)))
    .replace(/[۰-۹]/g, (char) => String(char.charCodeAt(0) - "۰".charCodeAt(0)))
    .replace(/٫/g, ".");
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(text);
  if (!match)
    throw new Error(
      "النسبة يجب أن تكون رقمًا موجبًا وبحد أقصى منزلتين عشريتين",
    );
  const units =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(units) || units > 10000)
    throw new Error("نسبة كل خيط يجب ألا تتجاوز 100%");
  return units;
}

function compositionRows(value: unknown): OrderYarnComposition {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > ORDER_YARN_TYPES.length
  )
    throw new Error("اختر تركيب الخيوط ونسبها؛ يجب أن يكون المجموع 100%");
  const names = new Set<string>();
  return value.map((row) => {
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      typeof row.name !== "string" ||
      !ORDER_YARN_TYPES.includes(row.name as (typeof ORDER_YARN_TYPES)[number])
    )
      throw new Error("اختر نوع الخيط من القائمة");
    if (names.has(row.name))
      throw new Error("نوع الخيط مكرر؛ اجمع نسبته في سطر واحد");
    names.add(row.name);
    const units = percentageUnits(row.percentage);
    if (units <= 0)
      throw new Error("نسبة الخيط المختار يجب أن تكون أكبر من صفر");
    return { name: row.name, percentage: units / 100 };
  });
}

/** Integer hundredths avoid rounding a 99.99% or 100.01% composition to 100%. */
export function validateOrderComposition(value: unknown): OrderYarnComposition {
  const rows = compositionRows(value);
  const total = rows.reduce(
    (sum, row) => sum + percentageUnits(row.percentage),
    0,
  );
  if (total !== 10000)
    throw new Error("مجموع نسب الخيوط يجب أن يساوي 100% بالضبط");
  return rows;
}

/** Draft sum only; invalid numeric input is never coerced to a valid percentage. */
export function orderCompositionTotal(value: unknown): number | null {
  if (!Array.isArray(value)) return null;
  try {
    return (
      value.reduce(
        (sum, row) =>
          sum + (row?.percentage === "" ? 0 : percentageUnits(row?.percentage)),
        0,
      ) / 100
    );
  } catch {
    return null;
  }
}

/** Derived text is never trusted from a submitted client-provided description. */
export function orderTechnicalSpecifications(value: unknown): string {
  try {
    return compositionRows(value)
      .map((row) => `${row.name} ${row.percentage}%`)
      .join(" + ");
  } catch {
    return "";
  }
}
