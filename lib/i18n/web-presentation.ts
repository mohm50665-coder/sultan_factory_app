import type { Language } from "./index";
import { displayText, displayTranslationState, requestDisplayTexts, subscribeDisplay } from "./display-store";

const ARABIC = /[\u0621-\u064a\u066e-\u06d3]/;
const SKIP = "script,style,svg,canvas,code,pre,[data-no-translate],[translate='no'],[contenteditable]";
const ATTRS = ["placeholder", "aria-label", "title", "alt"] as const;
interface Original { source: string; shown: string }
/** Presentation only: never modifies input.value, submitted payloads or signed source. */
export function applyWebLanguagePresentation(language: Language, doc: Document = document) {
  const root = doc.documentElement;
  root.lang = language;
  root.dir = language === "en" ? "ltr" : "rtl";
  root.dataset.language = language;
  if (language !== "en") return () => {};
  const originals = new Map<Text, Original>();
  const attributes = new Map<Element, Map<string, Original>>();
  const previews = new Map<HTMLInputElement | HTMLTextAreaElement, HTMLDivElement>();
  const previewRequests = new Map<HTMLInputElement | HTMLTextAreaElement, { value: string; timer?: ReturnType<typeof setTimeout> }>();
  let stopped = false;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  const style = doc.createElement("style");
  style.dataset.translationStyle = "en";
  style.textContent = `html[data-language="en"] body{direction:ltr}html[data-language="en"] [style*="text-align: right"]:not([data-no-translate]){text-align:left!important}html[data-language="en"] [style*="direction: rtl"]:not([data-no-translate]){direction:ltr!important}.display-translation-preview{font-size:12px;line-height:1.5;color:#466255;background:#f2f7f4;border-inline-start:2px solid #b8944d;padding:5px 8px;margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere;direction:ltr;text-align:left}`;
  doc.head.appendChild(style);
  const blocked = (element: Element | null) => !element || !!element.closest(SKIP);
  const translateNode = (node: Text) => {
    if (blocked(node.parentElement) || node.parentElement?.closest("input,textarea")) return;
    const current = node.textContent || "";
    const previous = originals.get(node);
    const source = previous && current === previous.shown ? previous.source : current;
    if (!ARABIC.test(source) || source.trim() === "العربية") return;
    const translated = displayText(source);
    originals.set(node, { source, shown: translated });
    if (current !== translated) node.textContent = translated;
    if (ARABIC.test(translated)) requestDisplayTexts([source]);
  };
  const translateAttributes = (element: Element) => {
    if (blocked(element)) return;
    let tracked = attributes.get(element);
    for (const attr of ATTRS) {
      const current = element.getAttribute(attr);
      if (!current) continue;
      const previous = tracked?.get(attr);
      const source = previous && current === previous.shown ? previous.source : current;
      if (!ARABIC.test(source) || source === "العربية") continue;
      const translated = displayText(source);
      if (!tracked) { tracked = new Map(); attributes.set(element, tracked); }
      tracked.set(attr, { source, shown: translated });
      if (current !== translated) element.setAttribute(attr, translated);
      if (ARABIC.test(translated)) requestDisplayTexts([source]);
    }
  };
  const previewInput = (input: HTMLInputElement | HTMLTextAreaElement) => {
    const originalLabel = attributes.get(input)?.get("aria-label")?.source || input.getAttribute("aria-label") || "";
    const originalPlaceholder = attributes.get(input)?.get("placeholder")?.source || input.getAttribute("placeholder") || "";
    const sensitive = /password|username|search|email|phone|barcode|بحث|كلمة المرور|اسم المستخدم|جوال|هاتف|باركود/i.test(originalLabel + " " + originalPlaceholder);
    const invalidType = input instanceof HTMLInputElement && !["text", ""].includes(input.type);
    const value = input.value;
    const eligible = !blocked(input) && !sensitive && !invalidType && ARABIC.test(value) && input.dataset.skipTranslationPreview !== "true";
    if (!eligible) {
      const request = previewRequests.get(input); if (request?.timer) clearTimeout(request.timer);
      previewRequests.delete(input); previews.get(input)?.remove(); previews.delete(input); return;
    }
    let preview = previews.get(input);
    if (!preview || !preview.isConnected) {
      preview = doc.createElement("div");
      preview.className = "display-translation-preview";
      preview.dataset.noTranslate = "true";
      preview.setAttribute("role", "note");
      input.insertAdjacentElement("afterend", preview);
      previews.set(input, preview);
    }
    const translated = displayText(value);
    const text = ARABIC.test(translated)
      ? displayTranslationState(value) === "unavailable"
        ? "English translation is unavailable. The original entry is unchanged."
        : "English translation is being prepared; the original entry is unchanged."
      : translated;
    if (preview.textContent !== text) preview.textContent = text;
    if (previewRequests.get(input)?.value !== value) {
      const previous = previewRequests.get(input); if (previous?.timer) clearTimeout(previous.timer);
      const request: { value: string; timer?: ReturnType<typeof setTimeout> } = { value };
      request.timer = setTimeout(() => {
        request.timer = undefined;
        if (!stopped && input.isConnected && input.value === value) requestDisplayTexts([value]);
      }, 450);
      previewRequests.set(input, request);
    }
  };
  const walk = (node: Node) => {
    if (node.nodeType === 3) { translateNode(node as Text); return; }
    if (node.nodeType === 1) {
      const element = node as Element;
      if (blocked(element)) return;
      translateAttributes(element);
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) previewInput(element);
    }
    Array.from(node.childNodes).forEach(walk);
  };
  const refresh = () => { if (!stopped) walk(doc.body); };
  const schedule = () => {
    if (!scheduled && !stopped) scheduled = setTimeout(() => { scheduled = undefined; refresh(); }, 20);
  };
  refresh();
  const observer = new MutationObserver(records => {
    if (records.some(record => {
      if (record.type === "characterData") {
        const previous = originals.get(record.target as Text);
        return !previous || record.target.textContent !== previous.shown;
      }
      if (record.type === "attributes") {
        const previous = attributes.get(record.target as Element)?.get(record.attributeName || "");
        return !previous || (record.target as Element).getAttribute(record.attributeName || "") !== previous.shown;
      }
      return Array.from(record.addedNodes).some(node => !(node.nodeType === 1 && (node as Element).hasAttribute("data-no-translate")));
    })) schedule();
  });
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
  const unsubscribe = subscribeDisplay(schedule);
  doc.body.addEventListener("input", schedule, true);
  return () => {
    stopped = true;
    observer.disconnect(); unsubscribe();
    doc.body.removeEventListener("input", schedule, true);
    if (scheduled) clearTimeout(scheduled);
    originals.forEach((original, node) => {
      if (node.isConnected && node.textContent === original.shown) node.textContent = original.source;
    });
    attributes.forEach((attrs, element) => {
      if (element.isConnected) attrs.forEach((original, attr) => { if (element.getAttribute(attr) === original.shown) element.setAttribute(attr, original.source); });
    });
    previewRequests.forEach(request => { if (request.timer) clearTimeout(request.timer); });
    previews.forEach(preview => preview.remove());
    style.remove();
  };
}
