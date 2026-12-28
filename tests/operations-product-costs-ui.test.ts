import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as products from "../shared/operations-products";
import * as composition from "../shared/operations-order-composition";
import * as model from "../shared/operations-model";
import * as commercialResponse from "../shared/operations-commercial-response";
import { operationDepartment } from "../shared/operations-engine";
import { operationsBusinessDate } from "../shared/operations-reports";
import type { OpActor, OpCommand, OpRecord, OpSnapshot } from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T07:00:00.000Z";
const updatedAt = "2026-12-19T08:00:00.000Z";
const warehouse: OpActor = { id: 7, name: "أمين المستودع", role: "user", department: "warehouse", isActive: 1 };
const savedComponents = [{ name: "قطن ممشط", grams: 20, unitPricePerKg: 50 }, { name: "نايلون", grams: 5, unitPricePerKg: 100 }];
function product(data: any = {}, id = "op-1-1"): OpRecord {
  return { id, kind: "product", reference: id.startsWith("legacy-") ? "LEGACY-PRODUCT-45" : "PRODUCT-1", status: "active", version: 3,
    ownerId: 1, assigneeId: null, createdAt: at, updatedAt: at,
    data: { name: "جورب حديث", size: "FREE SIZE", color: "أبيض", colorNumber: "007A", type: "رياضي", barcode: "BC-007",
      yarnComposition: [{ name: "قطن ممشط", percentage: 80 }, { name: "نايلون", percentage: 20 }],
      technicalSpecifications: "قطن ممشط 80% + نايلون 20%", technicalProfile: products.normalizeTechnicalProfile(savedComponents, 2),
      technicalSavedAt: at, technicalSavedBy: 7, ...data } };
}
function snapshot(record = product()): OpSnapshot {
  return { revision: 5, serverTime: at, permissions: ["warehouse"], records: [record], productCatalog: [structuredClone(record)],
    movements: [], events: [], staff: [warehouse] };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// Execute the actual ProductCostsPanel, common hooks, operations-ui fields/buttons and signature pad.
// Only native/auth/session/network boundaries and React's hook dispatcher are isolated; no replacement UI is generated.
function harness(initial = snapshot(), initialActor: OpActor | null = warehouse) {
  let currentSnapshot = structuredClone(initial);
  let actor = initialActor;
  let sessionId = "session-A";
  let tree: any[] = [];
  const hooks = new Map<string, any[]>();
  const cache: Record<string, any> = {};
  let active: any[] = [];
  let cursor = 0;
  let effects: Array<() => void> = [];
  const react = {
    ...React,
    useState(initialValue: any) {
      const list = active, index = cursor++;
      if (!(index in list)) list[index] = typeof initialValue === "function" ? initialValue() : initialValue;
      return [list[index], (next: any) => { list[index] = typeof next === "function" ? next(list[index]) : next; }];
    },
    useRef(initialValue: any) {
      const index = cursor++;
      if (!(index in active)) active[index] = { current: initialValue };
      return active[index];
    },
    useEffect(effect: () => any, deps?: any[]) {
      const list = active, index = cursor++, before = list[index];
      if (!before || !deps || deps.some((value, i) => value !== before.deps?.[i])) {
        list[index] = { deps, cleanup: before?.cleanup };
        effects.push(() => { list[index].cleanup?.(); list[index].cleanup = effect(); });
      }
    },
    useMemo(fn: any, deps?: any[]) {
      const index = cursor++, before = active[index];
      if (!before || !deps || deps.some((value, i) => value !== before.deps?.[i])) active[index] = { deps, value: fn() };
      return active[index].value;
    },
    useCallback(fn: any, deps?: any[]) { return react.useMemo(() => fn, deps); },
  };
  function receipt(command: OpCommand) {
    const base = currentSnapshot.records.find(record => record.id === (command.id ?? command.data.productId)) ?? currentSnapshot.productCatalog!.find(record => record.id === command.data.productId)!;
    const saved: OpRecord = { ...structuredClone(base), id: command.id ?? "op-9-1", reference: command.id ? base.reference : "PRODUCT-9",
      version: command.id ? base.version + 1 : 1, updatedAt,
      data: { ...structuredClone(base.data), technicalProfile: products.normalizeTechnicalProfile(command.data.components, command.data.manufacturingCostPerPair),
        costUpdatedAt: updatedAt, costUpdatedBy: actor!.id, costUpdatedByName: actor!.name, costSignature: command.data.signature } };
    return { record: saved, idempotent: false };
  }
  const run = vi.fn(async (command: OpCommand): Promise<any> => receipt(command));
  const native = Object.fromEntries(["View", "Text", "TextInput", "Pressable", "ScrollView", "Modal", "ActivityIndicator", "Image", "TouchableOpacity"].map(name => [name, name]));
  const dependencies: Record<string, any> = {
    react, "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { ...native, Platform: { OS: "web" }, Linking: { openURL: vi.fn() },
      StyleSheet: { create: (value: any) => value }, PanResponder: { create: (handlers: any) => ({ panHandlers: handlers }) },
      useWindowDimensions: () => ({ width: 1000, height: 800 }) },
    "react-native-svg": { __esModule: true, default: "Svg", Path: "Path" }, "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-document-picker": { getDocumentAsync: vi.fn(async () => ({ canceled: true })) }, "expo-image-picker": {},
    "expo-print": { printAsync: vi.fn() }, "bwip-js": { toSVG: () => "<svg/>" },
    "@/shared/operations-model": model, "@/shared/operations-products": products,
    "@/shared/operations-order-composition": composition,
    "@/shared/operations-engine": { operationDepartment }, "@/shared/operations-reports": { operationsBusinessDate },
    "@/shared/operations-commercial-response": commercialResponse,
    "@/lib/auth-context": { useAuth: () => ({ user: actor, isLoading: false }) },
    "@/lib/local-session": { getLocalSessionId: async () => sessionId },
    "@/lib/operations-client": { openOperationsFile: vi.fn(), uploadOperationsFile: vi.fn() },
    "@/components/localized-text": { Text: "Text", TextInput: "TextInput", useDisplayLanguage: () => "ar" },
    "@/lib/i18n/display-store": { displayText: (value: string) => value, requestDisplayTexts: () => undefined },
    "@/lib/i18n/localized-print": { localizePrintHtml: async (html: string) => html },
    "@/lib/language-context": { useLanguage: () => ({ language: "ar", isRtl: true, toggleLanguage: vi.fn() }) },
  };
  function load(file: string): any {
    if (cache[file]) return cache[file];
    const module = { exports: {} as any }; cache[file] = module.exports;
    const code = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    runInNewContext(code, { module, exports: module.exports, console, Error, setTimeout, clearTimeout,
      requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined,
      require: (name: string) => {
        if (name in dependencies) return dependencies[name];
        if (name === "./common") return load("components/operations-commercial/common.tsx");
        if (name === "../operations-ui") return load("components/operations-ui.tsx");
        if (name === "./signature-pad") return load("components/signature-pad.tsx");
        throw new Error(`Unexpected dependency ${name}`);
      } });
    return module.exports;
  }
  function render() {
    const nodes: any[] = [], visited = new Set<string>(); effects = [];
    const visit = (node: any, path: string) => React.Children.forEach(node, (child, index) => {
      if (child == null || typeof child === "boolean") return;
      if (!React.isValidElement<any>(child)) { nodes.push(child); return; }
      const key = `${path}/${child.key ?? index}`; nodes.push(child);
      if (typeof child.type === "function") {
        visited.add(key); active = hooks.get(key) ?? []; hooks.set(key, active); cursor = 0;
        visit((child.type as any)(child.props), `${key}/component`);
      } else if (child.type !== "Modal" || child.props.visible) visit(child.props.children, key);
    });
    visit(React.createElement(load("components/operations-commercial/product-costs.tsx").ProductCostsPanel,
      { snapshot: currentSnapshot, run, busy: false }), "root");
    for (const [key, values] of hooks) if (!visited.has(key)) { values.forEach(value => value?.cleanup?.()); hooks.delete(key); }
    effects.forEach(effect => effect()); tree = nodes; return tree;
  }
  const component = (name: string) => tree.find(node => typeof node.type === "function" && node.type.name === name);
  const find = (label: string) => tree.find(node => node.type === "Pressable" && node.props.accessibilityLabel === label);
  const field = (label: string) => tree.find(node => node.type === "TextInput" && node.props.accessibilityLabel === label);
  const text = () => tree.filter(node => typeof node === "string" || typeof node === "number").join(" ").replace(/\s+/g, " ");
  async function press(label: string) {
    const node = find(label); expect(node, label).toBeDefined(); expect(node.props.disabled, label).not.toBe(true);
    await node.props.onPress(); render();
  }
  function value(label: string, next: string) { const node = field(label); expect(node, label).toBeDefined(); node.props.onChangeText(next); render(); }
  async function open() { await press(`فتح المنتج ${currentSnapshot.productCatalog?.[0]?.reference ?? currentSnapshot.records[0].reference}`); }
  async function edit() { await open(); await press("تعديل تكلفة المنتج"); }
  function review() {
    const checkbox = tree.find(node => node.props?.accessibilityRole === "checkbox");
    expect(checkbox.props.disabled).not.toBe(true); checkbox.props.onPress(); render();
  }
  async function sign() {
    await press("رسم التوقيع");
    tree.find(node => node.type === "View" && node.props.onPanResponderGrant).props.onPanResponderGrant({ nativeEvent: { locationX: 10, locationY: 10 } }); render();
    tree.find(node => node.type === "View" && node.props.onPanResponderMove).props.onPanResponderMove({ nativeEvent: { locationX: 40, locationY: 25 } }); render();
    tree.find(node => node.type === "TouchableOpacity" && React.Children.toArray(node.props.children).some((child: any) => child.props?.children === "اعتماد التوقيع")).props.onPress(); render();
    expect(component("Signature").props.value).toContain("data:image/svg+xml");
  }
  render();
  return { render, find, field, component, text, press, value, open, edit, review, sign, run, receipt,
    async flush() { await tick(); render(); },
    snapshot(next: OpSnapshot) { currentSnapshot = next; render(); },
    actor(next: OpActor | null) { actor = next; render(); },
    session(next: string) { sessionId = next; actor = actor ? { ...actor } : null; render(); },
    get records() { return currentSnapshot; }, get tree() { return tree; } };
}

