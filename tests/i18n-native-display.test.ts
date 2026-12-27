import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as store from "../lib/i18n/display-store";

const require = createRequire(import.meta.url);
const { renderToStaticMarkup } = require("react-dom/server") as {
  renderToStaticMarkup: (element: React.ReactNode) => string;
};
const flatten = (style: any): any =>
  Array.isArray(style)
    ? Object.assign({}, ...style.filter(Boolean).map(flatten))
    : style || {};

/** Render the actual wrapper with real React; only the native host is mocked. */
function load(os = "ios", react: any = React, display: any = store) {
  const seen: { type: string; props: any }[] = [];
  const host = (type: string, tag: string) =>
    React.forwardRef<any, any>((props, ref) => {
      seen.push({ type, props: { ...props, ref } });
      const {
        children,
        dataSet,
        value,
        placeholder,
        accessibilityLabel,
        testID,
      } = props;
      return React.createElement(
        tag,
        {
          ...(type === "TextInput"
            ? { value, placeholder, readOnly: true }
            : {}),
          "aria-label": accessibilityLabel,
          "data-testid": testID,
          ...Object.fromEntries(
            Object.entries(dataSet || {}).map(([key, value]) => [
              `data-${key}`,
              value,
            ]),
          ),
        },
        children,
      );
    });
  const alert = vi.fn(),
    prompt = vi.fn();
  const native = {
    Alert: { alert, prompt },
    Text: host("Text", "span"),
    TextInput: host("TextInput", "input"),
    View: host("View", "div"),
    Platform: { OS: os },
    StyleSheet: { flatten },
  };
  const module = { exports: {} as any };
  const code = ts.transpileModule(
    readFileSync(
      new URL("../components/localized-text.tsx", import.meta.url),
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
  runInNewContext(code, {
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    require: (name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return require(name);
      if (name === "react-native") return native;
      if (name === "../lib/i18n/display-store") return display;
      throw new Error(`Unexpected wrapper dependency: ${name}`);
    },
  });
  const render = (name: "Text" | "TextInput", props: any) => {
    seen.length = 0;
    const html = renderToStaticMarkup(
      React.createElement(module.exports[name], props),
    );
    return { html, nodes: seen.slice() };
  };
  return { ...module.exports, render, native, seen, alert };
}

afterEach(() => {
  store.setDisplayLanguage("ar");
  store.setDisplayTransport(undefined);
  store.setDisplayScope("");
  vi.useRealTimers();
});

describe("actual React native display wrappers", () => {
  it("switches fixed children and accessibility copy, then restores Arabic without changing source", () => {
    const h = load(),
      source = "أمر إنتاج";
    store.setDisplayLanguage("en");
    const en = h.render("Text", {
      children: source,
      accessibilityLabel: source,
      style: { textAlign: "right" },
    });
    expect(en.html).toContain("Production order");
    expect(en.nodes[0].props.accessibilityLabel).toBe("Production order");
    expect(flatten(en.nodes[0].props.style)).toMatchObject({
      textAlign: "left",
      writingDirection: "ltr",
    });
    store.setDisplayLanguage("ar");
    expect(h.render("Text", { children: source }).html).toContain(source);
    expect(source).toBe("أمر إنتاج");
  });
  it("preserves numbers, code order, keyed nested children, and their business props", () => {
    const h = load();
    store.setDisplayLanguage("en");
    const nested = React.createElement(
      h.Text,
      { key: "identity", accessibilityLabel: "الإنتاج" },
      "الإنتاج",
    );
    const values = ["أمر إنتاج", 120.25, "PO-0012", nested];
    const result = h.render("Text", { children: values });
    expect(result.html).toContain("120.25PO-0012");
    expect(result.html).toContain("Production");
    const outer = result.nodes.find((node: any) => node.type === "Text")!;
    expect(outer.props.children[3]).toBe(nested);
    expect(nested.key).toBe("identity");
    expect(values[0]).toBe("أمر إنتاج");
  });
  it("translates fragments without discarding their key", () => {
    const h = load();
    store.setDisplayLanguage("en");
    const fragment = React.createElement(
      React.Fragment,
      { key: "fragment" },
      "أمر إنتاج",
      29,
    );
    const result = h.render("Text", { children: fragment });
    expect(result.html).toContain("Production order29");
    expect(result.nodes[0].props.children.key).toBe("fragment");
  });
  it("preserves center alignment and left-to-right codes in Arabic", () => {
    const h = load();
    const result = h.render("Text", {
      children: "PO-0012 / 29",
      style: { textAlign: "center" },
    });
    expect(flatten(result.nodes[0].props.style)).toMatchObject({
      textAlign: "center",
      writingDirection: "ltr",
    });
    expect(result.html).toContain("PO-0012 / 29");
  });
  it("leaves web text originals for the single central observer", () => {
    store.setDisplayLanguage("en");
    const result = load("web").render("Text", { children: "أمر إنتاج" });
    expect(result.html).not.toContain("data-no-translate");
    expect(result.html).toContain("أمر إنتاج");
  });
  it("never substitutes original editable values or callbacks", () => {
    const h = load();
    store.setDisplayLanguage("en");
    const onChangeText = vi.fn(),
      onChange = vi.fn(),
      ref = React.createRef<any>();
    const props = {
      value: "اسم العميل الأصلي",
      defaultValue: "الأصل",
      onChangeText,
      onChange,
      ref,
      accessibilityLabel: "أمر إنتاج",
      placeholder: "أمر إنتاج",
    };
    const result = h.render("TextInput", props);
    const input = result.nodes.find(
      (node: any) => node.type === "TextInput",
    )!.props;
    expect(input.value).toBe(props.value);
    expect(input.defaultValue).toBe(props.defaultValue);
    expect(input.onChangeText).toBe(onChangeText);
    expect(input.onChange).toBe(onChange);
    expect(input.ref).toBe(ref);
    expect(input.placeholder).toBe("Production order");
    input.onChangeText("تعديل أصلي");
    expect(onChangeText).toHaveBeenCalledWith("تعديل أصلي");
  });
  it.each([
    { secureTextEntry: true },
    { placeholder: "New Password" },
    { placeholder: "Username" },
    { accessibilityLabel: "بحث في القائمة" },
    { keyboardType: "phone-pad" },
    { keyboardType: "numeric" },
    { keyboardType: "email-address" },
    { accessibilityLabel: "رقم اللون" },
    { autoComplete: "username" },
    { textContentType: "password" },
  ])(
    "never previews a protected input, including visible credentials (%j)",
    (metadata) => {
      const h = load();
      expect(h.canPreviewInput({ displayTranslation: true, ...metadata })).toBe(
        false,
      );
      const result = h.render("TextInput", {
        displayTranslation: true,
        value: "سر عربي",
        ...metadata,
      });
      expect(result.nodes.some((node: any) => node.type === "View")).toBe(
        false,
      );
      expect(result.html).not.toContain("input-translation-preview");
    },
  );
  it("delegates web preview ownership and opt-out metadata to the central observer", () => {
    const h = load("web");
    store.setDisplayLanguage("en");
    const result = h.render("TextInput", {
      displayTranslation: true,
      value: "ملاحظات أصلية",
      placeholder: "أمر إنتاج",
    });
    expect(
      result.nodes.filter((node: any) => node.type === "TextInput"),
    ).toHaveLength(1);
    expect(result.nodes.some((node: any) => node.type === "View")).toBe(false);
    expect(result.html).toContain('data-skip-translation-preview="false"');
    expect(result.html).toContain("أمر إنتاج");
    expect(
      h.render("TextInput", { value: "سري", placeholder: "Password" }).html,
    ).toContain('data-skip-translation-preview="true"');
  });
  it("renders cached dynamic prose using the store and restores its original", async () => {
    const h = load();
    const source = "توقف التصنيع لأن المادة اللازمة لم تصل بعد";
    store.setDisplayScope("native-test");
    store.setDisplayLanguage("en");
    store.setDisplayTransport(async (texts) => ({
      translations: texts.map((source) => ({
        source,
        text: "Manufacturing stopped because the required material has not arrived yet.",
      })),
    }));
    await store.ensureDisplayTexts([source]);
    expect(h.render("Text", { children: source }).html).toContain(
      "Manufacturing stopped",
    );
    store.setDisplayLanguage("ar");
    expect(h.render("Text", { children: source }).html).toContain(source);
  });
  it("localizes native alerts immediately for fixed copy without changing action callbacks", () => {
    const h = load(),
      onPress = vi.fn(),
      options = { cancelable: true };
    store.setDisplayLanguage("en");
    const buttons = [{ text: "الإنتاج", onPress }];
    h.Alert.alert("أمر إنتاج", "الإنتاج", buttons, options);
    expect(h.alert).toHaveBeenCalledWith(
      "Production order",
      "Production",
      [{ text: "Production", onPress }],
      options,
    );
    expect(buttons[0].text).toBe("الإنتاج");
    expect(h.Alert.prompt).toBe(h.native.Alert.prompt);
  });
  it("waits for unknown native alert prose and preserves the source", async () => {
    let resolve!: () => void;
    const prepare = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    let ready = false;
    const source = "تعذر إكمال الإجراء بسبب اختلاف إصدار المستند";
    const h = load("ios", React, {
      ...store,
      ensureDisplayTexts: prepare,
      displayTranslationState: () => (ready ? "ready" : "pending"),
      displayText: (text: string) =>
        text === source && ready ? "The document version has changed." : text,
    });
    store.setDisplayLanguage("en");
    h.Alert.alert("Error", source);
    expect(h.alert).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledWith(["Error", source], 3000);
    ready = true;
    resolve();
    await Promise.resolve();
    expect(h.alert).toHaveBeenCalledWith(
      "Error",
      "The document version has changed.",
      undefined,
      undefined,
    );
    expect(source).toBe("تعذر إكمال الإجراء بسبب اختلاف إصدار المستند");
  });
});

describe("native input debounce lifecycle on the actual wrapper", () => {
  /** Effects need a client lifecycle; the project's older host mocks do not run one. */
  function lifecycle() {
    let cursor = 0;
    const state: any[] = [],
      effects: any[] = [];
    const request = vi.fn();
    const react = {
      ...React,
      useSyncExternalStore: (_subscribe: any, snapshot: any) => snapshot(),
      useState: (initial: any) => {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [
          state[index],
          (next: any) => {
            state[index] = next;
          },
        ];
      },
      useEffect: (fn: any, deps: any[]) => {
        const index = cursor++;
        const previous = effects[index];
        if (
          !previous ||
          deps.some((value, index) => value !== previous.deps[index])
        ) {
          previous?.cleanup?.();
          effects[index] = { deps, cleanup: fn() };
        }
      },
    };
    const h = load("ios", react, { ...store, requestDisplayTexts: request });
    return {
      request,
      render: (props: any) => {
        cursor = 0;
        const tree = h.TextInput.render(props, null);
        h.seen.length = 0;
        renderToStaticMarkup(tree);
        return h.seen.slice();
      },
      cleanup: () => effects.forEach((effect) => effect?.cleanup?.()),
    };
  }
  it("queues only the settled latest edit and hides stale previews during editing", async () => {
    vi.useFakeTimers();
    store.setDisplayScope("debounce-test");
    store.setDisplayLanguage("en");
    const h = lifecycle(),
      onChangeText = vi.fn();
    const props = {
      displayTranslation: true,
      value: "ملاحظة أولى",
      onChangeText,
    };
    h.render(props);
    expect(h.request.mock.calls.flat(2)).not.toContain(props.value);
    await vi.advanceTimersByTimeAsync(300);
    h.render({ ...props, value: "ملاحظة نهائية" });
    await vi.advanceTimersByTimeAsync(300);
    expect(h.request.mock.calls.flat(2)).not.toContain(props.value);
    await vi.advanceTimersByTimeAsync(150);
    expect(h.request.mock.calls.flat(2)).toContain("ملاحظة نهائية");
    const preview = h.render({ ...props, value: "ملاحظة نهائية" });
    expect(
      preview.some(
        (node: any) => node.props.testID === "input-translation-preview",
      ),
    ).toBe(true);
    const editing = h.render({ ...props, value: "تعديل لاحق" });
    expect(
      editing.some(
        (node: any) => node.props.testID === "input-translation-preview",
      ),
    ).toBe(false);
    expect(onChangeText).not.toHaveBeenCalled();
    h.cleanup();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.request.mock.calls.flat(2)).not.toContain("تعديل لاحق");
  });
  it("does not queue password values even when explicitly opted in", async () => {
    vi.useFakeTimers();
    store.setDisplayLanguage("en");
    const h = lifecycle();
    h.render({
      displayTranslation: true,
      value: "سر لا يرسل",
      placeholder: "Username",
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.request.mock.calls.flat(2)).not.toContain("سر لا يرسل");
    h.cleanup();
  });
});
