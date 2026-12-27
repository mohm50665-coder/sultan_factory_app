import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as store from "../lib/i18n/display-store";
import { localizePrintHtml } from "../lib/i18n/localized-print";

const require = createRequire(import.meta.url);
const renderToStaticMarkup = require("react-dom/server")
  .renderToStaticMarkup as (node: React.ReactNode) => string;

/** Execute the real shared UI module, mocking only platform and external hosts. */
function uiHarness(localize = localizePrintHtml) {
  let cursor = 0;
  const states: any[] = [];
  const printAsync = vi.fn(async (_options: { html: string }) => undefined),
    toggleLanguage = vi.fn();
  const hosts = Object.fromEntries(
    [
      "Text",
      "TextInput",
      "View",
      "Pressable",
      "ScrollView",
      "Modal",
      "ActivityIndicator",
      "Image",
    ].map((name) => [name, name]),
  );
  const react = {
    ...React,
    useEffect: () => undefined,
    useState(initial: any) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [
        states[index],
        (next: any) => {
          states[index] =
            typeof next === "function" ? next(states[index]) : next;
        },
      ];
    },
    useRef: (value: any) => ({ current: value }),
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      ...hosts,
      Platform: { OS: "ios" },
      StyleSheet: { create: (styles: any) => styles },
      useWindowDimensions: () => ({ width: 390 }),
      Linking: {},
    },
    "@/components/localized-text": {
      ...hosts,
      useDisplayLanguage: store.getDisplayLanguage,
    },
    "@/lib/i18n/display-store": store,
    "@/lib/i18n/localized-print": { localizePrintHtml: localize },
    "@/lib/language-context": {
      useLanguage: () => ({
        language: store.getDisplayLanguage(),
        toggleLanguage,
      }),
    },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-document-picker": {},
    "expo-image-picker": {},
    "expo-print": { printAsync },
    "bwip-js": {},
    "./signature-pad": { SignaturePad: "SignaturePad" },
    "@/lib/operations-client": {},
  };
  const output = ts.transpileModule(
    readFileSync(
      new URL("../components/operations-ui.tsx", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    },
  ).outputText;
  const module = { exports: {} as any };
  runInNewContext(output, {
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    require: (name: string) => {
      if (name in deps) return deps[name];
      throw new Error(`Unexpected shared dependency: ${name}`);
    },
  });
  return {
    ui: module.exports,
    printAsync,
    toggleLanguage,
    render(name: string, props: any) {
      cursor = 0;
      return module.exports[name](props);
    },
  };
}
function elements(node: any, result: any[] = []): any[] {
  if (Array.isArray(node)) {
    node.forEach((child) => elements(child, result));
    return result;
  }
  if (!React.isValidElement<any>(node)) return result;
  result.push(node);
  elements(node.props.children, result);
  return result;
}

afterEach(() => {
  store.setDisplayLanguage("ar");
  store.setDisplayTransport(undefined);
  store.setDisplayScope("");
});

