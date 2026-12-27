import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as input from "../shared/operations-order-input";
import * as composition from "../shared/operations-order-composition";
import * as commercialReports from "../shared/operations-commercial-reports";
import * as commercialResponse from "../shared/operations-commercial-response";
import * as products from "../shared/operations-products";
import * as orderApproval from "../shared/operations-order-approval";
import * as goals from "../shared/operations-goals";
import type { OpActor, OpCommand, OpRecord, OpSnapshot } from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T12:00:00.000Z";
const seller: OpActor = { id: 3, name: "البائع", role: "user", department: "sales", isActive: 1 };
const warehouse: OpActor = { id: 4, name: "المستودع", role: "user", department: "warehouse", isActive: 1 };
const service: OpActor = { id: 5, name: "خدمة العملاء", role: "user", department: "customer_service", isActive: 1 };
const manager: OpActor = { id: 6, name: "مدير التسويق", role: "manager", department: "sales", isActive: 1 };
const image = { key: "private/operations/3/receipt.jpg", name: "receipt.jpg", mime: "image/jpeg", size: 50 };
const pdf = { ...image, key: "private/operations/3/invoice.pdf", name: "invoice.pdf", mime: "application/pdf" };
const customer = record("customer", "customer-master", { name: "عميل الدليل", phone: "0500000000", responsible: "خالد" }, "active");
function record(kind: OpRecord["kind"], id: string, data: Record<string, any> = {}, status = "draft"): OpRecord {
  return { id, kind, reference: id.toUpperCase(), ownerId: seller.id, assigneeId: null, status, version: 2, createdAt: at, updatedAt: at, data };
}
const variant = { name: "جوارب رياضية", size: "M", color: "أبيض", colorNumber: "01", barcode: "SC-01", grade: "first" as const, pairs: 36 };
function sale(status = "draft") { return record("sales_order", "sale-1", { commercialWorkflowVersion: 2, customerId: customer.id, customer: customer.data, lines: [{ ...variant, pairs: 48, deliveredPairs: 0 }] }, status); }
function snapshot(records: OpRecord[] = [], extra: Partial<OpSnapshot> = {}): OpSnapshot {
  return { revision: 1, records, movements: [], events: [], permissions: ["sales", "planning", "returns", "warehouse"], staff: [seller, manager, service, warehouse], customerCatalog: [customer], productCatalog: [], serverTime: at, ...extra };
}
const codeCache = new Map<string, string>();
/** Render the actual commercial component tree; only RN widgets/file/auth boundaries are inert. */
function harness(actor: OpActor = seller) {
  const hooks = new Map<string, any[]>();
  const cache: Record<string, any> = {};
  let current: any[] = [], cursor = 0, effects: (() => void)[] = [];
  let session: string | null = null;
  const report = vi.fn();
  const openFile = vi.fn(async () => "https://private.example/authorized");
  const same = (a: any[] | undefined, b: any[] | undefined) => !!a && !!b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    ...React,
    useState(initial: any) { const list = current, index = cursor++; if (!(index in list)) list[index] = typeof initial === "function" ? initial() : initial; return [list[index], (next: any) => { list[index] = typeof next === "function" ? next(list[index]) : next; }]; },
    useRef(initial: any) { const index = cursor++; if (!(index in current)) current[index] = { current: initial }; return current[index]; },
    useMemo(work: () => any, deps: any[]) { const index = cursor++; if (!current[index] || !same(current[index].deps, deps)) current[index] = { deps, value: work() }; return current[index].value; },
    useEffect(work: () => any, deps?: any[]) { const list = current, index = cursor++; if (!list[index] || !same(list[index].deps, deps)) { const previous = list[index]; list[index] = { deps, effect: true }; effects.push(() => { previous?.cleanup?.(); list[index].cleanup = work(); }); } },
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { ...Object.fromEntries(["Text", "View", "Modal", "ScrollView", "Pressable", "Image", "TextInput"].map(name => [name, name])), Linking: { openURL: vi.fn() }, StyleSheet: { create: (value: any) => value } },
    "@/components/localized-text": { Text: "Text", TextInput: "TextInput", useDisplayLanguage: () => "ar" },
    "@/lib/i18n/display-store": { displayText: (value: string) => value, requestDisplayTexts: () => undefined },
    "@/lib/auth-context": { useAuth: () => ({ user: actor, isLoading: false }) },
    "@/lib/local-session": { getLocalSessionId: async () => session },
    "@/lib/operations-client": { openOperationsFile: openFile },
    "@/shared/operations-model": model,
    "@/shared/operations-order-input": input,
    "@/shared/operations-order-composition": composition,
    "@/shared/operations-products": products,
    "../../shared/operations-products": products,
    "@/shared/operations-commercial-response": commercialResponse,
    "@/shared/operations-order-approval": orderApproval,
    "@/shared/operations-goals": goals,
    "../operations-production/order-composition": { OrderComposition: "OrderComposition" },
    "@/shared/operations-commercial-reports": commercialReports,
    "@/shared/operations-engine": { operationDepartment: (person: OpActor) => person.department || "" },
    "@/shared/operations-reports": { operationsBusinessDate: (value: string) => value?.slice(0, 10) || "" },
    "../operations-ui": { ...Object.fromEntries(["Attachments", "Button", "Card", "Empty", "Field", "Notice", "Row", "Select", "Signature", "Quantity"].map(name => [name, name])), printRecords: vi.fn() },
    "../date-field": { DateField: "DateField" }, "../time-field": { TimeField: "TimeField" },
    "./warehouse-stock": { WarehouseStockPanel: () => React.createElement("WarehouseStockPanel"), CustomerImportPanel: () => React.createElement("CustomerImportPanel") },
    "./commercial-reports": { CommercialReportsPanel: (props: any) => { report(props); return React.createElement("CommercialReportsPanel"); } },
  };
  function load(name: string): any {
    if (cache[name]) return cache[name];
    let code = codeCache.get(name);
    if (!code) { code = ts.transpileModule(readFileSync(new URL(`../components/operations-commercial/${name}.tsx`, import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText; codeCache.set(name, code); }
    const exports: Record<string, any> = {}; cache[name] = exports;
    runInNewContext(code, { exports, Error, Date, require: (dependency: string) => { if (dependency in deps) return deps[dependency]; if (dependency.startsWith("./")) return load(dependency.slice(2)); throw new Error(`Unexpected dependency ${dependency}`); } });
    return exports;
  }
  function render(Component: any, props: any) {
    const elements: React.ReactElement<any>[] = [], visited = new Set<string>(); effects = [];
    const visit = (node: any, path: string) => React.Children.forEach(node, (child, index) => {
      if (!React.isValidElement<any>(child)) return;
      const key = `${path}/${child.key ?? index}`;
      if (typeof child.type === "function") { visited.add(key); current = hooks.get(key) ?? []; hooks.set(key, current); cursor = 0; visit((child.type as any)(child.props), `${key}/component`); }
      else { elements.push(child); visit(child.props.children, key); }
    });
    visit(React.createElement(Component, props), "root");
    for (const key of hooks.keys()) if (!visited.has(key)) { for (const hook of hooks.get(key)!) if (hook?.effect) hook.cleanup?.(); hooks.delete(key); }
    effects.forEach(effect => effect());
    return elements;
  }
  return { load, render, report, openFile, printed: deps["../operations-ui"].printRecords, setActor: (value: OpActor) => { actor = value; }, setSession: (value: string | null) => { session = value; } };
}
function find(elements: React.ReactElement<any>[], type: string, label?: string, index = 0) {
  const matches = elements.filter(element => element.type === type && (!label || element.props.label === label || element.props.title === label));
  expect(matches[index], `${type} ${label || ""}`).toBeDefined(); return matches[index]!;
}
function text(elements: React.ReactElement<any>[]) {
  const flatten = (node: any): string => React.Children.toArray(node).map(child => React.isValidElement<any>(child) ? flatten((child as React.ReactElement<any>).props.children) : String(child)).join("");
  return elements.map(element => element.props.text || (element.type === "Text" ? flatten(element.props.children) : "")).join("\n");
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture(module: string, name: string, props: Record<string, any> = {}, actor = seller) {
  const ui = harness(actor);
  const run = vi.fn(async (command: OpCommand): Promise<any> => {
    const base = props.record;
    const kind = command.action === "invoice.save" ? "invoice" : command.action === "collection.save" ? "collection" : command.action === "customer.save" ? "customer" : "sales_order";
    const saved = record(kind, base?.id || "confirmed-1", { ...base?.data, ...command.data, ...(command.action === "sales.save" ? { lines: command.data.lines.map((line: any) => ({ ...line, barcode: "SC-SAVED" })) } : {}) }, command.action === "invoice.save" ? "issued" : "draft");
    saved.version = (base?.version || 0) + 1;
    return { record: saved, idempotent: false };
  });
  const close = vi.fn();
  const properties: Record<string, any> = { snapshot: snapshot(), variants: [variant], onClose: close, ...props };
  function Wrapper() { const commands = ui.load("common").useCommands(run, false); return React.createElement(React.Fragment, {}, React.createElement(ui.load(module)[name], { ...properties, commands }), React.createElement(ui.load("common").CommandConfirmation, { commands })); }
  const render = () => ui.render(Wrapper, {});
  const change = (type: string, label: string | undefined, value: any, index = 0) => find(render(), type, label, index).props.onChange(value);
  const press = async (title: string) => { await find(render(), "Button", title).props.onPress(); await settle(); };
  return { ...ui, props: properties, run, close, render, change, press };
}
function fillOrder(ui: ReturnType<typeof fixture>) {
  ui.change("Select", "العميل من الدليل المعتمد", customer.id);
  ui.change("Field", "اسم المنتج — اكتب أو اختر (حرفان فأكثر)", "منتج يدوي");
  ui.change("Select", "المقاس", "M"); ui.change("Field", "اسم اللون", "أبيض"); ui.change("Field", "رقم اللون", "001"); ui.change("Quantity", "كمية الطلب — درزن / زوج", 25);
}
function fillInvoice(ui: ReturnType<typeof fixture>) {
  ui.change("Select", "العميل من الدليل المعتمد", customer.id); ui.change("Field", "رقم الفاتورة الفعلية", "INV-1"); ui.change("Field", "تاريخ الفاتورة الفعلية", "2026-12-19"); ui.change("Field", "قيمة الفاتورة (ريال)", "250"); ui.change("Quantity", "الكمية المفوترة — درزن / زوج", 13);
}

describe("actual commercial request editor and authoritative catalogs", () => {
  it("has one name combobox, ranks all results from two letters, shares sizes and keeps barcode read-only", () => {
    const ui = fixture("order-form", "OrderForm", { variants: Array.from({ length: 125 }, (_, index) => ({ ...variant, name: `جوارب ${index}`, barcode: `SC-${index}` })) });
    expect(ui.render().filter(element => element.type === "Field" && /اسم المنتج|بحث.*مخزون/.test(element.props.label))).toHaveLength(1);
    ui.change("Field", "اسم المنتج — اكتب أو اختر (حرفان فأكثر)", "ج");
    expect(ui.render().filter(element => element.type === "Button" && element.props.title.startsWith("جوارب"))).toHaveLength(0);
    ui.change("Field", "اسم المنتج — اكتب أو اختر (حرفان فأكثر)", "جو");
    expect(ui.render().filter(element => element.type === "Button" && element.props.title.startsWith("جوارب"))).toHaveLength(125);
    expect(find(ui.render(), "Select", "المقاس").props.options.slice(1).map((option: any) => option.value)).toEqual([...input.ORDER_SIZE_OPTIONS]);
    expect(find(ui.render(), "TextInput").props.editable).toBe(false);
    expect(ui.render().some(element => element.props.title === "إضافة منتج")).toBe(false);
    expect(ui.load("order-form").rankedVariants([{ ...variant, name: "جوارب كثيرة" }, { ...variant, name: "جوارب" }, { ...variant, name: "صوف جوارب" }], "جوارب").map((row: any) => row.name)).toEqual(["جوارب", "جوارب كثيرة", "صوف جوارب"]);
  });
  it("uses only snapshot customerCatalog, excludes review drafts and offers no seller free customer creation", () => {
    const ui = fixture("order-form", "OrderForm", { snapshot: snapshot([sale()], { customerCatalog: [customer, { ...customer, id: "review", status: "needs_review" }] }) });
    const options = find(ui.render(), "Select", "العميل من الدليل المعتمد").props.options;
    expect(options.map((option: any) => option.value)).toEqual(["", customer.id]);
    expect(ui.render().some(element => element.type === "Field" && /اسم العميل|هاتف العميل/.test(element.props.label))).toBe(false);
    const empty = fixture("order-form", "OrderForm", { snapshot: snapshot([sale()], { customerCatalog: undefined }) });
    expect(find(empty.render(), "Select", "العميل من الدليل المعتمد").props.options).toHaveLength(1);
  });
  it("keeps multiple request lines, submits customerId without a manual barcode or mandatory photo and signs last", async () => {
    const ui = fixture("order-form", "OrderForm"); fillOrder(ui);
    ui.change("Signature", undefined, "signed");
    ui.change("Field", "رقم اللون", "002"); expect(find(ui.render(), "Signature").props.value).toBe("");
    await ui.press("حفظ الطلب"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "signed-again"); await ui.press("حفظ الطلب");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "sales.save", data: { customerId: customer.id, attachments: [], signature: "signed-again", lines: [{ colorNumber: "002", pairs: 25 }] } });
    expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("customer"); expect(ui.run.mock.calls[0][0].data.lines[0]).not.toHaveProperty("barcode");
    expect(ui.close).toHaveBeenCalledOnce(); expect(text(ui.render())).toContain("تم الحفظ");
    await ui.press("إضافة بند للطلب"); expect(ui.render().filter(element => element.type === "Quantity")).toHaveLength(2);
  });
  it.each([{}, { record: sale() }, undefined])("retains signed inputs without success for incomplete response %j", async result => {
    const ui = fixture("order-form", "OrderForm"); fillOrder(ui); ui.change("Signature", undefined, "signed"); ui.run.mockResolvedValueOnce(result); await ui.press("حفظ الطلب");
    expect(ui.close).not.toHaveBeenCalled(); expect(find(ui.render(), "Signature").props.value).toBe("signed"); expect(ui.render().some(element => element.type === "Modal")).toBe(false); expect(text(ui.render())).toContain("تعذر تأكيد");
  });
  it("merges zero catalog variants with actual signed stock movements and correction out", () => {
    const ui = harness(); const product = record("product", "p", { ...variant }, "active");
    const rows = ui.load("common").stockVariants(snapshot([], { productCatalog: [product], movements: [{ ...variant, id: "in", type: "in", pairs: 24 }, { ...variant, id: "sale", type: "sale", pairs: 12 }, { ...variant, id: "out", type: "correction_out", pairs: 1 }] as any }));
    expect(rows).toHaveLength(1); expect(rows[0].pairs).toBe(11);
    expect(ui.load("common").stockVariants(snapshot([], { productCatalog: [product] }))[0].pairs).toBe(0);
  });
});

describe("actual customer master and private evidence", () => {
  it("denies seller creation and allows complete required data + four groups for service/warehouse/admin", async () => {
    const denied = fixture("customer-directory", "CustomerMasterForm"); expect(denied.render().some(element => element.props.title === "حفظ وتفعيل العميل")).toBe(false);
    for (const actor of [service, warehouse, { ...seller, role: "admin" }]) {
      const ui = fixture("customer-directory", "CustomerMasterForm", {}, actor);
      for (const field of ui.render().filter(element => element.type === "Field" && !element.props.label.includes("اختياري"))) ui.change("Field", field.props.label, "بيانات مكتملة");
      ui.change("Signature", undefined, "signed"); await ui.press("حفظ وتفعيل العميل"); expect(ui.run).not.toHaveBeenCalled();
      for (let index = 0; index < 4; index++) ui.change("Attachments", undefined, [image], index);
      expect(find(ui.render(), "Signature").props.value).toBe(""); ui.change("Signature", undefined, "signed-last"); await ui.press("حفظ وتفعيل العميل");
      expect(ui.run.mock.calls[0][0].data.documents).toEqual({ commercialRegistration: [image], taxNumber: [image], nationalAddress: [image], shopLicense: [image] });
    }
  });
  it("completes needs_review with original id/version and exposes customer import only to service", async () => {
    const review = { ...customer, status: "needs_review", data: { ...customer.data, commercialRegistration: "CR", taxNumber: "TAX", nationalAddress: "ADDR", shopLicense: "LICENSE", documents: Object.fromEntries(["commercialRegistration", "taxNumber", "nationalAddress", "shopLicense"].map(key => [key, [image]])) } };
    const ui = fixture("customer-directory", "CustomerMasterForm", { record: review }, service); ui.change("Signature", undefined, "signed"); await ui.press("حفظ وتفعيل العميل");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ id: review.id, version: review.version, action: "customer.save" });
    const directory = fixture("customer-directory", "CustomerDirectory", { run: vi.fn(), busy: false }, service); expect(directory.render().some(element => element.type === "CustomerImportPanel")).toBe(true);
    const sellerDirectory = fixture("customer-directory", "CustomerDirectory", { run: vi.fn(), busy: false }); expect(sellerDirectory.render().some(element => element.type === "CustomerImportPanel")).toBe(false);
  });
  it("opens authoritative private documents read-only and never trusts a public URL", async () => {
    const ui = fixture("common", "SavedDocuments", { files: [image, pdf, { key: "https://untrusted/a.jpg", name: "untrusted" }] });
    expect(ui.render().some(element => element.props.title === "untrusted")).toBe(false); expect(ui.render().some(element => element.props.title === "إزالة من الطلب")).toBe(false);
    await ui.press(image.name); expect(ui.openFile).toHaveBeenCalledWith(image.key); expect(ui.render().some(element => element.type === "Image")).toBe(true);
  });
});

