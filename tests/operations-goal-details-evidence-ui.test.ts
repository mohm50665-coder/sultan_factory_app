import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as reports from "../shared/operations-reports";
import * as goals from "../shared/operations-goals";
import * as source from "../shared/operations-production-source";
import * as approval from "../shared/operations-order-approval";
import * as engine from "../shared/operations-engine";
import * as response from "../shared/operations-commercial-response";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";
import type { GoalProgressEnvelope } from "../shared/operations-reports";

const require = createRequire(import.meta.url);
const { renderToStaticMarkup } = require("react-dom/server") as {
  renderToStaticMarkup: (element: React.ReactElement) => string;
};
const root = resolve(import.meta.dirname, "..");
const now = "2026-12-19T09:00:00Z";
const startAt = "2026-12-19T10:00:00+03:00";
const endAt = "2026-12-19T11:00:00+03:00";
const signature = "data:image/png;base64,YQ==";
const privateReference = "PRIVATE-SOURCE-DO-NOT-DISPLAY";
const numberText = (value: number) => value.toLocaleString("ar-SA", { maximumFractionDigits: 2 });

function fixture(type: string) {
  const identity = { name: "صنف الهدف", type: "رياضي", size: "M", color: "أبيض", colorNumber: "007", productId: "product" };
  const goal: OpRecord = {
    id: "goal", kind: "goal", reference: "هدف ديسمبر", status: "received", version: 3,
    ownerId: 8, assigneeId: 7, createdAt: now, updatedAt: now,
    data: {
      goalWorkflowVersion: 2, goalType: type, contentVersion: 1, startAt, endAt,
      preparerId: 8, signatureActorId: 8, preparerSignature: signature,
      preparedAt: "2026-12-18T05:00:00Z", preparedContentVersion: 1,
      generalManagerId: 9, generalManagerSignatureActorId: 9,
      generalManagerSignature: signature, generalApprovedAt: "2026-12-18T06:00:00Z", generalApprovedContentVersion: 1,
      executorId: 7, assigneeId: 7, receiptActorId: 7, receiptSignature: signature,
      receivedAt: "2026-12-18T07:00:00Z", finalSavedAt: "2026-12-18T07:00:00Z", receiptContentVersion: 1,
      lines: [ { ...identity, id: "line", kind: "regular", pairs: 24 } ],
      target: 24, targetPairs: 24, targetSalesAmount: 100, cashSalesAmount: 50, creditSalesAmount: 50,
      targetCollectionAmount: 100, cashCollectionAmount: 50, transferCollectionAmount: 50,
    },
  };
  const fact: OpRecord = {
    ...goal, id: "private-fact", reference: privateReference, ownerId: 7,
    kind: type === "production" ? "batch" : type === "sales" ? "invoice" : "collection",
    status: type === "production" ? "finished" : type === "sales" ? "issued" : "collected",
    data: type === "production"
      ? { ...identity, planId: goal.id, planLineId: "line", planContentVersion: 1, firstPairs: 30, secondPairs: 0, endedAt: startAt }
      : { commercialWorkflowVersion: 2, salespersonId: 7, goalId: goal.id, amount: 150, pairs: 30,
          invoiceDate: startAt, issuedAt: startAt, paymentMethod: "cash", receiptDate: startAt, collectedAt: startAt, method: "cash" },
  };
  const full: OpSnapshot = {
    records: [goal, fact], revision: 1, movements: [], staff: [], permissions: ["planning"], serverTime: now,
    events: [{ id: "private-event", key: "private-event", recordId: fact.id, recordKind: fact.kind,
      action: type === "production" ? "batch.finish" : type === "sales" ? "invoice.save" : "collection.save",
      at: startAt, actorId: 7, actorName: "PRIVATE-ACTOR", signature, version: fact.version, snapshot: fact.data }],
  };
  const progress = reports.calculateGoalProgress(goal, full, new Date(now));
  const envelope: GoalProgressEnvelope = { version: goal.version, contentVersion: 1, startAt, endAt, asOf: now, progress };
  const snapshot: OpSnapshot = { ...full, records: [goal], events: [], goalProgressById: { [goal.id]: envelope } };
  return { goal, full, snapshot, envelope, progress };
}

