import type { Language } from "./index";
import { ar } from "./ar";
import { en } from "./en";
import catalog from "./display-catalog.json";
import { displayOverrides } from "./display-overrides";

export type TranslationReply = {
  translations: { source: string; text: string }[];
  unavailable?: boolean;
  message?: string;
};
export type DisplayTransport = (texts: string[]) => Promise<TranslationReply>;
export type DisplayTranslationState = "ready" | "pending" | "unavailable";
const ARABIC = /[\u0621-\u064a\u066e-\u06d3]/;
const MAX_CACHE = 2500;
const MAX_BATCH_CHARS = 11000;
const MAX_BATCH_TEXTS = 35;
const MAX_TEXT = 2500;
const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
const fixed = new Map<string, string>();
for (const [source, translated] of Object.entries(catalog)) {
  if (typeof translated === "string" && translated.trim()) fixed.set(normalize(source), translated);
}
for (const key of Object.keys(ar) as (keyof typeof ar)[]) {
  if (en[key] && en[key] !== ar[key]) fixed.set(normalize(ar[key]), en[key]);
}
for (const [source, translated] of Object.entries(displayOverrides)) fixed.set(normalize(source), translated);
// Reviewed vocabulary takes precedence over automatically translated source copy.
for (const [source, translated] of Object.entries({
  "الأهداف الشهرية": "Monthly goals", "أمر إنتاج": "Production order",
  "الإنتاج": "Production", "مراحل التصنيع": "Manufacturing stages",
  "المبيعات والتحصيل": "Sales & collections", "المستودعات": "Warehouses",
  "المرتجعات": "Returns", "التقارير": "Reports", "مؤشرات الأداء": "Performance indicators",
  "نخب أول": "First grade", "نخب ثاني": "Second grade", "النخب الأول": "First grade",
  "النخب الثاني": "Second grade", "الروسو": "Rosso linking", "روسو": "Rosso linking",
  "القلب": "Turning", "قلب": "Turning", "الكاوية": "Ironing", "كاوية": "Ironing",
  "زوج": "pair", "زوجًا": "pairs", "أزواج": "pairs", "درزن": "dozen",
  "جرام": "g", "جم": "g", "ريال": "SAR", "غير محسوب": "Not calculated",
  "غير محسوبة": "Not calculated", "غير مسجل": "Not recorded", "اسم المستخدم": "Username",
  "كلمة المرور": "Password", "English": "English", "العربية": "العربية",
  "مصنع السلطان للجوارب": "Sultan Socks Factory",
  "الأهداف وإجراءات التنفيذ والمراقبة": "Goals, execution & monitoring",
  "تم الحفظ": "Saved successfully", "تم الإرسال": "Sent successfully",
})) fixed.set(normalize(source), translated);

interface Trie { value?: string; next: Map<string, Trie> }
const trie: Trie = { next: new Map() };
for (const [source, value] of fixed) {
  if (!ARABIC.test(source)) continue;
  let node = trie;
  for (const char of source) {
    let child = node.next.get(char);
    if (!child) { child = { next: new Map() }; node.next.set(char, child); }
    node = child;
  }
  node.value = value;
}
const isLetter = (char: string | undefined) => !!char && /[\p{L}\p{M}]/u.test(char);
/** No phonetic fallback for prose: unknown notes remain original until translated. */
export function fixedDisplayText(source: string): string {
  const key = source.trim();
  const exact = fixed.get(normalize(source));
  const leading = source.match(/^\s*/)?.[0] || "";
  const trailing = source.match(/\s*$/)?.[0] || "";
  if (exact !== undefined) return leading + exact + trailing;
  if (!ARABIC.test(key)) return source;
  let output = "";
  for (let i = 0; i < key.length;) {
    let node = trie;
    let replacement: { value: string; end: number } | undefined;
    if (!isLetter(key[i - 1])) {
      for (let j = i; j < key.length; j++) {
        const child = node.next.get(key[j]);
        if (!child) break;
        node = child;
        if (node.value && !isLetter(key[j + 1])) replacement = { value: node.value, end: j + 1 };
      }
    }
    if (replacement) { output += replacement.value; i = replacement.end; }
    else { output += key[i]; i++; }
  }
  return leading + output + trailing;
}