describe("localized native print boundary", () => {
  it("awaits preparation before passing translated HTML to Expo Print", async () => {
    let resolve!: (html: string) => void;
    const localize = vi.fn(
      (_html: string) =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const h = uiHarness(localize);
    const pending = h.ui.printHtmlDocument("<h1>أمر إنتاج</h1>");
    expect(h.printAsync).not.toHaveBeenCalled();
    expect(localize.mock.calls[0][0]).toContain('lang="ar" dir="rtl"');
    resolve('<html lang="en" dir="ltr"><h1>Production order</h1></html>');
    await pending;
    expect(h.printAsync).toHaveBeenCalledWith({
      html: '<html lang="en" dir="ltr"><h1>Production order</h1></html>',
    });
    expect(h.ui.printHtml).toBe(h.ui.printHtmlDocument);
  });
  it("prints Arabic exactly as supplied and never changes original source HTML", async () => {
    const h = uiHarness();
    const source =
      '<html lang="ar" dir="rtl"><h1>أمر إنتاج</h1><p>PO-0012 • 120.25</p></html>';
    await h.ui.printHtml(source);
    expect(h.printAsync).toHaveBeenCalledWith({ html: source });
    expect(source).toContain("أمر إنتاج");
  });
  it("translates fixed text, preserves numbers, SVG, QR, images and protected codes", async () => {
    store.setDisplayLanguage("en");
    const h = uiHarness();
    const image = '<img src="data:image/png;base64,aW1hZ2U=" />';
    const svg = '<svg><text>أمر إنتاج</text><path d="M0 0 L12 12" /></svg>';
    const code = "<code>PO-0012 / 0012 / 120.25</code>";
    const source = `<html lang="ar" dir="rtl"><h1>أمر إنتاج</h1><p>29</p>${image}${svg}${code}</html>`;
    await h.ui.printHtml(source);
    const html = h.printAsync.mock.calls[0][0].html;
    expect(html).toContain("Production order");
    expect(html).toContain('lang="en" dir="ltr"');
    expect(html).toContain("<p>29</p>");
    expect(html).toContain(image);
    expect(html).toContain(svg);
    expect(html).toContain(code);
    expect(source).toContain("أمر إنتاج");
  });
  it("changes report CSS but leaves protected signature and code CSS byte-for-byte", async () => {
    store.setDisplayLanguage("en");
    const protectedHtml = '<svg style="direction:rtl"><text>توقيع أصلي</text></svg><script>const css="text-align:right";</script><code>direction:rtl</code><pre>text-align:right</pre>';
    const source = `<html lang="ar" dir="rtl"><style>body{direction:rtl;text-align:right}</style><h1>أمر إنتاج</h1>${protectedHtml}</html>`;
    const translated = await localizePrintHtml(source);
    expect(translated).toContain('body{direction:ltr;text-align:left}');
    expect(translated).toContain(protectedHtml);
    expect(translated).toContain('Production order');
  });
  it("does not print an untranslated result if localization fails", async () => {
    const h = uiHarness(async () => {
      throw new Error("Translation unavailable");
    });
    await expect(h.ui.printHtml("<h1>ملاحظة</h1>")).rejects.toThrow(
      "Translation unavailable",
    );
    expect(h.printAsync).not.toHaveBeenCalled();
  });
  it("routes record printing through the same boundary without changing rows or signatures", async () => {
    const localize = vi.fn(async (html) => html),
      h = uiHarness(localize);
    const rows = [
      {
        الاسم: "عميل",
        الكمية: 29,
        signature: "original-signature",
        image: "private-image",
        attachments: [{ key: "private-key" }],
      },
    ];
    const original = structuredClone(rows);
    await h.ui.printRecords("أمر إنتاج", rows, "2026-12-01", "2026-12-27");
    const html = localize.mock.calls[0][0];
    expect(html).toContain("29");
    expect(html).toContain("2026-12-01");
    expect(html).not.toContain("original-signature");
    expect(html).not.toContain("private-image");
    expect(html).not.toContain("private-key");
    expect(rows).toEqual(original);
    expect(h.printAsync).toHaveBeenCalledOnce();
  });
});

describe("actual shared native options and language toggle", () => {
  it("searches both original and English labels while selecting the original identity", () => {
    store.setDisplayLanguage("en");
    const h = uiHarness(),
      onChange = vi.fn();
    const options = [
      { label: "الإنتاج", value: "department-original" },
      { label: "المستودعات", value: 31 },
    ];
    const props = {
      label: "القائمة",
      value: "department-original",
      options,
      onChange,
    };
    const tree = h.render("Select", props);
    elements(tree)
      .find((node) => node.type === h.ui.Field)!
      .props.onChange("Production");
    const filtered = h.render("Select", props);
    const option = elements(filtered).find(
      (node) =>
        node.type === "Pressable" &&
        node.props.accessibilityLabel === "Production",
    )!;
    expect(option).toBeTruthy();
    expect(
      elements(filtered).some(
        (node) => node.props.accessibilityLabel === "Warehouses",
      ),
    ).toBe(false);
    option.props.onPress();
    expect(onChange).toHaveBeenCalledWith("department-original");
    const again = h.render("Select", props);
    elements(again)
      .find((node) => node.type === h.ui.Field)!
      .props.onChange("المستودعات");
    expect(
      elements(h.render("Select", props)).some(
        (node) => node.props.accessibilityLabel === "Warehouses",
      ),
    ).toBe(true);
    expect(options[0].label).toBe("الإنتاج");
  });
  it("keeps the Page language toggle visible with unrelated actions and honors LTR", () => {
    store.setDisplayLanguage("en");
    const h = uiHarness();
    const tree = h.render("Page", {
      title: "عنوان",
      children: React.createElement("Text", {}, "محتوى"),
      actions: React.createElement("Text", {}, "action"),
    });
    const toggle = elements(tree).find(
      (node) => node.props.accessibilityLabel === "Switch language to Arabic",
    )!;
    expect(toggle).toBeTruthy();
    expect(tree.props.style.direction).toBe("ltr");
    toggle.props.onPress();
    expect(h.toggleLanguage).toHaveBeenCalledOnce();
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("العربية");
    expect(html).toContain("action");
  });
});
