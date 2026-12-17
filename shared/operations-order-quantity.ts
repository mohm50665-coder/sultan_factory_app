function digits(value: string): string {
  return value
    .trim()
    .replace(/[٠-٩]/g, (char) => String(char.charCodeAt(0) - "٠".charCodeAt(0)))
    .replace(/[۰-۹]/g, (char) => String(char.charCodeAt(0) - "۰".charCodeAt(0)))
    .replace(/٫/g, ".");
}

/** Order-only notation: D.R means D dozens and R remaining pairs, never a decimal fraction. */
export function parseOrderDozens(value: string): number {
  const normalized = digits(value);
  if (!normalized) return 0;
  const match = /^(\d+)(?:\.(\d{0,2}))?$/.exec(normalized);
  if (!match)
    throw new Error("أدخل الدرزن بصيغة درزن.أزواج؛ مثال 1.1 = 13 زوجًا");
  const dozens = Number(match[1]);
  const remainder = Number(match[2] || 0);
  const total = dozens * 12 + remainder;
  if (remainder > 11 || !Number.isSafeInteger(total))
    throw new Error("الأزواج بعد النقطة من 0 إلى 11؛ كل 12 زوجًا تساوي درزنًا");
  return total;
}

export function parseOrderPairs(value: string): number {
  const normalized = digits(value);
  if (!normalized) return 0;
  if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(Number(normalized)))
    throw new Error("إجمالي الأزواج يجب أن يكون عددًا صحيحًا غير سالب");
  return Number(normalized);
}

export function orderDozensText(pairs: number): string {
  if (!Number.isSafeInteger(pairs) || pairs < 0) return "";
  const dozens = Math.floor(pairs / 12);
  const remainder = pairs % 12;
  return remainder ? `${dozens}.${remainder}` : String(dozens);
}
