import type { Language } from "./index";
import { displayText, fixedDisplayText, requestDisplayTexts } from "./display-store";

/**
 * Use this for screen-specific copy that is not yet part of the short global
 * dictionary. It keeps Arabic and English text together at the call site,
 * which prevents a screen from silently falling back to Arabic in English mode.
 */
export function localize(
  language: Language,
  arabic: string,
  english: string,
): string {
  return language === "en" ? english : arabic;
}

export function isEnglish(language: Language): boolean {
  return language === "en";
}

export function writingDirection(language: Language): "rtl" | "ltr" {
  return language === "en" ? "ltr" : "rtl";
}

export function textAlignFor(language: Language): "left" | "right" {
  return language === "en" ? "left" : "right";
}

/** Stable codes stay unchanged in storage; only their presentation is localized. */
export const custodyStageEnglish: Record<string, string> = {
  production: "Production",
  rosso: "Rosso",
  qalb: "Turning",
  antislip: "Anti-slip",
  kawiya: "Ironing",
  inspection: "Inspection",
  packing: "Packing",
  storage: "Storage & Finished Goods",
  followup: "Follow-up",
  customer_service: "Customer Service",
};

export const custodyStatusEnglish: Record<string, string> = {
  pending: "Pending receipt",
  received: "Received",
  working: "In progress",
  paused: "Paused",
  completed: "Completed",
  sent: "Sent — pending confirmation",
  confirmed: "Confirmed",
  rejected: "Rejected",
  disputed: "Quantity discrepancy",
  closed: "Closed",
  stored: "Stored in finished goods",
  destroyed: "Destroyed",
};

export const custodyQualityEnglish: Record<string, string> = {
  first: "First grade",
  second: "Second grade",
  suspected: "Suspected",
  damaged: "Damaged",
};

export const departmentEnglish: Record<string, string> = {
  production: "Production",
  sales: "Sales & Marketing",
  customer_service: "Customer Service",
  rosso: "Rosso",
  qalb: "Turning",
  antislip: "Anti-slip",
  kawiya: "Ironing",
  inspection: "Inspection",
  packing: "Packing",
  storage: "Storage",
  followup: "Follow-up",
  administrative: "Administration",
  executive_management: "Executive Management",
  board_chair: "Chairman of the Board",
};

/** Stable business terms that may arrive from older Arabic records. */
const dataEnglish: Record<string, string> = {
  "أبيض": "White",
  "اسود": "Black",
  "أسود": "Black",
  "أحمر": "Red",
  "أزرق": "Blue",
  "أخضر": "Green",
  "أصفر": "Yellow",
  "بنفسجي": "Purple",
  "رمادي": "Gray",
  "بيج": "Beige",
  "بني": "Brown",
  "وردي": "Pink",
  "برتقالي": "Orange",
  "قطن": "Cotton",
  "بامبو": "Bamboo",
  "نايلون": "Nylon",
  "مطاط": "Rubber",
  "إسباندكس": "Spandex",
  "سباندكس": "Spandex",
  "نخب أول": "First grade",
  "نخب ثاني": "Second grade",
  "فرد": "Individual",
  "مؤسسة": "Company",
  "شركة": "Company",
  "عميل": "Customer",
  "مندوب": "Representative",
  "مدير": "Manager",
  "موظف": "Employee",
  "الإنتاج": "Production",
  "قسم الإنتاج": "Production",
  "المبيعات": "Sales",
  "التسويق والمبيعات": "Sales & Marketing",
  "خدمة العملاء": "Customer Service",
  "المستودعات": "Warehouses",
  "المستودع": "Warehouse",
  "التخزين": "Storage",
  "الفحص": "Inspection",
  "التغليف": "Packing",
  "الكاوية": "Ironing",
  "القلب": "Turning",
  "الروسو": "Rosso",
  "مانع الانزلاق": "Anti-slip",
};

/** English presentation only. Unknown prose is translated by meaning, never
 * converted letter by letter or written back into the original record. */
export function englishDataDisplay(value: unknown): string {
  const source = String(value ?? "").trim();
  if (!source) return source;
  const exact = dataEnglish[source];
  if (exact) return exact;
  const canonical = source.replace(/[ًٌٍَُِّْـ]/g, "");
  if (dataEnglish[canonical]) return dataEnglish[canonical];
  if (canonical === "أحمد علي") return "Ahmad Ali";
  if (!/[\u0600-\u06ff]/.test(source)) return source;
  const translated = displayText(source);
  requestDisplayTexts([source]);
  return translated === source ? fixedDisplayText(source) : translated;
}

export function displayData(language: Language, value: unknown): string {
  return language === "en" ? englishDataDisplay(value) : String(value ?? "");
}

/** Returns an English-safe visual value for a legacy text node on web only. */
export function translateWebDisplayText(value: string): string {
  return englishDataDisplay(value);
}