describe("actual manager provenance, owner forwarding, filing and warehouse dispatch", () => {
  it("decides only after final signature, invalidates reason changes and returns approval to owner", async () => {
    const current = sale("sent"); const ui = fixture("order-actions", "MarketingDecision", { record: current }, manager);
    await ui.press("تعميد وإعادة لصاحب الطلب"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "signed"); const approved = { ...current, version: 3, status: "approved_returned", data: { ...current.data, approvedAt: at, approvedBy: manager.id, approvalSignature: "signed" } }; ui.run.mockResolvedValueOnce({ record: approved, idempotent: false });
    await ui.press("تأكيد تعميد الطلب"); expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "sales.approve", id: current.id, version: current.version }); expect(text(ui.render())).toContain("تم الحفظ");
    await ui.press("رفض مسبب"); ui.change("Signature", undefined, "signed"); ui.change("Field", "سبب رفض الطلب", "غير متاح"); expect(find(ui.render(), "Signature").props.value).toBe("");
  });
  it("forwards approved_returned with fresh owner signature, preserves manager and binds reviewed version", async () => {
    const current = sale("approved_returned"); Object.assign(current.data, { approvedAt: at, approvedBy: manager.id, approvedByName: manager.name, approvalSignature: "manager-signature" });
    const ui = fixture("order-actions", "OwnerResolution", { record: current }); await ui.press("إرسال الطلب المعتمد للمستودع"); ui.change("Signature", undefined, "owner-signature");
    ui.props.record = { ...current, version: 3 }; expect(find(ui.render(), "Button", "تأكيد إرسال الطلب المعتمد للمستودع").props.disabled).toBe(true); await ui.press("تأكيد إرسال الطلب المعتمد للمستودع"); expect(ui.run).not.toHaveBeenCalled();
    const fresh = fixture("order-actions", "OwnerResolution", { record: current }); await fresh.press("إرسال الطلب المعتمد للمستودع"); fresh.change("Signature", undefined, "owner-signature"); fresh.run.mockResolvedValueOnce({ record: { ...current, version: 3, status: "approved", data: { ...current.data, warehouseReceivedAt: at, dueAt: "2026-12-21T12:00:00Z" } }, idempotent: false }); await fresh.press("تأكيد إرسال الطلب المعتمد للمستودع");
    expect(fresh.run.mock.calls[0][0].data).toEqual({ signature: "owner-signature" }); expect(text(fresh.render())).toContain("تم الإرسال");
  });
  it("rejected v2 has signed filing only, filed read-only, shortage allowed in early saved status", async () => {
    const ui = harness(); const props = { snapshot: snapshot([sale("rejected")]), run: vi.fn(), busy: false }; const render = () => ui.render(ui.load("sales").SalesPanel, props);
    expect(render().some(element => element.props.title === "حفظ الطلب المرفوض دون تنفيذ")).toBe(true); expect(render().some(element => /تعديل الطلب|إرسال إلى مدير|طلب إنتاج/.test(element.props.title || ""))).toBe(false);
    props.snapshot = snapshot([sale("filed")]); expect(render().some(element => /حفظ الطلب المرفوض|تعديل الطلب|إرسال إلى مدير|طلب إنتاج/.test(element.props.title || ""))).toBe(false);
    props.snapshot = snapshot([sale("draft")]); expect(render().some(element => element.props.title === "طلب إنتاج من الناقص")).toBe(true);
  });
  it("new delivery sends dispatch-only fields, preserves legacy billing inputs and invalidates payload changes", async () => {
    const current = sale("approved"); const ui = fixture("order-actions", "DeliveryForm", { record: current }, warehouse);
    expect(ui.render().some(element => element.type === "Field" && /فاتورة|قيمة المفوتر/.test(element.props.label))).toBe(false);
    find(ui.render(), "Pressable").props.onPress();
    ui.change("Signature", undefined, "signed"); ui.change("Field", "ملاحظات الصرف (اختياري)", "استلام العميل");
    expect(find(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, "signed-last");
    ui.run.mockResolvedValueOnce({ record: { ...current, version: 3, status: "partial", data: { ...current.data } }, idempotent: false });
    await ui.press("تأكيد صرف المستودع دون فاتورة");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "sales.deliver", data: { lines: [{ index: 0, pairs: 36 }], notes: "استلام العميل", signature: "signed-last" } });
    for (const key of ["invoiceNumber", "invoiceDate", "amount"]) expect(ui.run.mock.calls[0][0].data).not.toHaveProperty(key);
    const legacy = fixture("order-actions", "DeliveryForm", { record: { ...current, data: { ...current.data, commercialWorkflowVersion: undefined } } }, warehouse);
    expect(legacy.render().filter(element => element.type === "Field" && /فاتورة|قيمة المفوتر/.test(element.props.label))).toHaveLength(3);
  });
  it("shortage photo optional only in commercial v2 and version changes block signed action", async () => {
    const current = sale(); const ui = fixture("order-actions", "MissingProduction", { record: current, index: 0, shortage: 24 });
    await ui.press("طلب إنتاج من الناقص"); ui.change("DateField", "تاريخ الاستلام المطلوب", "2026-12-22"); ui.change("TimeField", "وقت الاستلام المطلوب — بتوقيت الرياض", "14:30"); ui.change("Signature", undefined, "signed");
    await ui.press("إنشاء أمر إنتاج مرتبط"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("OrderComposition", undefined, [{ name: "قطن ممشط", percentage: 99 }]);
    expect(find(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, "signed-invalid"); await ui.press("إنشاء أمر إنتاج مرتبط"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("OrderComposition", undefined, [{ name: "قطن ممشط", percentage: 100 }]);
    ui.change("Signature", undefined, "signed-final");
    await ui.press("إنشاء أمر إنتاج مرتبط"); expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "sales.toProduction", data: { attachments: [], pairs: 24, yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] } });
  });
  it("restores actual saved shortage composition without inventing yarns and blocks a changed order version", async () => {
    const current = sale();
    const saved = [{ name: "بامبو", percentage: 80 }, { name: "نايلون", percentage: 20 }];
    Object.assign(current.data.lines[0], { productSnapshot: { yarnComposition: saved } });
    const ui = fixture("order-actions", "MissingProduction", { record: current, index: 0, shortage: 24 });
    await ui.press("طلب إنتاج من الناقص");
    expect(find(ui.render(), "OrderComposition").props.value).toEqual(saved);
    expect(find(ui.render(), "OrderComposition").props.value).not.toBe(saved);
    ui.change("DateField", "تاريخ الاستلام المطلوب", "2026-12-22");
    ui.change("TimeField", "وقت الاستلام المطلوب — بتوقيت الرياض", "14:30");
    ui.change("Signature", undefined, "signed");
    ui.props.record = { ...current, version: current.version + 1 };
    expect(find(ui.render(), "Button", "إنشاء أمر إنتاج مرتبط").props.disabled).toBe(true);
    await ui.press("إنشاء أمر إنتاج مرتبط");
    expect(ui.run).not.toHaveBeenCalled();
    expect(saved).toEqual([{ name: "بامبو", percentage: 80 }, { name: "نايلون", percentage: 20 }]);
  });
});