const total = (value: number) => value.toLocaleString("ar-SA", { maximumFractionDigits: 4 });
const confirm = "تأكيد حفظ تكلفة المنتج";

describe("actual product costs panel", () => {
  it("uses approved catalog/products once, including zero stock and order-defined products, without inventing identities from invoices or stock", async () => {
    const record = product(); const state = snapshot(record);
    state.records.push({ ...product({ name: "مخزون ليس منتجًا" }, "stock-only"), kind: "stock_entry" }, { ...product({ name: "فاتورة ليست منتجًا" }, "invoice-only"), kind: "invoice" });
    const h = harness(state); await h.flush();
    expect(h.tree.filter(node => node.type === "Pressable" && node.props.accessibilityLabel === "فتح المنتج PRODUCT-1")).toHaveLength(1);
    expect(h.text()).not.toContain("مخزون ليس منتجًا"); expect(h.text()).not.toContain("فاتورة ليست منتجًا");
    expect(h.run).not.toHaveBeenCalled();
    await h.open(); expect(h.text()).toContain("007A"); expect(h.text()).toContain("رياضي"); expect(h.text()).toContain("قطن ممشط 80%");
    expect(h.text()).toContain(`وزن الزوج: ${total(25)} جرام`);
    expect(h.text()).toContain(`تكلفة الزوج: ${total(3.5)} ريال`); expect(h.text()).toContain(`تكلفة الدرزن (12 زوجًا): ${total(42)} ريال`);
  });

  it.each(["جورب حديث", "FREE SIZE", "أبيض", "007A", "BC-007"])("searches the actual catalog by %s", value => {
    const h = harness(); h.value("بحث الاسم / المقاس / اللون / رقمه / الباركود", value); expect(h.find("فتح المنتج PRODUCT-1")).toBeDefined();
    h.value("بحث الاسم / المقاس / اللون / رقمه / الباركود", "لا يوجد"); expect(h.find("فتح المنتج PRODUCT-1")).toBeUndefined();
  });

  it("shows missing prices as uncalculated and accepts explicit zero without making empty inputs zero", async () => {
    const h = harness(snapshot(product({ technicalProfile: products.normalizeTechnicalProfile([{ ...savedComponents[0], unitPricePerKg: null }, savedComponents[1]], null) })));
    await h.flush(); await h.edit();
    expect(h.field("سعر كيلو قطن ممشط (ريال)").props.value).toBe("");
    expect(h.field("تكلفة التصنيع للزوج (ريال)").props.value).toBe("");
    expect(h.text()).toContain("تكلفة الزوج: غير محسوب");
    h.value("سعر كيلو قطن ممشط (ريال)", "0"); h.value("سعر كيلو نايلون (ريال)", "0"); h.value("تكلفة التصنيع للزوج (ريال)", "0");
    expect(h.text()).toContain(`تكلفة الزوج: ${total(0)} ريال`);
    h.review(); await h.sign(); await h.press(confirm);
    expect(h.run.mock.calls[0][0]).toMatchObject({ action: "product.cost", id: "op-1-1", version: 3,
      data: { components: [{ name: "قطن ممشط", grams: 20, unitPricePerKg: 0 }, { name: "نايلون", grams: 5, unitPricePerKg: 0 }], manufacturingCostPerPair: 0 } });
    expect(h.text()).toContain("تم الحفظ");
  });

  it("saves missing prices as null with a signed incomplete cost rather than fabricated zero", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.value("سعر كيلو نايلون (ريال)", "");
    expect(h.text()).toContain("تكلفة الزوج: غير محسوب"); h.review(); await h.sign(); await h.press(confirm);
    expect(h.run.mock.calls[0][0].data.components[1].unitPricePerKg).toBeNull();
  });

  it("never permits free yarn or inferred weights when composition and observations are missing", async () => {
    const h = harness(snapshot(product({ yarnComposition: undefined, technicalProfile: undefined, technicalSpecifications: undefined })));
    await h.flush(); await h.edit();
    expect(h.text()).toContain("لا توجد تركيبة أو أوزان مسجلة"); expect(h.text()).toContain("وزن الزوج: غير مسجل");
    expect(h.component("Signature")).toBeUndefined(); expect(h.find(confirm).props.disabled).toBe(true);
    expect(h.tree.some(node => /إضافة.*خيط/.test(node.props?.accessibilityLabel ?? ""))).toBe(false); expect(h.run).not.toHaveBeenCalled();
  });

  it("requires explicitly positive weights for every composition yarn, then computes only from entered grams", async () => {
    const h = harness(snapshot(product({ technicalProfile: undefined, technicalSavedAt: undefined })));
    await h.flush(); await h.edit();
    expect(h.field("وزن قطن ممشط للزوج (جرام)").props.value).toBe(""); expect(h.field("وزن نايلون للزوج (جرام)").props.value).toBe("");
    h.value("وزن قطن ممشط للزوج (جرام)", "0"); expect(h.find(confirm).props.disabled).toBe(true);
    h.value("وزن قطن ممشط للزوج (جرام)", "18"); h.value("وزن نايلون للزوج (جرام)", "6");
    h.value("سعر كيلو قطن ممشط (ريال)", "100"); h.value("سعر كيلو نايلون (ريال)", "50"); h.value("تكلفة التصنيع للزوج (ريال)", "2");
    expect(h.text()).toContain(`وزن الزوج: ${total(24)} جرام`); expect(h.text()).toContain(`تكلفة الزوج: ${total(4.1)} ريال`);
    h.review(); await h.sign(); await h.press(confirm);
    expect(h.run.mock.calls[0][0].data.components.map((row: any) => row.grams)).toEqual([18, 6]);
  });

  it("keeps compatible saved weights read-only and invalidates the review and drawn signature on any price/manufacturing change", async () => {
    const h = harness(); await h.flush(); await h.edit();
    expect(h.field("وزن قطن ممشط للزوج (جرام)")).toBeUndefined(); expect(h.text()).toContain("للقراءة فقط");
    h.review(); await h.sign(); const oldSignature = h.component("Signature");
    h.value("سعر كيلو قطن ممشط (ريال)", "75");
    expect(h.component("Signature")).toBeUndefined(); expect(h.find(confirm).props.disabled).toBe(true);
    oldSignature.props.onChange("stale-signature"); h.render(); expect(h.find(confirm).props.disabled).toBe(true);
    h.review(); await h.sign(); h.value("تكلفة التصنيع للزوج (ريال)", "3"); expect(h.component("Signature")).toBeUndefined();
    expect(h.run).not.toHaveBeenCalled();
  });

  it("blocks review on changed product version/data and does not revive an old signature after a stale snapshot returns", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    const before = structuredClone(h.records); const next = structuredClone(before); next.records[0].version++;
    h.snapshot(next); expect(h.text()).toContain("تغيرت نسخة المنتج"); expect(h.component("Signature")).toBeUndefined(); expect(h.find(confirm).props.disabled).toBe(true);
    h.snapshot(before); expect(h.find(confirm).props.disabled).toBe(true); expect(h.run).not.toHaveBeenCalled();
  });

  it("keys drafts by user/session so A → B → A never carries review or signature", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    h.actor({ ...warehouse, id: 8, name: "مستخدم آخر" }); await h.flush(); expect(h.find(confirm)).toBeUndefined();
    h.actor(warehouse); await h.flush(); await h.edit(); expect(h.component("Signature")).toBeUndefined(); expect(h.find(confirm).props.disabled).toBe(true);
    h.review(); await h.sign(); h.session("session-B"); await h.flush(); expect(h.find(confirm)).toBeUndefined();
  });

  it.each([
    ["seller", { ...warehouse, department: "sales" }, ["warehouse", "sales"]],
    ["warehouse:false", { ...warehouse, toolPermissions: { warehouse: false } }, ["warehouse"]],
    ["missing warehouse snapshot permission", warehouse, ["sales"]],
    ["admin explicit denial", { ...warehouse, role: "admin", toolPermissions: JSON.stringify({ warehouse: false }) }, ["warehouse"]],
  ] as const)("denies cost writing for %s", (_label, actor, permissions) => {
    const state = snapshot(); state.permissions = [...permissions] as any;
    const h = harness(state, actor); expect(h.text()).toContain("للمستودع المخوّل فقط"); expect(h.find("فتح المنتج PRODUCT-1")).toBeUndefined(); expect(h.run).not.toHaveBeenCalled();
  });

  it("uses data.productId/productVersion without a command id for an unmaterialized legacy product and suppresses duplicates", async () => {
    const record = product({ legacyProductId: 45 }, "legacy-product-45"); const state = snapshot(record); state.records = [];
    const h = harness(state); await h.flush(); await h.edit(); h.review(); await h.sign(); await h.press(confirm);
    expect(h.run.mock.calls[0][0]).toMatchObject({ action: "product.cost", data: { productId: "legacy-product-45", productVersion: 3 } });
    expect(h.run.mock.calls[0][0]).not.toHaveProperty("id"); expect(h.run.mock.calls[0][0]).not.toHaveProperty("version"); expect(h.text()).toContain("تم الحفظ");
    const real = product({ legacyProductId: 45 }, "op-9-1"); real.reference = "PRODUCT-9";
    const second = snapshot(real); second.productCatalog = [record, real]; const noDuplicate = harness(second);
    expect(noDuplicate.find("فتح المنتج LEGACY-PRODUCT-45")).toBeUndefined(); expect(noDuplicate.find("فتح المنتج PRODUCT-9")).toBeDefined();
  });

  it.each(["missing", "wrong-signature", "wrong-profile", "wrong-actor", "wrong-kind"])("keeps signed draft open for %s response without false success", async mode => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    h.run.mockImplementation(async command => {
      if (mode === "missing") return {};
      const result = h.receipt(command);
      if (mode === "wrong-signature") result.record.data.costSignature = "other";
      if (mode === "wrong-profile") result.record.data.technicalProfile.totalCostPerPair = 999;
      if (mode === "wrong-actor") result.record.data.costUpdatedBy = 88;
      if (mode === "wrong-kind") result.record.kind = "invoice";
      return result;
    });
    await h.press(confirm); expect(h.component("Signature").props.value).toContain("data:image/svg+xml");
    expect(h.text()).toContain("احتُفظ بالبيانات والتوقيع"); expect(h.text()).not.toContain("تم الحفظ");
  });

  it("ignores a late successful receipt after account replacement and does not clear the new editor", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    let resolve!: (result: any) => void;
    h.run.mockImplementation(command => new Promise(done => { resolve = () => done(h.receipt(command)); }));
    const pending = h.find(confirm).props.onPress(); await tick();
    h.actor({ ...warehouse, id: 8 }); await h.flush(); await h.edit();
    h.value("تكلفة التصنيع للزوج (ريال)", "9"); h.review(); await h.sign();
    resolve({}); await pending; h.render();
    expect(h.field("تكلفة التصنيع للزوج (ريال)").props.value).toBe("9"); expect(h.component("Signature").props.value).toContain("data:image/svg+xml"); expect(h.text()).not.toContain("تم الحفظ");
  });

  it("shows only exact compatible authorized source batch/order, preserving observed weights rather than old incompatible production", async () => {
    const record = product({ technicalSignature: "production-signature" }); const state = snapshot(record);
    const order: OpRecord = { ...product({ ...record.data, productId: record.id }, "order-1"), kind: "production_order", reference: "ORDER-1" };
    const batch: OpRecord = { ...product({ ...record.data, productId: record.id, orderId: order.id, endedAt: at, signature: "production-signature" }, "batch-1"), kind: "batch", status: "finished", reference: "BATCH-1" };
    state.records.push(order, batch);
    const h = harness(state); await h.flush(); await h.open(); expect(h.text()).toContain("دفعة BATCH-1 ← أمر ORDER-1");
    const restricted = snapshot(record); h.snapshot(restricted); expect(h.text()).not.toContain("BATCH-1"); expect(h.text()).not.toContain("ORDER-1");
  });

  it("does not expose incompatible technical weights or allow their silent replacement", async () => {
    const h = harness(snapshot(product({ yarnComposition: [{ name: "بامبو", percentage: 100 }] })));
    await h.flush(); await h.edit(); expect(h.text()).toContain("الملف الفني المحفوظ لا يطابق التركيبة الحالية"); expect(h.find(confirm).props.disabled).toBe(true); expect(h.text()).toContain("وزن الزوج: غير مسجل");
  });

  it("preserves historical zero-weight extras without requiring a fictitious price or changing grams", async () => {
    const saved = [...savedComponents, { name: "بامبو", grams: 0, unitPricePerKg: null }];
    const h = harness(snapshot(product({ technicalProfile: products.normalizeTechnicalProfile(saved, 2) })));
    await h.flush(); await h.edit(); expect(h.field("وزن بامبو للزوج (جرام)")).toBeUndefined();
    expect(h.text()).toContain(`تكلفة الزوج: ${total(3.5)} ريال`); h.review(); await h.sign(); await h.press(confirm);
    expect(h.run.mock.calls[0][0].data.components[2]).toEqual({ name: "بامبو", grams: 0, unitPricePerKg: null });
    expect(h.text()).toContain("تم الحفظ");
  });

  it("routes partially saved technical weights back to the production order rather than appending forbidden yarns", async () => {
    const h = harness(snapshot(product({ technicalProfile: products.normalizeTechnicalProfile([savedComponents[0]], 2) })));
    await h.flush(); await h.edit(); expect(h.text()).toContain("الأوزان الفنية المحفوظة لا تغطي كل خيوط التركيبة");
    expect(h.field("وزن نايلون للزوج (جرام)")).toBeUndefined(); expect(h.find(confirm).props.disabled).toBe(true);
  });

  it("invalidates a signed review even when record data changes without a version bump", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    const next = structuredClone(h.records); next.records[0].data.technicalProfile.components[0].unitPricePerKg = 200;
    h.snapshot(next); expect(h.find(confirm).props.disabled).toBe(true); expect(h.component("Signature")).toBeUndefined();
  });

  it("prefers actual product records over stale catalog copies and honors tombstones", () => {
    const state = snapshot(); state.records[0].data.name = "الملف الأحدث"; state.records[0].version++;
    const h = harness(state); expect(h.text()).toContain("الملف الأحدث"); expect(h.text()).not.toContain("جورب حديث");
    const deleted = structuredClone(state); deleted.records[0].status = "deleted"; h.snapshot(deleted);
    expect(h.find("فتح المنتج PRODUCT-1")).toBeUndefined();
  });

  it("includes a product defined by an order from product records when catalog is absent, without any write", () => {
    const state = snapshot(); state.productCatalog = undefined;
    const h = harness(state); expect(h.find("فتح المنتج PRODUCT-1")).toBeDefined(); expect(h.run).not.toHaveBeenCalled();
  });

  it("grants an explicitly warehouse-authorized administrator signed cost access", async () => {
    const h = harness(snapshot(), { ...warehouse, role: "admin", department: null }); await h.flush(); await h.edit();
    h.review(); await h.sign(); await h.press(confirm); expect(h.run).toHaveBeenCalledOnce(); expect(h.text()).toContain("تم الحفظ");
  });

  it("does not revive a confirmation after warehouse snapshot permission is revoked during the request", async () => {
    const h = harness(); await h.flush(); await h.edit(); h.review(); await h.sign();
    let finish!: () => void;
    h.run.mockImplementation(command => new Promise(done => { const receipt = h.receipt(command); finish = () => done(receipt); }));
    const pending = h.find(confirm).props.onPress(); await tick();
    const denied = structuredClone(h.records); denied.permissions = ["sales"]; h.snapshot(denied);
    finish(); await pending; h.render(); expect(h.text()).not.toContain("تم الحفظ"); expect(h.find(confirm)).toBeUndefined();
  });
});