/** Execute the actual TSX through VM and React's server renderer, including real common formatters and calculation. */
function harness() {
  const modules = new Map<string, any>();
  const native = (tag: string) => ({ children }: { children?: React.ReactNode }) => React.createElement(tag, null, children);
  const deps: Record<string, any> = {
    react: React, "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": { Text: native("span"), View: native("div"), Image: () => null, StyleSheet: { create: (value: any) => value } },
    "@/components/localized-text": { Text: native("span"), useDisplayLanguage: () => "ar" },
    "@/lib/auth-context": { useAuth: () => ({ user: null, isLoading: false }) },
    "@/lib/local-session": { getLocalSessionId: async () => null },
    "@/lib/operations-client": { openOperationsFile: vi.fn() },
    "@/shared/operations-model": model,
    "@/shared/operations-reports": reports,
    "@/shared/operations-goals": goals,
    "@/shared/operations-production-source": source,
    "@/shared/operations-order-approval": approval,
    "@/shared/operations-engine": engine,
    "@/shared/operations-commercial-response": response,
    "../operations-ui": {
      Notice: ({ text }: { text: string }) => React.createElement("p", null, text),
      Row: native("div"), Button: ({ title }: { title: string }) => React.createElement("button", null, title),
    },
    "./goal-signing": { GoalManagerSigning: () => null },
  };
  function load(name: string): any {
    if (modules.has(name)) return modules.get(name);
    const exports: Record<string, any> = {};
    modules.set(name, exports);
    const code = ts.transpileModule(readFileSync(resolve(root, `components/operations-commercial/${name}.tsx`), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    runInNewContext(code, {
      exports, Date,
      require: (dependency: string) => {
        if (dependency in deps) return deps[dependency];
        if (dependency === "./common") return load("common");
        throw new Error(`Unisolated dependency ${dependency}`);
      },
    });
    return exports;
  }
  const Component: React.ComponentType<any> = load("goal-details").MonthlyGoalDetails;
  return (record: OpRecord, snapshot: OpSnapshot) => renderToStaticMarkup(React.createElement(Component, {
    record, snapshot, run: vi.fn(), busy: false, onEdit: vi.fn(),
  })).replace(/<[^>]+>/g, "\n");
}

const render = harness();
const mismatches: [string, (envelope: GoalProgressEnvelope) => void][] = [
  ["snapshot time", value => { value.asOf = "2026-12-19T08:59:59Z"; }],
  ["record version", value => { value.version += 1; }],
  ["content version", value => { value.contentVersion += 1; }],
  ["period start", value => { value.startAt = "2026-12-19T07:00:01Z"; }],
  ["period end", value => { value.endAt = "2026-12-19T08:00:01Z"; }],
  ["progress start", value => { value.progress = { ...value.progress, from: "2026-12-19T07:00:01Z" }; }],
  ["progress end", value => { value.progress = { ...value.progress, to: "2026-12-19T08:00:01Z" }; }],
];

function expectUnavailable(output: string, hasItems: boolean) {
  expect(output).toContain("المتحقق: غير محسوب · المتبقي: غير محسوب · الإنجاز: غير محسوب");
  expect(output).toContain("· الزيادة: غير محسوب · الفرق: غير محسوب");
  expect(output).toContain("الإنجاز: غير محسوب · الزيادة: غير محسوب");
  expect(output).toContain("أدلة التقدم غير مكتملة للفترة أو النسخة الحالية");
  expect(output).toContain("ولا يُفترض صفر");
  expect(output).not.toMatch(/(?:المتحقق:|المتبقي:|الزيادة:|الفرق:|الإنجاز:)\s*[٠-٩0-9−-]/);
  expect(output).not.toContain("%");
  if (hasItems) {
    expect(output).toContain(`مستهدف ${numberText(24)} · متحقق غير محسوب · متبقٍّ غير محسوب · زيادة غير محسوب · فرق غير محسوب`);
    expect(output).toContain("الإنجاز غير محسوب · نسبة الزيادة غير محسوب");
  }
  expect(output).not.toContain(privateReference);
  expect(output).not.toContain("PRIVATE-ACTOR");
  expect(output).not.toContain("private-fact");
  expect(output).not.toContain("private-event");
}

describe.each(["production", "sales", "collection"])("actual monthly goal details evidence: %s", type => {
  it.each(mismatches)("does not present scoped local zeros as certain when %s differs", (_label, mutate) => {
    const { goal, snapshot, envelope } = fixture(type);
    mutate(envelope);
    const local = reports.calculateGoalProgress(goal, snapshot, new Date(now));
    expect(local.evidenceComplete).toBe(false);
    expect(local.achieved).toBe(0);
    const output = render(goal, snapshot);
    expect(output).toContain(`المستهدف: ${numberText(local.target)}`);
    expectUnavailable(output, type === "production");
  });

  it("also withholds nonzero partial local values instead of presenting them as full evidence", () => {
    const { goal, snapshot, full, envelope } = fixture(type);
    snapshot.records = full.records;
    snapshot.events = full.events;
    envelope.version += 1;
    const local = reports.calculateGoalProgress(goal, snapshot, new Date(now));
    expect(local.evidenceComplete).toBe(false);
    expect(local.achieved).toBeGreaterThan(0);
    expectUnavailable(render(goal, snapshot), type === "production");
  });

  it("keeps authoritative matching totals, excess and uncapped percentages visible without exposing sources", () => {
    const { goal, snapshot, progress } = fixture(type);
    const output = render(goal, snapshot);
    expect(output).toContain(`المتحقق: ${numberText(progress.achieved)}`);
    expect(output).toContain(`الإنجاز: ${numberText(progress.percent!)}%`);
    expect(output).toContain(`الزيادة: ${numberText(progress.excess!)}`);
    expect(output).toContain(`الفرق: ${numberText(progress.difference!)}`);
    expect(output).not.toContain("غير محسوب");
    expect(output).not.toContain(privateReference);
    expect(output).not.toContain("PRIVATE-ACTOR");
  });

  it("preserves genuine local zero values when no derived envelope exists", () => {
    const { goal, snapshot } = fixture(type);
    delete snapshot.goalProgressById;
    const output = render(goal, snapshot);
    expect(output).toContain(`المتحقق: ${numberText(0)}`);
    expect(output).toContain(`الإنجاز: ${numberText(0)}%`);
    expect(output).not.toContain("أدلة التقدم غير مكتملة");
  });
});