describe("actual independent invoice and collection forms", () => {
  it.each(["sales", "collection"] as const)("offers received %s goals explicitly, rejects ambiguity and invalidates a changed goal version", async type => {
    const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
    const makeGoal = (id: string): OpRecord => ({ ...record("goal", id, {
      goalWorkflowVersion: 2, name: id, goalType: type, contentVersion: 1,
      preparerId: manager.id, signatureActorId: manager.id, preparerSignature: signature,
      preparedContentVersion: 1, preparedAt: "2026-12-18T08:00:00Z", generalManagerId: 9,
      generalManagerSignatureActorId: 9, generalManagerSignature: signature, generalApprovedAt: "2026-12-18T08:05:00Z",
      generalApprovedContentVersion: 1, executorId: seller.id, assigneeId: seller.id, receiptActorId: seller.id,
      receiptSignature: signature, receiptContentVersion: 1, receivedAt: "2026-12-18T08:10:00Z", finalSavedAt: "2026-12-18T08:10:00Z",
      startAt: "2026-12-18T00:00:00Z", endAt: "2026-12-31T20:59:59Z",
    }, "received"), ownerId: manager.id, assigneeId: seller.id });
    const first = makeGoal("goal-one"), second = makeGoal("goal-two");
    const pending = { ...makeGoal("pending"), status: "pending_executor_receipt" };
    const other = { ...makeGoal("other-person"), assigneeId: 99 };
    const ui = fixture(type === "sales" ? "invoice-form" : "collection", type === "sales" ? "InvoiceForm" : "Collections", { snapshot: snapshot([first, second, pending, other]) });
    if (type === "sales") { fillInvoice(ui); ui.change("Attachments", undefined, [pdf]); }
    else {
      ui.change("Select", "العميل من الدليل المعتمد", customer.id); ui.change("Field", "المبلغ المحصل (ريال)", "100");
      ui.change("Field", "رقم سند التحصيل", "RC-GOAL"); ui.change("Field", "تاريخ سند التحصيل", "2026-12-19"); ui.change("Attachments", undefined, [image]);
    }
    const label = type === "sales" ? "الهدف الشهري للمبيعات" : "الهدف الشهري للتحصيل";
    const save = type === "sales" ? "حفظ الفاتورة الفعلية" : "حفظ التحصيل";
    expect(find(ui.render(), "Select", label).props.options.map((item: any) => item.value)).toEqual(["", first.id, second.id]);
    ui.change("Signature", undefined, "signed-before-selection"); await ui.press(save); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Select", label, second.id); expect(find(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, "signed-selected-goal"); await ui.press(save);
    expect(ui.run.mock.calls[0][0]).toMatchObject({ action: type === "sales" ? "invoice.save" : "collection.save", data: { planId: second.id, signature: "signed-selected-goal" } });
    ui.change("Select", label, first.id); ui.change("Signature", undefined, "signed-current-version");
    ui.props.snapshot = snapshot([{ ...first, version: first.version + 1 }, second, pending, other]);
    expect(find(ui.render(), "Button", save).props.disabled).toBe(true);
    const count = ui.run.mock.calls.length; await ui.press(save); expect(ui.run.mock.calls).toHaveLength(count);
  });
  it("requires actual evidence, credit due date and fresh signature; submits exact dozen/pair total", async () => {
    const ui = fixture("invoice-form", "InvoiceForm"); fillInvoice(ui); ui.change("Select", "طريقة سداد الفاتورة", "credit"); ui.change("Signature", undefined, "signed"); await ui.press("حفظ الفاتورة الفعلية"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "تاريخ استحقاق الفاتورة الآجلة", "2027-01-19"); ui.change("Attachments", undefined, [pdf]); expect(find(ui.render(), "Signature").props.value).toBe(""); ui.change("Signature", undefined, "signed-last"); await ui.press("حفظ الفاتورة الفعلية");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "invoice.save", data: { pairs: 13, paymentMethod: "credit", dueDate: "2027-01-19", attachments: [pdf] } }); expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("saleId");
  });
  it("bounds optional linked invoice quantity to dispatched uninvoiced total and detects version changes", async () => {
    const current = sale("partial"); current.data.lines[0].deliveredPairs = 12;
    const ui = fixture("invoice-form", "InvoiceForm", { snapshot: snapshot([current]) }); fillInvoice(ui); ui.change("Select", "ربط طلب عميل (اختياري)", current.id); ui.change("Attachments", undefined, [pdf]); ui.change("Signature", undefined, "signed"); await ui.press("حفظ الفاتورة الفعلية"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Quantity", "الكمية المفوترة — درزن / زوج", 12); ui.change("Signature", undefined, "signed"); ui.props.snapshot = snapshot([{ ...current, version: 3 }]); expect(find(ui.render(), "Button", "حفظ الفاتورة الفعلية").props.disabled).toBe(true);
  });
  it("requires receipt number/date/image and separate transfer evidence without guessing allocation", async () => {
    const ui = fixture("collection", "Collections"); ui.change("Select", "العميل من الدليل المعتمد", customer.id); ui.change("Field", "المبلغ المحصل (ريال)", "120"); ui.change("Field", "رقم سند التحصيل", "RC-1"); ui.change("Field", "تاريخ سند التحصيل", "2026-12-19"); ui.change("Select", "طريقة التحصيل", "transfer"); ui.change("Attachments", undefined, [pdf]); ui.change("Signature", undefined, "signed"); await ui.press("حفظ التحصيل"); expect(ui.run).not.toHaveBeenCalled();
    ui.change("Attachments", undefined, [image]); ui.change("Attachments", undefined, [pdf], 1); ui.change("Signature", undefined, "signed-last"); await ui.press("حفظ التحصيل");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ action: "collection.save", data: { customerId: customer.id, receiptNumber: "RC-1", receiptDate: "2026-12-19", receiptAttachments: [image], transferAttachments: [pdf] } }); expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("invoiceId"); expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("attachments");
  });
  it("displays historical invoices from raw accounting snapshot and sends that scope to reports", async () => {
    const ui = harness(); const invoice = record("invoice", "historic", { invoiceNumber: "OLD-INV", amount: 200 }, "issued");
    const props = { snapshot: snapshot(), accountingSnapshot: snapshot([invoice]), run: vi.fn(), busy: false };
    const render = () => ui.render(ui.load("sales").SalesPanel, props);
    await find(render(), "Button", "الفواتير الفعلية").props.onPress(); expect(text(render())).toContain("OLD-INV");
    await find(render(), "Button", "التقارير والطباعة").props.onPress(); render(); expect(ui.report.mock.calls.at(-1)![0].snapshot).toBe(props.accountingSnapshot);
  });
  it("exposes service customer directory and warehouse tabs without granting seller editors", async () => {
    const ui = harness(service); const props = { snapshot: snapshot([], { permissions: [] }), run: vi.fn(), busy: false }; const render = () => ui.render(ui.load("sales").SalesPanel, props);
    expect(render().some(element => element.props.title === "تسجيل عميل كامل")).toBe(true); expect(render().some(element => element.props.title === "طلب عميل جديد")).toBe(false);
    ui.setActor(warehouse); expect(render().some(element => element.type === "WarehouseStockPanel")).toBe(true);
  });
  it("clears editors on A→B→A and ignores an outstanding receipt instead of confirming another account", async () => {
    const ui = harness(); let finish!: (value: any) => void;
    const run = vi.fn((_command: OpCommand) => new Promise(resolve => { finish = resolve; }));
    const props = { snapshot: snapshot(), run, busy: false }; const render = () => ui.render(ui.load("sales").SalesPanel, props);
    await find(render(), "Button", "طلب عميل جديد").props.onPress();
    find(render(), "Select", "العميل من الدليل المعتمد").props.onChange(customer.id);
    find(render(), "Field", "اسم المنتج — اكتب أو اختر (حرفان فأكثر)").props.onChange("اسم جديد"); find(render(), "Select", "المقاس").props.onChange("M"); find(render(), "Field", "اسم اللون").props.onChange("أبيض"); find(render(), "Quantity").props.onChange(12); find(render(), "Signature").props.onChange("signed");
    void find(render(), "Button", "حفظ الطلب").props.onPress(); await settle(); expect(run).toHaveBeenCalledOnce();
    ui.setActor(warehouse); render(); ui.setActor(seller); expect(render().some(element => element.type === "Signature")).toBe(false);
    finish({ record: record("sales_order", "confirmed", { ...run.mock.calls[0][0].data, lines: [{ ...variant, pairs: 12 }], signature: "signed" }), idempotent: false }); await settle();
    expect(render().some(element => element.type === "Modal")).toBe(false); await find(render(), "Button", "طلب عميل جديد").props.onPress(); expect(find(render(), "Field", "اسم المنتج — اكتب أو اختر (حرفان فأكثر)").props.value).toBe("");
  });
});


