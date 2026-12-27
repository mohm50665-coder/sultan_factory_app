import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as activity from "../shared/operations-home-activity";
import * as model from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T10:00:00Z";
function fixture(): model.OpSnapshot {
  const record: model.OpRecord = { id: "op-1-1", kind: "machine", reference: "MACHINE-000001", status: "active", version: 1, ownerId: 1, assigneeId: null, createdAt: at, updatedAt: at, data: { name: "اسم حالي مختلف" } };
  return { ...model.EMPTY_OP_STATE(), records: [record], staff: [], permissions: ["production"], serverTime: at, events: [{ id: "event-1", key: "key-1", recordId: record.id, recordKind: record.kind, at, action: "machine.save", actorId: 1, actorName: "أدمن الاختبار", version: 1, signature: "data:image/png;base64,iVBORw0KGgo=", snapshot: { name: "الماكينة وقت الإجراء", attachments: [{ key: "private/operations/1/design.pdf", name: "التصميم.pdf" }] } }] };
}
function harness() {
  let actor: any = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
  const states = new Map<string, any[]>();
  const cleanups: Array<() => void> = [];
  let state: any[] = [], cursor = 0;
  const react = { ...React,
    useState(initial: any) { const list = state, index = cursor++; if (!(index in list)) list[index] = typeof initial === "function" ? initial() : initial; return [list[index], (next: any) => { list[index] = typeof next === "function" ? next(list[index]) : next; }]; },
    useRef(initial: any) { const index = cursor++; if (!(index in state)) state[index] = { current: initial }; return state[index]; },
    useEffect(fn: () => any) { const index = cursor++; if (!(index in state)) { state[index] = true; const cleanup = fn(); if (cleanup) cleanups.push(cleanup); } },
  };
  const openFile = vi.fn(async (_key: string) => "https://files.example.test/signed-file");
  const openURL = vi.fn(async (_url: string) => undefined);
  const deps: Record<string, any> = {
    react, "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { View: "View", Text: "Text", Pressable: "Pressable", Modal: "Modal", ScrollView: "ScrollView", Image: "Image", Linking: { openURL }, StyleSheet: { create: (value: any) => value } },
    "@/components/localized-text": { Text: "Text", useDisplayLanguage: () => "ar" },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "../lib/auth-context": { useAuth: () => ({ user: actor, isLoading: false }) },
    "../lib/operations-client": { openOperationsFile: openFile },
    "../shared/operations-home-activity": activity,
    "../shared/operations-model": model,
    "./operations-ui": { Button: "Button", Empty: "Empty", palette: { primary: "#123D32", muted: "#63746C", border: "#DDE5DF", surface: "white", text: "#172D25" } },
  };
  const source = readFileSync(new URL("../components/operations-home-activity.tsx", import.meta.url), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} as any };
  runInNewContext(output, { module, exports: module.exports, require: (name: string) => { if (!(name in deps)) throw new Error(`Unexpected dependency ${name}`); return deps[name]; } });
  const mount = (fn: any, props: any, key: string) => { const oldState = state, oldCursor = cursor; if (!states.has(key)) states.set(key, []); state = states.get(key)!; cursor = 0; const tree = fn(props); state = oldState; cursor = oldCursor; return tree; };
  function walk(node: any, result: any[] = []): any[] {
    if (Array.isArray(node)) { node.forEach(child => walk(child, result)); return result; }
    if (node == null || typeof node === "boolean") return result;
    if (typeof node === "string" || typeof node === "number") { result.push(node); return result; }
    if (typeof node.type === "function") return walk(mount(node.type, node.props, `${node.type.name}:${node.key ?? ""}`), result);
    result.push(node);
    if (node.type !== "Modal" || node.props.visible) walk(node.props?.children, result);
    return result;
  }
  const render = (snapshot = fixture(), day = "2026-12-19") => walk(mount(module.exports.DailyActivityCard, { snapshot, day, style: { flex: 1 } }, "Card"));
  const by = (tree: any[], label: string) => tree.find(node => node.props?.accessibilityLabel === label || node.props?.title === label);
  return { render, by, openFile, openURL, setActor: (next: any) => { actor = next; }, unmount: () => cleanups.forEach(fn => fn()) };
}
const text = (tree: any[]) => tree.filter(value => typeof value === "string" || typeof value === "number").join(" ");

