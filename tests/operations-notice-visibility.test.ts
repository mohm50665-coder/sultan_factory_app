import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import * as React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const source = readFileSync(
  new URL("../components/operations-ui.tsx", import.meta.url),
  "utf8",
);
const code = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
    esModuleInterop: true,
  },
}).outputText;

function notice(
  props: Record<string, unknown>,
  platform = "web",
  hasScroll = true,
) {
  const scrollIntoView = vi.fn();
  const ref = { current: hasScroll ? { scrollIntoView } : {} };
  const effects: Array<() => void | (() => void)> = [];
  let frame: (() => void) | undefined;
  const requestAnimationFrame = vi.fn((work: () => void) => {
    frame = work;
    return 7;
  });
  const cancelAnimationFrame = vi.fn();
  const exports: Record<string, any> = {};
  runInNewContext(code, {
    exports,
    requestAnimationFrame,
    cancelAnimationFrame,
    require: (name: string) => {
      if (name === "react")
        return {
          ...React,
          useRef: () => ref,
          useEffect: (effect: () => void | (() => void)) =>
            effects.push(effect),
        };
      if (name === "react/jsx-runtime") return require(name);
      if (name === "react-native")
        return {
          View: "View",
          Text: "Text",
          Platform: { OS: platform },
          StyleSheet: { create: (value: unknown) => value },
        };
      return {};
    },
  });
  const rendered = exports.Notice(props);
  const cleanup = effects[0]();
  return {
    rendered,
    ref,
    scrollIntoView,
    requestAnimationFrame,
    cancelAnimationFrame,
    flush: () => frame?.(),
    cleanup,
  };
}

describe("real Notice visibility without changing action state", () => {
  it.each(["error", "danger"])(
    "reveals a new %s message with nearest-edge scrolling",
    (tone) => {
      const ui = notice({ text: "التوقيع مطلوب", tone });
      expect(ui.rendered.props.ref).toBe(ui.ref);
      expect(ui.requestAnimationFrame).toHaveBeenCalledOnce();
      expect(ui.scrollIntoView).not.toHaveBeenCalled();
      ui.flush();
      expect(ui.scrollIntoView).toHaveBeenCalledWith({
        block: "nearest",
        inline: "nearest",
      });
      expect(ui.rendered.props.children.props.accessibilityRole).toBe("alert");
      expect(ui.rendered.props.children.props.children).toBe("التوقيع مطلوب");
      if (typeof ui.cleanup === "function") ui.cleanup();
      expect(ui.cancelAnimationFrame).toHaveBeenCalledWith(7);
    },
  );
  it.each(["info", "success", "warning"])(
    "does not move the viewport for %s information",
    (tone) => {
      const ui = notice({ text: "رسالة", tone });
      ui.flush();
      expect(ui.requestAnimationFrame).not.toHaveBeenCalled();
      expect(ui.scrollIntoView).not.toHaveBeenCalled();
    },
  );
  it("does not let a general page error pull the user away from the local action", () => {
    const ui = notice({ text: "تعذر الحفظ", tone: "error", reveal: false });
    ui.flush();
    expect(ui.requestAnimationFrame).not.toHaveBeenCalled();
  });
  it.each(["ios", "android"])(
    "does not call a web DOM method on %s",
    (platform) => {
      const ui = notice({ text: "التوقيع مطلوب", tone: "error" }, platform);
      ui.flush();
      expect(ui.requestAnimationFrame).not.toHaveBeenCalled();
      expect(ui.scrollIntoView).not.toHaveBeenCalled();
    },
  );
  it("tolerates an unavailable DOM scroll method", () => {
    const ui = notice({ text: "التوقيع مطلوب", tone: "error" }, "web", false);
    expect(() => ui.flush()).not.toThrow();
  });
});
