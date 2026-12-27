import React from "react";
const { createRoot } = require("react-dom/client") as { createRoot: (container: Element) => { render: (children: React.ReactNode) => void } };
import { applyWebLanguagePresentation } from "../lib/i18n/web-presentation";
import { displayText, displayTranslationState, ensureDisplayTexts, setDisplayLanguage, setDisplayScope, setDisplayTransport } from "../lib/i18n/display-store";
const api = (window as any);
api.translationCalls = [] as string[][];
api.translations = {} as Record<string, string>;
api.unavailable = false;
setDisplayScope("browser-test-user");
setDisplayTransport(async texts => {
  api.translationCalls.push(texts);
  await new Promise(resolve => setTimeout(resolve, 30));
  return api.unavailable ? { translations: [], unavailable: true } : { translations: texts.map(source => ({ source, text: api.translations[source] || "" })) };
});
const root = createRoot(document.getElementById("app")!);
let source = "الأهداف الشهرية";
api.render = (next?: string) => {
  if (next) source = next;
  root.render(<main>
    <h1 id="label">{source}</h1>
    <p id="note">{"تعطل التشغيل التجريبي لأن القطعة الاحتياطية لم تصل بعد"}</p>
    <div id="nested"><span>المبيعات والتحصيل</span><span> — RS1 — 13 — 0012</span></div>
    <input id="name" aria-label="اسم العميل" placeholder="اسم العميل" title="الملاحظات" defaultValue="مؤسسة الاختبار الصناعية" />
    <textarea id="notes" aria-label="الملاحظات" defaultValue="تعطل التشغيل التجريبي لأن القطعة الاحتياطية لم تصل بعد" />
    <input id="password" type="password" aria-label="كلمة المرور" defaultValue="سري123" />
    <img id="image" alt="صور المنتج" />
    <svg id="signature"><text>توقيع أصلي</text></svg>
    <code id="code">{"رمز سري"}</code>
  </main>);
};
let cleanup: (() => void) | undefined;
api.setLanguage = (language: "ar" | "en") => {
  cleanup?.(); setDisplayLanguage(language); cleanup = applyWebLanguagePresentation(language);
};
api.ensure = ensureDisplayTexts;
api.display = displayText;
api.state = displayTranslationState;
api.scope = setDisplayScope;
api.render();
