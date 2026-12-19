/** Shared request contract. Raw-material quantities are never added to yarn grams. */
export const MAX_MATERIAL_REQUEST_LINES = 15;
export const MATERIAL_UNITS = ["حبة", "كرتون", "جالون", "أخرى"] as const;
export const MATERIALS_REQUEST_TERMS = [
  "1- توفير الكمية خلال مدة أقصاها 8 ساعات عمل.",
  "2- في حال عدم توفر الكمية يتم تأمينها بواسطة نموذج أمر الشراء المعتمد.",
] as const;

/** Eight working hours: Asia/Riyadh, Sunday–Thursday 10:00–19:00, no assumed break.
 * UTC+03 is fixed in Riyadh; integer milliseconds preserve subsecond boundaries and
 * make this independent of the process/device time zone.
 */
export function materialsDeadline(sentAt: string | Date): string {
  let time = new Date(sentAt).getTime();
  if (!Number.isFinite(time)) throw new Error("وقت إرسال طلب المواد غير صالح");
  const hour = 3_600_000,
    offset = 3 * hour;
  let remaining = 8 * hour;
  while (remaining > 0) {
    const local = new Date(time + offset);
    const day =
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate(),
      ) - offset;
    const start = day + 10 * hour,
      end = day + 19 * hour;
    if ([5, 6].includes(local.getUTCDay()) || time >= end) {
      time = day + 24 * hour + 10 * hour;
      continue;
    }
    if (time < start) time = start;
    const used = Math.min(remaining, end - time);
    time += used;
    remaining -= used;
  }
  return new Date(time).toISOString();
}
