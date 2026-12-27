import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
function harness() {
  const values: any[] = [];
  let cursor = 0;
  const react = {
    ...React,
    useState(initial: any) {
      const index = cursor++;
      if (!(index in values))
        values[index] = typeof initial === "function" ? initial() : initial;
      return [
        values[index],
        (value: any) => {
          values[index] =
            typeof value === "function" ? value(values[index]) : value;
        },
      ];
    },
    useEffect: () => undefined,
    useRef: (initial: any) => ({ current: initial }),
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      ...Object.fromEntries(
        [
          "View",
          "Text",
          "TextInput",
          "Pressable",
          "ScrollView",
          "Modal",
          "ActivityIndicator",
          "Image",
        ].map((name) => [name, name]),
      ),
      StyleSheet: { create: (styles: any) => styles },
      Platform: { OS: "web" },
      useWindowDimensions: () => ({ width: 390, height: 844 }),
      Linking: { openURL: vi.fn() },
    },
    "@/components/localized-text": {
      Text: "Text",
      TextInput: "TextInput",
      useDisplayLanguage: () => "ar",
    },
    "@/lib/i18n/display-store": {
      displayText: (value: string) => value,
      requestDisplayTexts: () => undefined,
    },
    "@/lib/i18n/localized-print": {
      localizePrintHtml: async (html: string) => html,
    },
    "@/lib/language-context": {
      useLanguage: () => ({ language: "ar", isRtl: true, toggleLanguage: vi.fn() }),
    },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-document-picker": {},
    "expo-image-picker": {},
    "expo-print": {},
    "bwip-js": {},
    "./signature-pad": { SignaturePad: "SignaturePad" },
    "@/lib/operations-client": {},
  };
  const exports: Record<string, any> = {};
  const code = ts.transpileModule(
    readFileSync(
      new URL("../components/operations-ui.tsx", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    },
  ).outputText;
  runInNewContext(code, {
    exports,
    require: (name: string) => {
      if (name in deps) return deps[name];
      throw new Error(`Unexpected UI dependency: ${name}`);
    },
  });
  return {
    ui: exports,
    render(name: string, props: any) {
      cursor = 0;
      return exports[name](props);
    },
  };
}
function elements(node: any): React.ReactElement<any>[] {
  const found: React.ReactElement<any>[] = [];
  React.Children.forEach(node, (child) => {
    if (!React.isValidElement<any>(child)) return;
    found.push(child);
    found.push(...elements(child.props.children));
  });
  return found;
}
const flattenStyle = (value: any): any =>
  Array.isArray(value)
    ? Object.assign({}, ...value.filter(Boolean).map(flattenStyle))
    : value || {};

describe("Arabic shared controls and horizontal submenus", () => {
  it("starts shared rows on the right exactly once, wrapping without fixed heights", () => {
    const h = harness();
    const row = h.render("Row", {
      children: [
        React.createElement("Text", { key: 1 }, "الأول"),
        React.createElement("Text", { key: 2 }, "الثاني"),
      ],
    });
    const style = flattenStyle(row.props.style);
    expect(style).toMatchObject({
      direction: "rtl",
      flexDirection: "row",
      flexWrap: "wrap",
    });
    expect(style.height).toBeUndefined();
    expect(React.Children.toArray(row.props.children)).toHaveLength(2);
  });
  it("lays out nested list options side by side while preserving search and exact values", () => {
    const h = harness();
    const onChange = vi.fn();
    const options = [
      { label: "RS1", value: "machine-1" },
      { label: "RS10", value: "machine-10" },
      { label: "مدير المستودعات", value: 31 },
    ];
    const props = {
      label: "القائمة الفرعية",
      value: "machine-1",
      onChange,
      options,
    };
    const tree = h.render("Select", props);
    const list = elements(tree).find(
      (element) => element.type === "ScrollView",
    )!;
    expect(flattenStyle(list.props.contentContainerStyle)).toMatchObject({
      direction: "rtl",
      flexDirection: "row",
      flexWrap: "wrap",
    });
    const choices = elements(list).filter(
      (element) => element.type === "Pressable",
    );
    expect(choices.map((element) => element.props.accessibilityLabel)).toEqual(
      options.map((option) => option.label),
    );
    expect(choices[0].props.accessibilityState.selected).toBe(true);
    expect(flattenStyle(choices[1].props.style).maxWidth).toBe("100%");
    choices[2].props.onPress();
    expect(onChange).toHaveBeenCalledWith("31");
    const searched = h.render("Select", props);
    const field = elements(searched).find(
      (element) => element.type === h.ui.Field,
    )!;
    field.props.onChange("RS10");
    const filtered = elements(h.render("Select", props)).filter(
      (element) =>
        element.type === "Pressable" &&
        element.props.accessibilityLabel === "RS10",
    );
    expect(filtered).toHaveLength(1);
    expect(
      elements(h.render("Select", props)).filter(
        (element) =>
          element.type === "Pressable" &&
          element.props.accessibilityLabel === "RS1",
      ),
    ).toHaveLength(0);
  });
  it("keeps typed Arabic fields RTL and native date/time HTML fields right aligned", () => {
    const h = harness();
    const input = elements(
      h.render("Field", { label: "ملاحظات", value: "", onChange: vi.fn() }),
    ).find((element) => element.type === "TextInput")!;
    expect(flattenStyle(input.props.style)).toMatchObject({
      textAlign: "right",
      writingDirection: "rtl",
    });
    const date = elements(
      h.render("Field", {
        label: "التاريخ",
        value: "",
        type: "date",
        onChange: vi.fn(),
      }),
    ).find((element) => element.type === "input")!;
    expect(date.props.style).toMatchObject({
      direction: "rtl",
      textAlign: "right",
    });
    expect(date.props.type).toBe("date");
  });
  it("keeps button labels flexible and the whole operational page RTL", () => {
    const h = harness();
    const button = elements(
      h.render("Button", {
        title: "عنوان إجراء عربي طويل دون قص",
        onPress: vi.fn(),
      }),
    ).find((element) => element.type === "Text")!;
    expect(flattenStyle(button.props.style)).toMatchObject({
      writingDirection: "rtl",
      flexShrink: 1,
    });
    const page = h.render("Page", { title: "الإنتاج", children: "محتوى" });
    expect(flattenStyle(page.props.style).direction).toBe("rtl");
    const content = elements(page).find(
      (element) => element.type === "ScrollView",
    )!;
    expect(content.props.contentContainerStyle.width).toBe("100%");
  });
});
