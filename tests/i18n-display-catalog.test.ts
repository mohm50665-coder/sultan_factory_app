import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { displayOverrides } from "../lib/i18n/display-overrides";

const root = resolve(__dirname, "..");
let catalog: Record<string, string>;
let evidence: {
  texts: string[];
  counts: Record<string, number>;
  missing: string[];
  invalid: { source: string; issues: string[] }[];
  probes: Record<string, unknown>;
};

beforeAll(() => {
  catalog = JSON.parse(readFileSync(resolve(root, "lib/i18n/display-catalog.json"), "utf8"));
  const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
    import fs from 'node:fs';
    import * as b from './scripts/build-display-catalog.mjs';
    const catalog = JSON.parse(fs.readFileSync(b.CATALOG_PATH, 'utf8'));
    const {texts, counts} = b.extractStaticTexts();
    const source = 'طلب 0012 / RS1: 1.11 درزن و12 زوج؛ {name} %s <b>النخب الأول</b>';
    const protectedValue = b.protectText(source);
    const translated = protectedValue.masked.replace('طلب', 'Order').replace('درزن و', 'dozen and ').replace('زوج؛', 'pairs;').replace('النخب الأول', 'First grade');
    const restored = b.restoreText(translated, protectedValue.tokens);
    let rejectedMarkers = false;
    try { b.restoreText(translated.replace('⟦P0000⟧', ''), protectedValue.tokens); } catch { rejectedMarkers = true; }
    let rejectedOrder = false;
    try { b.restoreText(translated.replace('⟦P0000⟧', 'TEMP').replace('⟦P0001⟧', '⟦P0000⟧').replace('TEMP', '⟦P0001⟧'), protectedValue.tokens); } catch { rejectedOrder = true; }
    console.log(JSON.stringify({
      texts, counts,
      missing: texts.filter(t => !Object.hasOwn(catalog, t)),
      invalid: Object.entries(catalog).flatMap(([source, english]) => { const issues=b.validateTranslation(source, english); return issues.length?[{source,issues}]:[]; }),
      probes: {
        restored, restoredIssues: b.validateTranslation(source, restored), rejectedMarkers, rejectedOrder,
        changedNumber: b.validateTranslation('كمية 0012 و 12', 'Quantity 12 and 0012'),
        addedNumber: b.validateTranslation('توقيع', 'Signature 1'),
        changedPlaceholder: b.validateTranslation('اسم {name}', 'Name {customer}'),
        arabic: b.validateTranslation('أبيض', 'White أبيض'),
        code: b.validateTranslation('ماكينة RS1', 'Machine RS2'),
        changedTag: b.validateTranslation('<b>حفظ</b>', '<i>Save</i>'),
        changedStyle: b.validateTranslation('<style>.x{color:red}</style>حفظ', '<style>.x{color:blue}</style>Save'),
        empty: b.validateTranslation('حفظ', ''),
        correctBatch: b.validateBatchItems([{id:0,english:'Save'},{id:1,english:'Cancel'}],2),
        missingBatch: b.validateBatchItems([{id:0,english:'Save'}],2),
        reorderedBatch: b.validateBatchItems([{id:1,english:'Cancel'},{id:0,english:'Save'}],2),
        addedBatch: b.validateBatchItems([{id:0,english:'Save'},{id:1,english:'Cancel'}],1),
        normalized: b.normalizeCatalogSource('  اسم\\n  اللون  '),
        sentenceGlossary: b.enforceGlossary('إرسال إلى الروسو ثم القلب', 'Send to Rosso then Qalb'),
      }
    }));
  `], { cwd: root, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" });
  evidence = JSON.parse(result);
}, 30_000);

describe("static English display catalog", () => {
  it("covers all current Arabic source UI literals, not just menus", () => {
    expect(evidence.texts.length).toBeGreaterThanOrEqual(8130);
    expect(evidence.missing).toEqual([]);
  });

  it("contains meaningful English without Arabic letters or changed protected data", () => {
    expect(evidence.invalid).toEqual([]);
    for (const english of Object.values(catalog)) expect(english.trim().length).toBeGreaterThan(0);
  });

  it("includes user-facing server validation and sanitized failure messages", () => {
    expect(evidence.counts.server).toBeGreaterThan(0);
    expect(catalog["إصدار نموذج التنفيذ غير صالح"]).toBeTruthy();
    expect(catalog["تعذر إتمام العملية أو تحميل البيانات. لم تُعرض أرصدة افتراضية؛ حاول مجددًا أو راجع الإدارة."])
      .toContain("No assumed balances");
  });

  it("keeps catalog keys in deterministic code-point order", () => {
    expect(Object.keys(catalog)).toEqual(Object.keys(catalog).sort());
  });

  it("enforces the approved manufacturing and quantity glossary", () => {
    expect(catalog["النخب الأول"]).toBe("First grade");
    expect(catalog["النخب الثاني"]).toBe("Second grade");
    expect(catalog["الدرزن"]).toBe("dozen");
    expect(catalog["الزوج"]).toBe("pair");
    expect(catalog["الروسو"]).toBe("Rosso linking");
    expect(catalog["القلب"]).toBe("Turning");
    expect(catalog["الكاوية"]).toBe("Ironing");
    expect(catalog["التحصيل"]).toBe("Collections");
    expect(catalog["الأهداف الشهرية"]).toBe("Monthly goals");
  });

  it("includes every reviewed manual override", () => {
    for (const [source, english] of Object.entries(displayOverrides)) expect(catalog[source]).toBe(english);
  });

  it("translates full business instructions without inventing missing values", () => {
    const source = "لا تُرحّل أي عهدة تلقائيًا. راجع الموظف والمرحلة والكمية وأكمل تعريف الصنف وسبب الترحيل؛ يستورد الرصيد مرة واحدة، ولا يحتسب إنتاجًا جديدًا. السجلات ذات الحركات اللاحقة أو العينات أو التخزين النهائي غير مؤهلة هنا.";
    expect(catalog[source]).toContain("Do not migrate any custody record automatically");
    expect(catalog[source]).toContain("not counted as new production");
    expect(catalog["غير محسوب"]).toBe("Not calculated");
  });

  it("preserves original Arabic source keys and leading-zero quantities", () => {
    expect(catalog).toHaveProperty("اسم اللون", "Color name");
    expect(evidence.probes.restored).toContain("0012");
    expect(evidence.probes.restored).toContain("RS1");
    expect(evidence.probes.restored).toContain("1.11");
    expect(evidence.probes.restoredIssues).toEqual([]);
  });

  it("rejects omitted and reordered protection markers", () => {
    expect(evidence.probes.rejectedMarkers).toBe(true);
    expect(evidence.probes.rejectedOrder).toBe(true);
  });

  it("requires one ordered result per input ID without added or missing items", () => {
    expect(evidence.probes.correctBatch).toBe(true);
    expect(evidence.probes.missingBatch).toBe(false);
    expect(evidence.probes.reorderedBatch).toBe(false);
    expect(evidence.probes.addedBatch).toBe(false);
  });

  it("exports deterministic whitespace normalization and sentence glossary rules", () => {
    expect(evidence.probes.normalized).toBe("اسم اللون");
    expect(evidence.probes.sentenceGlossary).toBe("Send to Rosso linking then Turning");
  });

  it("rejects changed or added numbers", () => {
    expect(evidence.probes.changedNumber).toContain("numbers missing, added or reordered");
    expect(evidence.probes.addedNumber).toContain("numbers missing, added or reordered");
  });

  it("rejects changed placeholders and product or machine codes", () => {
    expect(evidence.probes.changedPlaceholder).toContain("placeholders missing, added or reordered");
    expect(evidence.probes.code).toContain("codes missing, added or reordered");
  });

  it("rejects Arabic residue, empty output and changes to HTML or CSS", () => {
    expect(evidence.probes.arabic).toContain("Arabic letters remain");
    expect(evidence.probes.empty).toContain("empty or non-string translation");
    expect(evidence.probes.changedTag).toContain("HTML tags changed");
    expect(evidence.probes.changedStyle).toContain("style/script content changed");
  });
});
