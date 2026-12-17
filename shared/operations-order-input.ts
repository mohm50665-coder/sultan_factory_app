export const ORDER_SIZE_OPTIONS = [
  "FREE SIZE",
  "M",
  "S",
  "FLAT",
  "XXS",
  "XS",
  "L",
  "XL",
  "طويل فوق الركبة",
  "طويل تحت الركبة",
  "طويل فوق الركبة مقصوص",
  "طويل تحت الركبة مقصوص",
  "رياضي تمارين (FREE SIZE)",
] as const;

/** Old saved sizes stay editable without rewriting their historical identity. */
export function orderSizeOptions(
  current?: unknown,
): { label: string; value: string }[] {
  const options = ORDER_SIZE_OPTIONS.map((value) => ({
    label: String(value),
    value: String(value),
  }));
  if (
    typeof current === "string" &&
    current &&
    !options.some((option) => option.value === current)
  )
    options.push({ label: `${current} (مقاس محفوظ سابقًا)`, value: current });
  return options;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
function validDay(value: string): boolean {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/** User selection is Riyadh civil time, never the browser/device timezone. */
export function orderReceiptAt(date: string, time: string): string {
  if (!validDay(date))
    throw new Error("اختر تاريخًا صالحًا لموعد الاستلام المطلوب");
  if (!CLOCK.test(time))
    throw new Error("اختر وقتًا صالحًا لموعد الاستلام المطلوب");
  return new Date(`${date}T${time}:00+03:00`).toISOString();
}

/** Validate external callers as well as the form; a date alone cannot provide a receipt time. */
export function validateOrderReceiptAt(value: unknown): string {
  if (typeof value !== "string")
    throw new Error("تاريخ ووقت الاستلام المطلوب إلزاميان");
  const parts =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::([0-5]\d)(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  if (
    !parts ||
    !validDay(parts[1]) ||
    !CLOCK.test(parts[2]) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new Error("اختر تاريخًا ووقتًا صالحين لموعد الاستلام المطلوب");
  return new Date(value).toISOString();
}

/** Legacy date-only orders retain their date but require explicit selection of the missing time. */
export function orderReceiptParts(value: unknown): {
  date: string;
  time: string;
} {
  if (typeof value !== "string" || !value) return { date: "", time: "" };
  if (validDay(value)) return { date: value, time: "" };
  try {
    const iso = validateOrderReceiptAt(value);
    const local = new Date(Date.parse(iso) + 3 * 60 * 60 * 1000).toISOString();
    return { date: local.slice(0, 10), time: local.slice(11, 16) };
  } catch {
    return { date: "", time: "" };
  }
}
