import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as inbox from "../shared/operations-production-inbox";
import * as approval from "../shared/operations-order-approval";

const require = createRequire(import.meta.url);
const at = "2026-12-19T10:00:00Z";
const order: model.OpRecord = {
  id: "order-1",
  reference: "ORDER-1",
  kind: "production_order",
  status: "sent",
  version: 1,
  ownerId: 1,
  assigneeId: 2,
  createdAt: at,
  updatedAt: at,
  data: { sendCount: 1, name: "جورب تنبيه" },
};
function harness() {
  let actor: model.OpActor = {
    id: 2,
    name: "مدير الإنتاج",
    role: "manager",
    department: "production",
    isActive: 1,
  };
  let snapshot: model.OpSnapshot = {
    ...model.EMPTY_OP_STATE(),
    records: [structuredClone(order)],
    staff: [],
    permissions: ["production"],
    serverTime: at,
  };
  const allStates = new Map<string, any[]>();
  let state: any[] = [],
    cursor = 0;
  const react = {
    ...React,
    useState(initial: any) {
      const row = state,
        index = cursor++;
      if (!(index in row))
        row[index] = typeof initial === "function" ? initial() : initial;
      return [
        row[index],
        (value: any) => {
          row[index] = typeof value === "function" ? value(row[index]) : value;
        },
      ];
    },
    useEffect() {},
  };
  const run = vi.fn(),
    push = vi.fn();
  const ui = {
    Page: "Page",
    Card: "Card",
    Row: "Row",
    Button: "Button",
    Notice: "Notice",
    palette: {
      primary: "#123D32",
      muted: "#63746C",
      border: "#DDE5DF",
      surface: "#FFFFFF",
      text: "#172D25",
      danger: "#AA3434",
    },
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      View: "View",
      Text: "Text",
      Pressable: "Pressable",
      ActivityIndicator: "ActivityIndicator",
      useWindowDimensions: () => ({ width: 390, height: 844 }),
      StyleSheet: { create: (value: any) => value },
    },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-router": {
      useLocalSearchParams: () => ({}),
      useRouter: () => ({ push }),
    },
    "@/lib/auth-context": { useAuth: () => ({ user: actor }) },
    "../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "@/lib/operations-client": {
      useOperations: () => ({
        snapshot,
        run,
        reload: vi.fn(),
        loading: false,
        error: "",
      }),
    },
    "@/components/operations-home-activity": {
      DailyActivityCard: "DailyActivityCard",
    },
    "@/shared/operations-production-inbox": inbox,
    "../shared/operations-production-inbox": inbox,
    "@/shared/operations-model": model,
    "@/shared/operations-order-approval": approval,
    "../shared/operations-order-approval": approval,
    "@/components/operations-ui": ui,
    "./operations-ui": ui,
    "./operations-production/batches": { BatchPanel: "BatchPanel" },
    "./operations-production/yarn": { YarnPanel: "YarnPanel" },
    "./operations-production/orders": { OrdersPanel: "OrdersPanel" },
    "./operations-production/stages": { StagesPanel: "StagesPanel" },
    "./operations-production/common": { styles: { panel: {} } },
  };
  function load(path: string) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    const module = { exports: {} as any };
    runInNewContext(output, {
      module,
      exports: module.exports,
      require: (name: string) => {
        if (!(name in deps)) throw new Error(`Unexpected dependency ${name}`);
        return deps[name];
      },
    });
    return module.exports;
  }
  const Home = load("../app/(tabs)/index.tsx").default;
  const Production = load(
    "../components/operations-production.tsx",
  ).ProductionPanel;
  const nodes = (element: any, result: any[] = []): any[] => {
    if (Array.isArray(element)) {
      element.forEach((child) => nodes(child, result));
      return result;
    }
    if (element == null || typeof element !== "object") return result;
    result.push(element);
    nodes(element.props?.children, result);
    if (element.props?.headerActions)
      nodes(element.props.headerActions, result);
    return result;
  };
  const render = (area: "home" | "production") => {
    if (!allStates.has(area)) allStates.set(area, []);
    state = allStates.get(area)!;
    cursor = 0;
    return nodes(
      (area === "home" ? Home : Production)({ snapshot, run, busy: false }),
    );
  };
  const by = (tree: any[], label: string) =>
    tree.find(
      (node) =>
        node.props?.accessibilityLabel === label || node.props?.title === label,
    );
  return {
    render,
    by,
    run,
    push,
    setSnapshot: (next: model.OpSnapshot) => {
      snapshot = next;
    },
    setActor: (next: model.OpActor) => {
      actor = next;
    },
    received: () => {
      snapshot = {
        ...snapshot,
        records: snapshot.records.map((row) => ({
          ...row,
          data: {
            ...row.data,
            receivedAt: at,
            receivedBy: 2,
            receivedSendCount: 1,
          },
        })),
      };
    },
  };
}

