import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as reports from "../shared/operations-reports";
import * as timeline from "../shared/operations-order-timeline";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";
const require = createRequire(import.meta.url);
function fixture(): OpSnapshot {
  const signed = "data:image/png;base64,YQ==";
  const r: OpRecord = { id: "goal", kind: "goal", reference: "هدف المقاييس", status: "received", version: 3,
    ownerId: 8, assigneeId: 7, createdAt: "2026-12-01T06:00:00Z", updatedAt: "2026-12-19T06:00:00Z",
    data: { goalWorkflowVersion: 2, goalType: "sales", contentVersion: 1, target: 100, targetPairs: 12,
      cashSalesAmount: 50, creditSalesAmount: 50, targetSalesAmount: 100,
      startAt: "2026-12-19T09:00:00+03:00", endAt: "2026-12-19T11:00:00+03:00",
      preparerId: 8, preparerSignature: signed, preparedAt: "2026-12-18T05:00:00Z", signatureActorId: 8, preparedContentVersion: 1,
      generalManagerId: 9, generalManagerSignatureActorId: 9, generalManagerSignature: signed, generalApprovedAt: "2026-12-18T06:00:00Z", generalApprovedContentVersion: 1,
      executorId: 7, assigneeId: 7, receiptActorId: 7, receiptSignature: signed, receivedAt: "2026-12-18T07:00:00Z", finalSavedAt: "2026-12-18T07:00:00Z", receiptContentVersion: 1,
      executionName: "مسؤول التنفيذ الفعلي" } };
  const invoice: OpRecord = { ...r, id: "invoice", kind: "invoice", status: "issued", ownerId: 7, reference: "فاتورة فعلية",
    data: { commercialWorkflowVersion: 2, salespersonId: 7, invoiceDate: "2026-12-19", issuedAt: "2026-12-19T07:00:00Z", amount: 150,
      pairs: 24, paymentMethod: "transfer", goalId: r.id } };
  return { records: [r, invoice], revision: 1, staff: [], permissions: ["kpis", "reports"], serverTime: "2026-12-19T09:00:00Z", movements: [],
    events: [{ id: "invoice-save", key: "invoice-save", action: "invoice.save", recordId: invoice.id, recordKind: invoice.kind,
      at: "2026-12-19T07:00:00Z", actorId: 7, actorName: "مسؤول التنفيذ الفعلي", signature: signed, version: 3, snapshot: invoice.data }] };
}
function harness(width: number) {
  const hooks = new Map<string, any[]>(); let active: any[] = [], cursor = 0;
  const react = { ...React,
    useState(initial: any) { const list = active, index = cursor++; if (!(index in list)) list[index] = typeof initial === "function" ? initial() : initial;
      return [list[index], (next: any) => { list[index] = typeof next === "function" ? next(list[index]) : next; }]; },
    useRef(initial: any) { const i = cursor++; if (!(i in active)) active[i] = { current: initial }; return active[i]; },
    useMemo(work: () => any) { return work(); }, useEffect() {},
  };
  const deps: Record<string, any> = { react, "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { ...Object.fromEntries(["Modal", "Image", "Pressable", "ScrollView", "Text", "View"].map(n => [n, n])),
      StyleSheet: { create: (s: any) => s }, useWindowDimensions: () => ({ width }) },
    "../shared/operations-reports": reports, "../shared/operations-order-timeline": timeline,
    "../lib/operations-client": { openOperationsFile: vi.fn() }, "./operations-production/common": { ProductImage: "ProductImage" },
    "./operations-ui": { ...Object.fromEntries(["Button", "Card", "Empty", "Field", "Notice", "Row", "Select"].map(n => [n, n])), palette: {}, printHtml: vi.fn(), printRecords: vi.fn() },
  };
  const exports: Record<string, any> = {};
  const code = ts.transpileModule(readFileSync(new URL("../components/operations-reports.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  runInNewContext(code + "\nexports.GoalMetricsView = GoalMetricsView; exports.SourceModal = SourceModal;", {
    exports, Date, require: (path: string) => { if (!(path in deps)) throw new Error(`Unisolated dependency ${path}`); return deps[path]; },
  });
  function render(name: string, props: any) {
    const elements: React.ReactElement<any>[] = [];
    const visit = (node: React.ReactNode, path: string) => React.Children.forEach(node, (child, i) => {
      if (!React.isValidElement<any>(child)) return;
      const key = `${path}/${child.key ?? i}`;
      if (typeof child.type === "function") { active = hooks.get(key) ?? []; hooks.set(key, active); cursor = 0; visit((child.type as any)(child.props), `${key}/component`); }
      else { elements.push(child); visit((child as React.ReactElement<any>).props.children, key); }
    });
    visit(React.createElement(exports[name], props), "root"); return elements;
  }
  return { render };
}
const flatten = (node: any): string => React.Children.toArray(node).map(child => React.isValidElement<any>(child) ? flatten((child as React.ReactElement<any>).props.children) : String(child)).join("");
const text = (els: React.ReactElement<any>[]) => els.filter(e => e.type === "Text").map(e => flatten(e.props.children)).join("\n");
describe("actual monthly goal KPI metrics UI", () => {
  it.each([390, 1366])("renders exact metric details, uncapped progress, true payment label and source modal at %s", width => {
    const ui = harness(width), snapshot = fixture(), props = { snapshot, run: vi.fn(), busy: false };
    let elements = ui.render("KpisPanel", props);
    expect(text(elements)).toContain("مبيعات مدفوعة فورًا (نقدي / تحويل)");
    expect(text(elements)).toContain("كمية المبيعات الفعلية");
    expect(text(elements)).toContain("دون قص ما فوق ١٠٠٪");
    expect(text(elements)).toContain("١٥٠");
    expect(text(elements)).toContain("المتبقي:"); expect(text(elements)).toContain("التجاوز:");
    expect(text(elements)).toContain("الفرق (المتحقق − المستهدف)");
    const source = elements.find(e => e.type === "Pressable" && e.props.accessibilityLabel === "فتح سجلات المصدر" && text([e]).includes("فاتورة")) ??
      elements.find(e => e.type === "Pressable" && e.props.accessibilityLabel === "فتح سجلات المصدر");
    expect(source).toBeDefined(); source!.props.onPress();
    elements = ui.render("KpisPanel", props);
    expect(text(elements)).toContain("invoice-save"); expect(text(elements)).toContain("مسؤول التنفيذ الفعلي");
    expect(props.run).not.toHaveBeenCalled();
  });
  it("renders individual production items with their distinct sources", () => {
    const ui = harness(390), source = { recordId: "batch", reference: "دفعة فعلية", kind: "batch", date: "2026-12-19", eventId: "finish" };
    const metric = { key: "line:l1", label: "صنف محدد", target: 24, achieved: 30, remaining: 0, excess: 6, difference: 6, percent: 125, excessPercent: 25,
      unit: "زوج", sources: [source], sourceIds: ["batch"] };
    const open = vi.fn();
    const els = ui.render("GoalMetricsView", { progress: { metrics: [], items: [{ ...metric, id: "l1", name: "صنف محدد", kind: "regular", type: "رياضي", size: "M", color: "أبيض", colorNumber: "001" }], notes: ["الأثر من الإنهاء فقط"] }, open });
    expect(text(els)).toContain("صنف محدد"); expect(text(els)).toContain("001");
    expect(text(els)).toContain("٢ درزن"); expect(text(els)).toContain("الأثر من الإنهاء فقط");
    els.find(e => e.type === "Pressable" && e.props.accessibilityLabel === "فتح سجلات المصدر")!.props.onPress();
    expect(open).toHaveBeenCalledWith([source]);
  });
});