describe("correction-aware summary and legacy compatibility", () => {
  it("prints monthly goal metrics and item details without showing a full-period total for a clipped period", async () => {
    const goal = record("goal", "monthly-print", { goalWorkflowVersion: 2, goalType: "production", name: "هدف الطباعة", target: 12,
      startDate: "2026-12-01", endDate: "2026-12-31", startAt: "2026-11-30T21:00:00Z", endAt: "2026-12-31T20:59:59Z",
      executionName: "مدير الإنتاج", executionContact: { phone: "0500000001", position: "مدير" }, contentVersion: 1 }, "received");
    const metric = { target: 12, achieved: 15, remaining: 0, difference: 3, excess: 3, percent: 125, excessPercent: 25, unit: "زوج" };
    const ui = fixture("common", "ModulePrint", { title: "أهداف شهرية", rows: [{ ...goal, progress: { ...metric,
      metrics: [{ ...metric, label: "الإنتاج الفعلي" }], items: [{ ...metric, name: "منتج", type: "رياضي", size: "M", color: "أبيض", colorNumber: "0031" }] } }] });
    await ui.press("طباعة السجلات");
    const full = ui.printed.mock.calls[0][1];
    expect(full.find((row: any) => row.التفصيل === "الإنتاج الفعلي")).toMatchObject({ المتحقق: 15, التجاوز: 3, "الإنجاز %": 125 });
    expect(full.find((row: any) => row.التفصيل === "بند الهدف")).toMatchObject({ "اسم الصنف": "منتج", "رقم اللون": "0031", المقاس: "M" });
    ui.change("Field", "طباعة من (اختياري)", "2026-12-19"); ui.change("Field", "إلى (اختياري)", "2026-12-19");
    await ui.press("طباعة السجلات");
    expect(ui.printed.mock.calls[1][1].every((row: any) => row.المتحقق === "غير محسوب" && row["الإنجاز %"] === "غير محسوب")).toBe(true);
  });
  it("uses authoritative financial correction deltas in the top summary and restores canceled invoice capacity", () => {
    const current = sale("partial"); current.data.lines[0].deliveredPairs = 24;
    const invoice = record("invoice", "actual", { commercialWorkflowVersion: 2, invoiceNumber: "ACT-1", invoiceDate: "2026-12-19", saleId: current.id, customerId: customer.id, pairs: 12, amount: 200 }, "issued");
    const correction = record("correction", "cancel", { targetId: invoice.id, originalId: invoice.id, originalKind: "invoice", originalSnapshot: invoice, effect: "void", correctedAt: at, financialEffects: [{ account: "sales", originalRecordId: invoice.id, amount: -200 }] }, "applied");
    const facts = snapshot([current, invoice, correction]);
    const ui = harness();
    const elements = ui.render(ui.load("sales").SalesPanel, { snapshot: snapshot([current]), accountingSnapshot: facts, run: vi.fn(), busy: false });
    expect(text(elements)).toContain("صافي المبيعات: ٠ ريال");
    expect(ui.load("invoice-form").availableToInvoice(facts, current)).toBe(24);
    expect(ui.load("invoice-form").availableToInvoice(snapshot([current, invoice]), current)).toBe(12);
  });
  it("exposes signed active v2 customer editing but not legacy master editing", async () => {
    const active = { ...customer, id: "op-customer", data: { ...customer.data, commercialWorkflowVersion: 2 } };
    const legacy = { ...customer, id: "legacy-customer-9", data: { ...customer.data } };
    const ui = fixture("customer-directory", "CustomerDirectory", { snapshot: snapshot([active], { customerCatalog: [active, legacy] }), run: vi.fn(), busy: false }, service);
    expect(ui.render().filter(element => element.props.title === "تعديل بيانات العميل")).toHaveLength(1);
    await ui.press("تعديل بيانات العميل");
    expect(find(ui.render(), "Field", "اسم العميل / المنشأة").props.value).toBe(customer.data.name);
    expect(find(ui.render(), "Signature").props.value).toBe("");
  });
  it("preserves an existing legacy customer and barcode on order quantity edits without migrating history", async () => {
    const legacy: OpRecord = { ...sale(), data: { ...sale().data, commercialWorkflowVersion: undefined, customerId: undefined } };
    const ui = fixture("order-form", "OrderForm", { record: legacy, snapshot: snapshot([legacy], { customerCatalog: [] }) });
    ui.change("Quantity", "كمية الطلب — درزن / زوج", 30); ui.change("Signature", undefined, "legacy-signed"); await ui.press("حفظ الطلب");
    expect(ui.run.mock.calls[0][0]).toMatchObject({ id: legacy.id, version: legacy.version, data: { customer: legacy.data.customer, lines: [{ barcode: variant.barcode, pairs: 30 }] } });
    expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("customerId"); expect(ui.run.mock.calls[0][0].data).not.toHaveProperty("commercialWorkflowVersion");
  });
  it("renders adjacent wrapping RTL tabs without horizontal scrolling", () => {
    const ui = fixture("common", "CommercialTabs", { tabs: [{ value: "orders", label: "الطلبات" }, { value: "customers", label: "العملاء" }], value: "orders", onChange: vi.fn() });
    const row = find(ui.render(), "View");
    expect(row.props.style).toMatchObject({ flexDirection: "row", direction: "rtl", flexWrap: "wrap", width: "100%", minWidth: 0 });
    expect(ui.render().some(element => element.type === "ScrollView")).toBe(false);
  });
});


