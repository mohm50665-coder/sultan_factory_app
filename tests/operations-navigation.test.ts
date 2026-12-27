import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { operationsRedirect } from "../shared/operations-navigation";
import { OP_MODULES } from "../shared/operations-model";
import * as operationsModel from "../shared/operations-model";
import * as productionInbox from "../shared/operations-production-inbox";
import * as orderApproval from "../shared/operations-order-approval";

// Execute the actual screen with inert native components: no browser, API or DB.
const homeSource = readFileSync(new URL("../app/(tabs)/index.tsx", import.meta.url), "utf8");
const homeCode = ts.transpileModule(homeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const require = createRequire(import.meta.url);

function renderHome(width: number, permissions = [...OP_MODULES]) {
  const push = vi.fn();
  const exports: Record<string, any> = {};
  const dependencies: Record<string, any> = {
    react: React,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      View: "View", Text: "Text", Pressable: "Pressable", ActivityIndicator: "ActivityIndicator",
      StyleSheet: { create: (styles: unknown) => styles },
      useWindowDimensions: () => ({ width }),
    },
    "@/components/localized-text": { Text: "Text", useDisplayLanguage: () => "ar" },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-router": { useRouter: () => ({ push }) },
    "@/lib/auth-context": { useAuth: () => ({ user: { id: 1, name: "اختبار", role: "admin" } }) },
    "@/lib/operations-client": {
      useOperations: () => ({ snapshot: { permissions, records: [], events: [] }, loading: false }),
    },
    "@/components/operations-home-activity": { DailyActivityCard: "DailyActivityCard" },
    "@/shared/operations-production-inbox": productionInbox,
    "@/shared/operations-order-approval": orderApproval,
    "@/components/operations-ui": {
      Page: "Page", Card: "Card", Row: "Row", Button: "Button", Notice: "Notice", palette: {},
    },
    "@/shared/operations-model": operationsModel,
  };
  runInNewContext(homeCode, {
    exports,
    require: (name: string) => {
      if (!(name in dependencies)) throw new Error(`Unexpected home dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: "operations-home-screen.js" });
  const elements: React.ReactElement<any>[] = [];
  function visit(node: React.ReactNode) {
    React.Children.forEach(node, child => {
      if (React.isValidElement<{ children?: React.ReactNode }>(child)) {
        elements.push(child);
        visit(child.props.children);
      }
    });
  }
  visit(exports.default());
  const grid = elements.find(element => element.type === "View" && element.props.style?.flexWrap === "wrap");
  const cards = elements.filter(element => element.type === "Pressable" && element.props.accessibilityRole === "button");
  return { grid, cards, push };
}

describe("new operations navigation", () => {
  it("includes the independently requested warehouse while preserving existing modules", () => {
    expect([...OP_MODULES]).toEqual(["planning", "orders", "production", "stages", "sales", "warehouse", "returns", "reports", "kpis"]);
  });
  it.each([
    ["phone", 390, 2],
    ["tablet", 768, 3],
    ["desktop", 1366, 4],
  ] as const)("keeps orders before production in a single RTL %s grid", (_device, width, columns) => {
    const { grid, cards, push } = renderHome(width);
    // With direction RTL, row starts on the right; row-reverse would undo it.
    expect(grid?.props.style).toMatchObject({ direction: "rtl", flexDirection: "row", flexWrap: "wrap" });
    expect(cards.map(card => card.key)).toEqual([...OP_MODULES]);
    expect(cards.map(card => card.props.accessibilityLabel)).toEqual([
      "الأهداف الشهرية", "أمر إنتاج", "الإنتاج", "مراحل التصنيع",
      "المبيعات والتحصيل", "المستودعات", "المرتجعات", "التقارير", "مؤشرات الأداء",
    ]);
    const availableWidth = Math.min(width, 1320) - (width < 600 ? 24 : 40);
    const cardWidth = cards[0].props.style({ pressed: false })[1].width;
    expect(cardWidth * columns + 12 * (columns - 1)).toBeCloseTo(availableWidth);
    cards.forEach(card => card.props.onPress());
    expect(push.mock.calls.map(([route]) => route)).toEqual(OP_MODULES.map(module => `/operations/${module}`));
  });
  it("preserves the production order before production for a permissions subset", () => {
    const { grid, cards } = renderHome(390, ["orders", "production"]);
    expect(grid?.props.style).toMatchObject({ direction: "rtl", flexDirection: "row" });
    expect(cards.map(card => card.key)).toEqual(["orders", "production"]);
  });
  it.each(["production", "sales", "warehouse", "maintenance", "sample-approval", "users-management", "custody-workbench", "comprehensive-admin-panel"])("archives legacy %s for signed-in users", segment => {
    expect(operationsRedirect(segment, true, "admin")).toBe("/(tabs)");
  });
  it.each(["(tabs)", "operations", "profile", "operations-users", "oauth"])("allows the current authenticated %s route", segment => {
    expect(operationsRedirect(segment, true, "user")).toBeNull();
  });
  it("allows unauthenticated password login/registration but not legacy anonymous sample operations", () => {
    expect(operationsRedirect("login", false)).toBeNull();
    expect(operationsRedirect("register", false)).toBeNull();
    expect(operationsRedirect("sample-approval", false)).toBe("/login");
    expect(operationsRedirect("operations", false)).toBe("/login");
  });
  it("allows the admin to add an employee but redirects logged-in staff away from registration", () => {
    expect(operationsRedirect("register", true, "admin")).toBeNull();
    expect(operationsRedirect("register", true, "user")).toBe("/(tabs)");
    expect(operationsRedirect("login", true, "admin")).toBe("/(tabs)");
  });
});