let language: Language = "ar";
let scope = "";
let generation = 0;
let version = 0;
let transport: DisplayTransport | undefined;
let unavailable = false;
let processing = false;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const cache = new Map<string, string>();
const queued = new Set<string>();
const pending = new Set<string>();
const failed = new Set<string>();
const emit = () => { version++; listeners.forEach(listener => listener()); };
export function subscribeDisplay(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export const getDisplayVersion = () => version;
export const getDisplayLanguage = () => language;
export function setDisplayLanguage(next: Language) {
  if (next === language) return;
  language = next;
  emit();
}
/** Login/logout/account changes discard private translations and stale responses. */
export function setDisplayScope(next: string) {
  if (next === scope) return;
  scope = next;
  generation++;
  cache.clear(); queued.clear(); pending.clear(); failed.clear();
  unavailable = false;
  if (timer) clearTimeout(timer);
  timer = undefined;
  emit();
}
export function setDisplayTransport(next: DisplayTransport | undefined) { transport = next; }
export function canTranslateDisplayText(source: string) {
  return !!scope && source.length <= MAX_TEXT && ARABIC.test(source) &&
    !/data:|https?:\/\/|Bearer\s|\beyJ[A-Za-z0-9_-]+|\b(?:sk-|token[=:]|password[=:])|كلمة\s*(?:المرور|السر)\s*[:=]\s*\S+/i.test(source);
}
export function displayTextParts(source: string): string[] {
  if (source.length <= MAX_TEXT) return [source];
  const parts: string[] = [];
  let remaining = source;
  while (remaining.length > MAX_TEXT) {
    let end = remaining.lastIndexOf("\n", 2000);
    if (end < 1000) end = remaining.lastIndexOf(" ", 2000);
    if (end < 1) end = 2000;
    else end++;
    parts.push(remaining.slice(0, end));
    remaining = remaining.slice(end);
  }
  if (remaining) parts.push(remaining);
  return parts;
}
export function displayText(source: string): string {
  if (language !== "en") return source;
  const cached = cache.get(source);
  if (cached !== undefined) return cached;
  if (source.length > MAX_TEXT) return displayTextParts(source).map(part => cache.get(part) ?? fixedDisplayText(part)).join("");
  return fixedDisplayText(source);
}
export function displayTranslationState(source: string): DisplayTranslationState {
  if (language !== "en" || !ARABIC.test(displayText(source))) return "ready";
  return unavailable || displayTextParts(source).some(part => failed.has(part)) || !scope ? "unavailable" : "pending";
}
export function requestDisplayTexts(texts: readonly string[]) {
  if (language !== "en" || !transport || unavailable) return;
  const previousSize = queued.size;
  for (const text of texts.flatMap(displayTextParts)) {
    if (queued.size >= MAX_CACHE) break;
    if (canTranslateDisplayText(text) && ARABIC.test(displayText(text)) && !pending.has(text) && !failed.has(text)) queued.add(text);
  }
  if (queued.size && !timer && !processing) timer = setTimeout(() => { timer = undefined; void flushDisplayQueue(); }, 80);
  if (queued.size !== previousSize) queueMicrotask(emit);
}
async function flushDisplayQueue() {
  if (processing || !transport || !scope || language !== "en" || unavailable || !queued.size) return;
  processing = true;
  const currentGeneration = generation;
  const currentTransport = transport;
  try {
    while (queued.size && generation === currentGeneration && language === "en" && !unavailable) {
      const texts: string[] = [];
      let chars = 0;
      for (const source of queued) {
        if (texts.length >= MAX_BATCH_TEXTS || chars + source.length > MAX_BATCH_CHARS) break;
        queued.delete(source); pending.add(source); texts.push(source); chars += source.length;
      }
      if (!texts.length) break;
      try {
        const reply = await currentTransport(texts);
        if (generation !== currentGeneration) break;
        const expected = new Set(texts);
        if (!reply || !Array.isArray(reply.translations)) throw new Error("Invalid translation reply");
        for (const item of reply.translations) {
          if (!expected.has(item.source) || typeof item.text !== "string" || !item.text.trim() || ARABIC.test(item.text)) continue;
          const leading = item.source.match(/^\s*/)?.[0] || "";
          const trailing = item.source.match(/\s*$/)?.[0] || "";
          cache.set(item.source, leading + item.text.trim() + trailing);
          if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
          expected.delete(item.source);
        }
        expected.forEach(source => failed.add(source));
        if (reply.unavailable) { unavailable = true; queued.clear(); }
      } catch {
        if (generation === currentGeneration) { unavailable = true; queued.clear(); texts.forEach(source => failed.add(source)); }
      } finally {
        if (generation === currentGeneration) { texts.forEach(source => pending.delete(source)); emit(); }
      }
    }
  } finally {
    processing = false;
    if (queued.size && generation !== currentGeneration) requestDisplayTexts([]);
  }
}
/** Explicit user retry only; a failed provider is never automatically retried. */
export function retryDisplayTranslation() {
  const sources = [...failed];
  unavailable = false; failed.clear(); requestDisplayTexts(sources); emit();
}
export async function ensureDisplayTexts(texts: readonly string[], timeoutMs = 20000) {
  requestDisplayTexts(texts);
  if (timer) { clearTimeout(timer); timer = undefined; }
  void flushDisplayQueue();
  const unresolved = () => texts.flatMap(displayTextParts).some(source => canTranslateDisplayText(source) && ARABIC.test(displayText(source)) && !failed.has(source) && !unavailable);
  if (!unresolved()) return;
  await new Promise<void>(resolve => {
    const timeout = setTimeout(done, timeoutMs);
    const unsubscribe = subscribeDisplay(() => { if (!unresolved()) done(); });
    function done() { clearTimeout(timeout); unsubscribe(); resolve(); }
  });
}
export function displayQueueSummary() {
  return { language, pending: queued.size + pending.size, unavailable, failed: failed.size };
}
const DISPLAY_KEYS = /^(?:name|label|title|description|reason|notes?|remarks?|instructions|size|color|position|department|message|actionLabel|resolution|opinion|comment|treatment|procedures|unit)$/i;
const PRIVATE_KEYS = /password|secret|token|signature|attachment|file|url|key|email|username|phone|barcode/i;
/** Input must already be the caller-authorized snapshot; never fetch additional records. */
export function collectDisplayTexts(value: unknown): string[] {
  const texts = new Set<string>();
  const walk = (item: unknown, key = "", depth = 0) => {
    if (depth > 10 || texts.size >= MAX_CACHE || PRIVATE_KEYS.test(key)) return;
    if (typeof item === "string") { if (DISPLAY_KEYS.test(key) && ARABIC.test(item)) texts.add(item); return; }
    if (Array.isArray(item)) { item.forEach(child => walk(child, key, depth + 1)); return; }
    if (item && typeof item === "object") Object.entries(item).forEach(([childKey, child]) => walk(child, childKey, depth + 1));
  };
  walk(value);
  return [...texts];
}
