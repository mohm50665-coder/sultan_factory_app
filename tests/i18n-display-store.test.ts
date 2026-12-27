import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  canTranslateDisplayText, collectDisplayTexts, displayText, displayTranslationState,
  ensureDisplayTexts, fixedDisplayText, getDisplayLanguage, requestDisplayTexts,
  retryDisplayTranslation, setDisplayLanguage, setDisplayScope, setDisplayTransport, displayTextParts,
} from "../lib/i18n/display-store";

beforeEach(() => { setDisplayLanguage("ar"); setDisplayScope(""); setDisplayScope("test-user"); setDisplayTransport(undefined); });
describe("complete display translation without source writes", () => {
  it("switches fixed operational labels synchronously", () => {
    setDisplayLanguage("en");
    expect(getDisplayLanguage()).toBe("en");
    expect(displayText("الأهداف الشهرية")).toBe("Monthly goals");
    expect(displayText("المبيعات والتحصيل")).toBe("Sales & collections");
    expect(displayText("نخب أول")).toBe("First grade");
    setDisplayLanguage("ar");
    expect(displayText("الأهداف الشهرية")).toBe("الأهداف الشهرية");
  });
  it("preserves whitespace and mixed identifiers", () => {
    expect(fixedDisplayText("  النخب الثاني  ")).toBe("  Second grade  ");
    const translated = fixedDisplayText("RS1 — 13 زوج — 0012");
    expect(translated).toContain("RS1"); expect(translated).toContain("13"); expect(translated).toContain("0012");
  });
  it("never passes passwords, tokens or file URLs to translation", () => {
    expect(canTranslateDisplayText("كلمة المرور: سري123")).toBe(false);
    expect(canTranslateDisplayText("صورة https://files.example/a")).toBe(false);
    expect(canTranslateDisplayText("Bearer secret محتوى")).toBe(false);
    expect(canTranslateDisplayText("توقف تشغيل جديد بسبب نقص الخيوط")).toBe(true);
    setDisplayScope(""); expect(canTranslateDisplayText("ملاحظة جديدة")).toBe(false);
  });
  it("translates unknown prose by meaning and coalesces duplicate requests", async () => {
    const source = "تعذر تشغيل الماكينة RS1 الساعة 10:30 لعدم توفر الخيط الخاص";
    const translated = "Machine RS1 could not run at 10:30 because the special yarn was unavailable";
    const transport = vi.fn(async (_texts: string[]) => ({ translations: [{ source, text: translated }] }));
    setDisplayTransport(transport); setDisplayLanguage("en");
    requestDisplayTexts([source, source]); await ensureDisplayTexts([source]);
    expect(transport).toHaveBeenCalledTimes(1); expect(transport.mock.calls[0][0]).toEqual([source]);
    expect(displayText(source)).toBe(translated);
    expect(displayTranslationState(source)).toBe("ready");
    expect(source).toContain("تعذر تشغيل");
    await ensureDisplayTexts([source]); expect(transport).toHaveBeenCalledTimes(1);
  });
  it("discards a late reply when the account changes", async () => {
    const source = "ملاحظة سرية لاختبار الفصل بين الحسابات";
    let finish!: (value: any) => void;
    setDisplayTransport(() => new Promise(resolve => { finish = resolve; })); setDisplayLanguage("en");
    const pending = ensureDisplayTexts([source], 100);
    setDisplayScope("different-user"); finish({ translations: [{ source, text: "Private note" }] });
    await pending;
    expect(displayText(source)).not.toBe("Private note");
  });
  it("stops on unavailable service without automatic retries", async () => {
    const source = "هذه ملاحظة اختبار جديدة لخدمة غير متاحة";
    const transport = vi.fn(async () => ({ translations: [], unavailable: true }));
    setDisplayTransport(transport); setDisplayLanguage("en");
    await ensureDisplayTexts([source]); requestDisplayTexts([source]); await ensureDisplayTexts([source]);
    expect(transport).toHaveBeenCalledTimes(1); expect(displayTranslationState(source)).toBe("unavailable");
    retryDisplayTranslation(); await ensureDisplayTexts([source]); expect(transport).toHaveBeenCalledTimes(2);
  });
  it("prepares only explicit textual fields from the authorized snapshot", () => {
    const snapshot = { records: [{ data: { name: "منتج جديد", notes: "ملاحظة العمل", phone: "سر الهاتف", username: "مستخدم", signature: "توقيع", attachments: [{ name: "ملف خاص" }], barcode: "باركود" } }], staff: [{ name: "موظف جديد", position: "مدير الإنتاج" }] };
    const before = JSON.stringify(snapshot); const texts = collectDisplayTexts(snapshot);
    expect(texts).toContain("ملاحظة العمل"); expect(texts).toContain("موظف جديد");
    expect(texts).not.toContain("توقيع"); expect(texts).not.toContain("ملف خاص"); expect(texts).not.toContain("سر الهاتف");
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  it("translates every segment of long notes without truncating the original", async () => {
    const source = "هذه ملاحظة طويلة عن تعطل التشغيل لسبب تجريبي جديد. ".repeat(90);
    const parts = displayTextParts(source);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join("")).toBe(source);
    expect(parts.every(part => part.length <= 2500)).toBe(true);
    expect(collectDisplayTexts({ notes: source })).toContain(source);
    const transport = vi.fn(async (texts: string[]) => ({ translations: texts.map(part => ({ source: part, text: "Test note. " })) }));
    setDisplayTransport(transport); setDisplayLanguage("en");
    await ensureDisplayTexts([source]);
    expect(displayText(source)).not.toMatch(/[\u0621-\u064a]/);
    expect(displayText(source)).toBe(parts.map(() => "Test note. ").join(""));
    expect(displayTranslationState(source)).toBe("ready");
    setDisplayLanguage("ar"); expect(displayText(source)).toBe(source);
  });
});