describe("actual production custody alert UI", () => {
  it("colors the home production icon red and announces the incoming count only for its recipient", () => {
    const h = harness();
    const button = h.by(h.render("home"), "الإنتاج");
    expect(button.props.accessibilityHint).toContain("1 عهدة جديدة");
    expect(
      button.props
        .style({ pressed: false })
        .some((style: any) => style?.borderColor === "#AA3434"),
    ).toBe(true);
    button.props.onPress();
    expect(h.push).toHaveBeenCalledWith("/operations/production");
    h.setActor({
      id: 3,
      name: "مدير آخر",
      role: "manager",
      department: "production",
      isActive: 1,
    });
    expect(
      h.by(h.render("home"), "الإنتاج").props.accessibilityHint,
    ).not.toContain("عهدة جديدة");
  });
  it("shows the red custody tab in the shared horizontal production toolbar and keeps it red after opening", () => {
    const h = harness();
    let tree = h.render("production");
    expect(
      tree.find((node) => node.type === "BatchPanel").props.headerActions,
    ).toBeTruthy();
    const button = h.by(tree, "عهدة الإنتاج والمواد الخام");
    expect(button.props.danger).toBe(true);
    button.props.onPress();
    tree = h.render("production");
    expect(tree.some((node) => node.type === "YarnPanel")).toBe(true);
    expect(h.by(tree, "عهدة الإنتاج والمواد الخام").props.danger).toBe(true);
    expect(h.run).not.toHaveBeenCalled();
  });
  it("clears both home and tab alerts after confirmed receipt of the dispatch", () => {
    const h = harness();
    h.received();
    expect(
      h.by(h.render("home"), "الإنتاج").props.accessibilityHint,
    ).not.toContain("عهدة جديدة");
    expect(
      h.by(h.render("production"), "عهدة الإنتاج والمواد الخام").props.danger,
    ).toBe(false);
    expect(h.run).not.toHaveBeenCalled();
  });
  it("alerts the assigned qualified marketing manager on orders, never production or an ordinary employee", () => {
    const h = harness();
    const reviewer: model.OpActor = {
      id: 3,
      name: "مدير التسويق",
      role: "manager",
      department: "sales",
      isActive: 1,
    };
    const pending = {
      ...structuredClone(order),
      assigneeId: 3,
      status: "pending_approval",
      data: {
        ...order.data,
        approvalWorkflowVersion: 1,
        approvalManagerId: 3,
        approvalCycle: 1,
        productionAssigneeId: 2,
      },
    };
    h.setActor(reviewer);
    h.setSnapshot({
      ...model.EMPTY_OP_STATE(),
      records: [pending],
      staff: [],
      permissions: ["orders", "production"],
      serverTime: at,
    });
    let tree = h.render("home");
    const orders = h.by(tree, "أمر إنتاج");
    expect(orders.props.accessibilityHint).toContain(
      "1 أمر إنتاج بانتظار تعميدك",
    );
    expect(
      orders.props
        .style({ pressed: false })
        .some((style: any) => style?.borderColor === "#AA3434"),
    ).toBe(true);
    expect(h.by(tree, "الإنتاج").props.accessibilityHint).not.toContain(
      "عهدة جديدة",
    );
    orders.props.onPress();
    expect(h.push).toHaveBeenCalledWith("/operations/orders");
    h.setActor({ ...reviewer, role: "user" });
    tree = h.render("home");
    expect(h.by(tree, "أمر إنتاج").props.accessibilityHint).not.toContain(
      "بانتظار تعميدك",
    );
    h.setActor({ ...reviewer, role: "admin" });
    expect(
      h.by(h.render("home"), "أمر إنتاج").props.accessibilityHint,
    ).not.toContain("بانتظار تعميدك");
    expect(h.run).not.toHaveBeenCalled();
  });
  it("does not count a filed read-only order as an action waiting for the current account", () => {
    const h = harness();
    h.setSnapshot({
      ...model.EMPTY_OP_STATE(),
      records: [
        {
          ...order,
          status: "filed",
          data: { ...order.data, filingStage: "approval" },
        },
      ],
      staff: [],
      permissions: ["orders"],
      serverTime: at,
    });
    expect(
      h
        .render("home")
        .some((node) => node.props?.title === "الإجراءات التي تنتظرني"),
    ).toBe(false);
    expect(h.run).not.toHaveBeenCalled();
  });
});