describe("actual DailyActivityCard interaction", () => {
  it("opens directly from the statistic and shows the same event count without fetching", () => {
    const h = harness(), state = fixture();
    let tree = h.render(state);
    expect(h.by(tree, "عرض إجراءات اليوم").props.accessibilityState.expanded).toBe(false);
    h.by(tree, "عرض إجراءات اليوم").props.onPress();
    tree = h.render(state);
    expect(h.by(tree, "عرض تفاصيل الإجراء event-1")).toBeTruthy();
    expect(text(tree)).toContain("حفظ بيانات الماكينة");
    expect(text(tree)).toContain("أدمن الاختبار");
    expect(h.openFile).not.toHaveBeenCalled();
  });
  it("expands only historical details and allows opening their authorized attachment", async () => {
    const h = harness(), state = fixture();
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    h.by(h.render(state), "عرض تفاصيل الإجراء event-1").props.onPress();
    const tree = h.render(state);
    expect(text(tree)).toContain("الماكينة وقت الإجراء");
    expect(text(tree)).not.toContain("اسم حالي مختلف");
    expect(tree.some(node => node.type === "Image" && node.props.source.uri === state.events[0].signature)).toBe(true);
    await h.by(tree, "فتح المرفق التصميم.pdf").props.onPress();
    expect(h.openFile).toHaveBeenCalledWith("private/operations/1/design.pdf");
    expect(h.openURL).toHaveBeenCalledWith("https://files.example.test/signed-file");
  });
  it("closes on its close action and system request, and can reopen", () => {
    const h = harness(), state = fixture();
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    h.by(h.render(state), "إغلاق إجراءات اليوم").props.onPress();
    expect(h.by(h.render(state), "عرض تفاصيل الإجراء event-1")).toBeUndefined();
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    h.render(state).find(node => node.type === "Modal").props.onRequestClose();
    expect(h.by(h.render(state), "عرض تفاصيل الإجراء event-1")).toBeUndefined();
  });
  it.each(["snapshot", "permissions", "day", "actor", "inactive", "logout"])("hides stale details synchronously on changed %s", change => {
    const h = harness(), state = fixture();
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    h.by(h.render(state), "عرض تفاصيل الإجراء event-1").props.onPress();
    expect(text(h.render(state))).toContain("الماكينة وقت الإجراء");
    let next = state, day = "2026-12-19";
    if (change === "snapshot") next = { ...state, events: [] };
    if (change === "permissions") next = { ...state, permissions: [] };
    if (change === "day") day = "2026-12-20";
    if (change === "actor") h.setActor({ id: 2, role: "user", isActive: 1 });
    if (change === "inactive") h.setActor({ id: 1, role: "admin", isActive: 0 });
    if (change === "logout") h.setActor(null);
    expect(text(h.render(next, day))).not.toContain("الماكينة وقت الإجراء");
  });
  it("does not open a delayed attachment after the dialog is closed", async () => {
    const h = harness(), state = fixture();
    let resolve!: (url: string) => void;
    h.openFile.mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    h.by(h.render(state), "عرض تفاصيل الإجراء event-1").props.onPress();
    const tree = h.render(state);
    const pending = h.by(tree, "فتح المرفق التصميم.pdf").props.onPress();
    h.by(tree, "إغلاق إجراءات اليوم").props.onPress();
    resolve("https://files.example.test/late");
    await pending;
    expect(h.openURL).not.toHaveBeenCalled();
  });
  it("shows a clear empty state and does not mutate the authorized snapshot", () => {
    const h = harness(), state = { ...fixture(), events: [] };
    const before = structuredClone(state);
    h.by(h.render(state), "عرض إجراءات اليوم").props.onPress();
    expect(h.render(state).some(node => node.type === "Empty")).toBe(true);
    expect(state).toEqual(before);
  });
});