describe("independent warehouse workspace shares the commercial ledger", () => {
  it("exposes only inventory, forwarded warehouse orders and reports without sales creation", async () => {
    const ui = harness({ ...warehouse, role: "admin" });
    const forwarded = sale("approved"); Object.assign(forwarded.data, { warehouseReceivedAt: at });
    const pending = { ...sale("sent"), id: "pending-not-forwarded", reference: "NOT-FORWARDED" };
    const props = { snapshot: snapshot([forwarded, pending]), run: vi.fn(), busy: false };
    const render = () => ui.render(ui.load("sales").WarehousePanel, props);
    expect(text(render())).not.toContain("لا تملك صلاحية");
    expect(render().some(element => element.type === "WarehouseStockPanel")).toBe(true);
    expect(render().filter(element => element.type === "Button").map(element => element.props.title)).toEqual(["المخزون وتسجيل المنتجات", "تكلفة المنتجات", "طلبات المستودع المعتمدة", "المرتجعات", "التقارير والطباعة"]);
    await find(render(), "Button", "طلبات المستودع المعتمدة").props.onPress();
    expect(text(render())).toContain(forwarded.reference); expect(text(render())).not.toContain(pending.reference);
    expect(render().some(element => element.props.title === "تسجيل التسليم الفعلي")).toBe(true);
    expect(render().some(element => /طلب عميل جديد|حفظ الفاتورة الفعلية|حفظ التحصيل/.test(element.props.title || ""))).toBe(false);
  });
  it("does not grant ordinary sellers a warehouse write workspace", () => {
    const ui = harness(); const elements = ui.render(ui.load("sales").WarehousePanel, { snapshot: snapshot(), run: vi.fn(), busy: false });
    expect(text(elements)).toContain("لا تملك صلاحية");
    expect(elements.some(element => element.type === "WarehouseStockPanel")).toBe(false);
  });
  it("opens real cost and return panels horizontally without creating stock or offering seller forms", async () => {
    const ui = harness(warehouse), product = record("product", "op-cost-1", { name: "منتج أمر جديد بلا مخزون", size: "M", color: "أبيض", colorNumber: "001", type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] }, "active");
    const run = vi.fn(), facts = snapshot([], { productCatalog: [product] });
    const props = { snapshot: facts, accountingSnapshot: facts, run, busy: false };
    const render = () => ui.render(ui.load("sales").WarehousePanel, props);
    await find(render(), "Button", "تكلفة المنتجات").props.onPress();
    expect(text(render())).toContain(product.data.name);
    expect(text(render())).toContain("غير محسوب");
    await find(render(), "Button", "المرتجعات").props.onPress();
    expect(find(render(), "Card", "مرتجعات المستودع والمخزون الفعلي")).toBeDefined();
    expect(render().some(element => element.props.title === "طلب مرتجع جديد")).toBe(false);
    expect(run).not.toHaveBeenCalled(); expect(facts.movements).toEqual([]);
  });
  it("respects a missing warehouse permission even for an employee in the warehouse department", () => {
    const ui = harness(warehouse);
    const elements = ui.render(ui.load("sales").WarehousePanel, { snapshot: snapshot([], { permissions: ["sales", "returns"] }), run: vi.fn(), busy: false });
    expect(text(elements)).toContain("لا تملك صلاحية");
    expect(elements.some(element => element.type === "WarehouseStockPanel")).toBe(false);
  });
});
