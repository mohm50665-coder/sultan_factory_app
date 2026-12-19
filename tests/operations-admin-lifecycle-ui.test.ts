import * as stageDeliveryResponse from "../shared/operations-stage-delivery-response";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as lifecycle from "../shared/operations-admin-lifecycle";
import * as tracking from "../shared/operations-order-tracking";
import * as orderInput from "../shared/operations-order-input";
import * as composition from "../shared/operations-order-composition";
import * as timeline from "../shared/operations-order-timeline";
import * as orderMediaHelpers from "../shared/operations-order-media";
import * as cascade from "../shared/operations-order-cascade";
import * as cascadeResponse from "../shared/operations-order-cascade-response";
import * as commercialResponse from "../shared/operations-commercial-response";
import { operationDepartment } from "../shared/operations-engine";
import { readApiJson } from "../lib/api-response";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T07:00:00.000Z";
const admin: OpActor = { id: 1, name: "الأدمن", role: "admin", isActive: 1 };
const reasonLabel = "سبب الحذف أو التعطيل";
const confirmDelete = "تأكيد حذف العمل غير المنفذ";
const confirmDisable = "تأكيد تعطيل العمل مع حفظ آثاره";
const confirmRestore = "تأكيد إعادة تفعيل العمل";
const makeRecord = (overrides: Partial<OpRecord> = {}): OpRecord => ({
  id: "order-1",
  reference: "PO-001",
  kind: "product",
  status: "sent",
  ownerId: 1,
  assigneeId: 2,
  version: 3,
  createdAt: at,
  updatedAt: at,
  data: {
    name: "جوارب رياضية",
    size: "M",
    color: "أبيض",
    colorNumber: "0012",
    pairs: 29,
  },
  ...overrides,
});
const makeSnapshot = (records = [makeRecord()]): OpSnapshot => ({
  revision: 1,
  records,
  events: [],
  movements: [],
  staff: [admin],
  permissions: [...model.OP_MODULES],
  serverTime: at,
  productCatalog: [],
});
const savedRecord = (record: OpRecord, command: OpCommand): OpRecord => ({
  ...record,
  version: record.version + 1,
  updatedAt: at,
  data: {
    ...record.data,
    adminLifecycle: {
      state:
        command.action === "record.delete"
          ? "deleted"
          : command.action === "record.disable"
            ? "disabled"
            : "active",
      reason: command.data.reason,
      signature: command.data.signature,
      at,
      by: admin.id,
      byName: admin.name,
    },
  },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Actual lifecycle component + actual useAction + actual useOperations/operationsCall.
 * Only native controls/auth/session and the fetch boundary are inert substitutes.
 * No browser, DB, live API, SDK build, source writes, or test-data persistence.
 */
function harness(
  initial = makeSnapshot(),
  initialActor: OpActor | null = admin,
) {
  let actor = initialActor;
  let authLoading = false;
  let server = structuredClone(initial);
  let route = "orders";
  let commandResult: ((command: OpCommand) => Promise<any>) | undefined;
  let capturedClient: any;
  const states = new Map<string, any[]>();
  const effects: (() => any)[] = [];
  let current: any[] = [];
  let cursor = 0;
  const react = {
    ...React,
    useState: (initial: any) => {
      const list = current;
      const index = cursor++;
      if (!(index in list))
        list[index] = typeof initial === "function" ? initial() : initial;
      return [
        list[index],
        (next: any) => {
          list[index] = typeof next === "function" ? next(list[index]) : next;
        },
      ];
    },
    useRef: (initial: any) => {
      const index = cursor++;
      if (!(index in current)) current[index] = { current: initial };
      return current[index];
    },
    useCallback: (callback: any, deps: any[]) => {
      const index = cursor++;
      const previous = current[index];
      if (!previous || deps.some((value, i) => value !== previous.deps[i]))
        current[index] = { callback, deps };
      return current[index].callback;
    },
    useEffect: (effect: () => any, deps?: any[]) => {
      const index = cursor++;
      const old = current[index];
      if (!old || !deps || deps.some((item, i) => item !== old[i]))
        effects.push(effect);
      current[index] = deps;
    },
  };
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const endpoint = url.split("/api/trpc/")[1].split("?")[0];
    if (endpoint === "operations.snapshot")
      return Response.json({ result: { data: { json: server } } });
    if (endpoint !== "operations.command")
      throw new Error(`Unexpected endpoint ${endpoint}`);
    const command: OpCommand = JSON.parse(String(init.body)).json;
    const result = commandResult
      ? await commandResult(command)
      : (() => {
          if (command.action === "order.deleteCascade") {
            const result = cascade.executeProductionOrderDeletion(
              server,
              cascade.productionOrderDeletionPlan(server, command.id!),
              command,
              admin,
              at,
              command.data.reason,
              command.data.signature,
            );
            server = { ...server, ...result.state };
            return { ...result, snapshot: server };
          }
          const record = savedRecord(
            server.records.find((item) => item.id === command.id)!,
            command,
          );
          server = {
            ...server,
            revision: server.revision + 1,
            records: server.records.map((item) =>
              item.id === record.id ? record : item,
            ),
          };
          return { record, snapshot: server };
        })();
    return Response.json({ result: { data: { json: result } } });
  });
  const controls = Object.fromEntries(
    [
      "Button",
      "Card",
      "Field",
      "Notice",
      "Row",
      "Select",
      "Signature",
      "Page",
    ].map((name) => [name, name]),
  );
  controls.palette = {
    primary: "#123D32",
    text: "#172D25",
    muted: "#63746C",
    accent: "#B8944D",
    border: "#DDE5DF",
  } as any;
  const panelNames = [
    "OrdersPanel",
    "ProductionPanel",
    "StagesPanel",
    "PlanningPanel",
    "SalesPanel",
    "WarehousePanel",
    "ReturnsPanel",
    "ReportsPanel",
    "KpisPanel",
  ];
  const dependencies: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      Text: "Text",
      View: "View",
      Pressable: "Pressable",
      ActivityIndicator: "ActivityIndicator",
      Image: "Image",
      StyleSheet: { create: (value: any) => value },
      FlatList: ({ data, renderItem, ListEmptyComponent }: any) =>
        data.length
          ? data.map((item: any, index: number) =>
              React.createElement(
                React.Fragment,
                { key: item.id ?? index },
                renderItem({ item, index }),
              ),
            )
          : (ListEmptyComponent ?? null),
    },
    "@/lib/auth-context": {
      useAuth: () => ({ user: actor, isLoading: authLoading }),
    },
    "../../lib/auth-context": {
      useAuth: () => ({ user: actor, isLoading: authLoading }),
    },
    "@/shared/operations-model": model,
    "../../shared/operations-stage-delivery-response": stageDeliveryResponse,
    "@/shared/operations-stage-delivery-response": stageDeliveryResponse,
    "../../shared/operations-model": model,
    "../../shared/operations-order-cascade": cascade,
    "../../shared/operations-order-cascade-response": cascadeResponse,
    "@/shared/operations-order-cascade-response": cascadeResponse,
    "@/shared/operations-commercial-response": commercialResponse,
    "@/shared/operations-admin-lifecycle": lifecycle,
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-input": orderInput,
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-order-media": orderMediaHelpers,
    "../../shared/operations-engine": { operationDepartment },
    "./operations-ui": controls,
    "../operations-ui": controls,
    "@/components/operations-ui": controls,
    "@/constants/oauth": { getApiBaseUrl: () => "https://isolated.invalid" },
    "@/lib/local-session": {
      getLocalSessionId: async () => "isolated-session",
    },
    "@/lib/api-response": { readApiJson },
    "expo-router": {
      useLocalSearchParams: () => ({ module: route }),
      useRouter: () => ({ replace: vi.fn() }),
    },
    "../(tabs)/index": {
      MODULE_DETAILS: Object.fromEntries(
        model.OP_MODULES.map((name) => [name, { label: name }]),
      ),
    },
    "@/components/operations-production": Object.fromEntries(
      panelNames.map((name) => [name, name]),
    ),
    "@/components/operations-commercial": Object.fromEntries(
      panelNames.map((name) => [name, name]),
    ),
    "@/components/operations-reports": Object.fromEntries(
      panelNames.map((name) => [name, name]),
    ),
    "@/components/operations-correction": {
      OperationsCorrection: "OperationsCorrection",
    },
  };
  const cache: Record<string, any> = {};
  function load(file: string): any {
    if (cache[file]) return cache[file];
    const exports: Record<string, any> = {};
    cache[file] = exports;
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    runInNewContext(
      code,
      {
        exports,
        Error,
        Date,
        JSON,
        AbortController,
        setTimeout,
        clearTimeout,
        fetch,
        crypto: { randomUUID: () => "ui-isolated-key" },
        require: (dependency: string) => {
          if (dependency in dependencies) return dependencies[dependency];
          if (dependency === "./operations-production/common")
            return load("components/operations-production/common.tsx");
          if (dependency === "./common")
            return load("components/operations-production/common.tsx");
          if (dependency === "./operations-production/order-deletion")
            return load("components/operations-production/order-deletion.tsx");
          if (
            ["@/lib/operations-client", "../../lib/operations-client"].includes(
              dependency,
            )
          )
            return load("lib/operations-client.tsx");
          if (dependency === "@/components/operations-admin-lifecycle")
            return { OperationsAdminLifecycle: "OperationsAdminLifecycle" };
          throw new Error(`Unexpected dependency in ${file}: ${dependency}`);
        },
      },
      { filename: file },
    );
    return exports;
  }
  function Host() {
    const client = load("lib/operations-client.tsx").useOperations();
    capturedClient = client;
    return client.snapshot
      ? React.createElement(
          load("components/operations-admin-lifecycle.tsx")
            .OperationsAdminLifecycle,
          {
            snapshot: client.snapshot,
            run: client.run,
            busy: client.busy,
            module: route,
          },
        )
      : null;
  }
  function render(root = false) {
    const elements: React.ReactElement<any>[] = [];
    function visit(node: any, path: string) {
      React.Children.forEach(node, (element, index) => {
        if (!React.isValidElement<any>(element)) return;
        const next = `${path}/${element.key ?? index}`;
        if (typeof element.type === "function") {
          current = states.get(next) ?? [];
          states.set(next, current);
          cursor = 0;
          visit((element.type as any)(element.props), `${next}/component`);
        } else {
          elements.push(element);
          visit(element.props.children, next);
        }
      });
    }
    visit(
      React.createElement(
        root ? load("app/operations/[module].tsx").default : Host,
      ),
      "root",
    );
    while (effects.length) effects.shift()!();
    return elements;
  }
  async function boot(root = false) {
    render(root);
    await settle();
    return render(root);
  }
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const press = async (title: string) => {
    const result = button(render(), title).props.onPress();
    await result;
    await settle();
    render();
  };
  const commands = () =>
    fetch.mock.calls
      .filter(([url]) => url.includes("operations.command"))
      .map(([, init]) => JSON.parse(String(init.body)).json as OpCommand);
  const snapshotCalls = () =>
    fetch.mock.calls.filter(([url]) => url.includes("operations.snapshot"))
      .length;
  async function open(id = initial.records[0]?.id) {
    await boot();
    await press("حذف أو تعطيل عمل");
    if (id) change("Select", "العمل المطلوب إدارته", id);
  }
  function fill(operation = "disable") {
    change("Select", "الإجراء الإداري", operation);
    change("Field", reasonLabel, "  إجراء إداري مسبب  ");
    change("Signature", undefined, "new-signature");
  }
  return {
    load,
    render,
    boot,
    press,
    change,
    commands,
    snapshotCalls,
    open,
    fill,
    fetch,
    client: () => capturedClient,
    setActor: (next: OpActor | null) => {
      actor = next;
    },
    setAuthLoading: (value: boolean) => {
      authLoading = value;
    },
    setRoute: (next: string) => {
      route = next;
    },
    setServer: (next: OpSnapshot) => {
      server = next;
    },
    server: () => server,
    respond: (handler: (command: OpCommand) => Promise<any>) => {
      commandResult = handler;
    },
  };
}
type Elements = React.ReactElement<any>[];
function control(elements: Elements, type: string, label?: string) {
  const found = elements.find(
    (element) =>
      element.type === type && (!label || element.props.label === label),
  );
  expect(found, `Control ${type} ${label ?? ""}`).toBeDefined();
  return found!;
}
function button(elements: Elements, title: string) {
  const found = elements.find(
    (element) =>
      (element.type === "Button" && element.props.title === title) ||
      (element.type === "Pressable" &&
        element.props.accessibilityLabel?.startsWith(`${title} أمر الإنتاج `)),
  );
  expect(found, `Button ${title}`).toBeDefined();
  return found!;
}
function hasButton(elements: Elements, title: string) {
  return elements.some(
    (element) => element.type === "Button" && element.props.title === title,
  );
}
function text(elements: Elements): string {
  const flatten = (node: any): string =>
    React.Children.toArray(node)
      .map((item) =>
        React.isValidElement(item)
          ? flatten((item as React.ReactElement<any>).props.children)
          : String(item),
      )
      .join("");
  return elements
    .map((element) =>
      element.type === "Text"
        ? flatten(element.props.children)
        : element.type === "Notice"
          ? element.props.text
          : element.type === "Card"
            ? element.props.title
            : "",
    )
    .join("\n");
}

describe("admin lifecycle actual UI and actual action/client hooks", () => {
  it.each([
    null,
    { ...admin, role: "manager" },
    { ...admin, role: "supervisor" },
    { ...admin, role: "user" },
    { ...admin, isActive: 0 },
    { ...admin, isActive: undefined },
  ])(
    "hides administration from non-active admins %j without commands",
    async (actor) => {
      const ui = harness(makeSnapshot(), actor);
      await ui.boot();
      expect(hasButton(ui.render(), "حذف أو تعطيل عمل")).toBe(false);
      expect(ui.commands()).toEqual([]);
    },
  );
  it("hides the panel during auth verification and blocks stale handlers after identity changes", async () => {
    const ui = harness();
    await ui.open();
    ui.fill("delete");
    await ui.press("مراجعة الإجراء");
    const oldConfirm = button(ui.render(), confirmDelete).props.onPress;
    ui.setActor({ ...admin, role: "manager" });
    expect(ui.render()).toHaveLength(0);
    // A live authorization change invalidates the draft fingerprint before a stale callback can submit.
    await oldConfirm();
    expect(ui.commands()).toEqual([]);
    ui.setActor(admin);
    ui.setAuthLoading(true);
    expect(ui.render()).toHaveLength(0);
  });
  it("does no command on open, filling or review; sends only a signed final delete with id/version", async () => {
    const ui = harness();
    await ui.open();
    expect(ui.commands()).toEqual([]);
    expect(text(ui.render())).toContain("29 زوج · 2 درزن و5 زوج");
    expect(text(ui.render())).toContain("0012");
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    ui.change("Field", reasonLabel, "سبب فقط");
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    ui.change("Signature", undefined, "new-signature");
    ui.change("Select", "الإجراء الإداري", "delete");
    await ui.press("مراجعة الإجراء");
    expect(ui.commands()).toEqual([]);
    expect(text(ui.render())).toContain(
      "تأكيد الإجراء الإداري — مراجعة نهائية",
    );
    expect(text(ui.render())).toContain("الحذف نهائي");
    await ui.press(confirmDelete);
    expect(ui.commands()).toHaveLength(1);
    expect(ui.commands()[0]).toMatchObject({
      action: "record.delete",
      id: "order-1",
      version: 3,
      data: { reason: "سبب فقط", signature: "new-signature" },
    });
    expect(text(ui.render())).toContain("تم تأكيد الإجراء الإداري");
    expect(lifecycle.adminLifecycleState(ui.client().snapshot.records[0])).toBe(
      "deleted",
    );
    expect(
      lifecycle.operationalSnapshot(ui.client().snapshot).records,
    ).toHaveLength(0);
    ui.change("Select", "حالة الأعمال", "deleted");
    ui.change("Select", "العمل المطلوب إدارته", "order-1");
    expect(text(ui.render())).toContain("أرشيف الحذف");
    expect(text(ui.render())).toContain("سبب فقط");
    expect(text(ui.render())).toContain("المنفذ: الأدمن");
    expect(text(ui.render())).toContain("الإصدار: 4");
    expect(text(ui.render())).toContain("تاريخ الأصل");
    expect(hasButton(ui.render(), confirmRestore)).toBe(false);
    expect(ui.snapshotCalls()).toBe(1);
  });
  it.each(["id", "operation", "reason", "signature"])(
    "invalidates final confirmation when %s changes, including stale callbacks",
    async (field) => {
      const second = makeRecord({ id: "order-2", reference: "PO-002" });
      const ui = harness(makeSnapshot([makeRecord(), second]));
      await ui.open();
      ui.fill("delete");
      await ui.press("مراجعة الإجراء");
      const oldConfirm = button(ui.render(), confirmDelete).props.onPress;
      if (field === "id")
        ui.change("Select", "العمل المطلوب إدارته", second.id);
      if (field === "operation")
        ui.change("Select", "الإجراء الإداري", "disable");
      if (field === "reason") ui.change("Field", reasonLabel, "سبب مختلف");
      if (field === "signature")
        ui.change("Signature", undefined, "another-signature");
      await oldConfirm();
      expect(ui.commands()).toEqual([]);
      expect(hasButton(ui.render(), confirmDelete)).toBe(false);
      expect(hasButton(ui.render(), "مراجعة الإجراء")).toBe(true);
      expect(control(ui.render(), "Signature").props.value).toBe(
        field === "signature" ? "another-signature" : "new-signature",
      );
    },
  );
  it("binds review to the record version and refuses a now-executed deletion", async () => {
    const ui = harness();
    await ui.open();
    ui.fill("delete");
    await ui.press("مراجعة الإجراء");
    const newer = makeRecord({ version: 4 });
    ui.setServer(makeSnapshot([newer]));
    await ui.client().reload();
    expect(hasButton(ui.render(), confirmDelete)).toBe(false);
    expect(hasButton(ui.render(), "مراجعة الإجراء")).toBe(true);
    ui.setServer(
      makeSnapshot([
        newer,
        makeRecord({
          id: "batch-1",
          kind: "batch",
          reference: "B-001",
          data: { orderId: "order-1" },
        }),
      ]),
    );
    await ui.client().reload();
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    expect(text(ui.render())).toContain("B-001");
    expect(ui.commands()).toEqual([]);
  });
  it("cannot delete executed work but offers disable; preserves movements/status and explains dependent blocking", async () => {
    const order = makeRecord();
    const batch = makeRecord({
      id: "batch-1",
      reference: "B-001",
      kind: "batch",
      status: "running",
      data: {
        orderId: order.id,
        name: "جوارب منفذة",
        size: "S",
        color: "أسود",
        firstPairs: 24,
        secondPairs: 5,
      },
    });
    const snapshot = makeSnapshot([order, batch]);
    snapshot.movements = [
      {
        id: "m-1",
        recordId: batch.id,
        batchId: batch.id,
        at,
        key: "movement",
        name: "جوارب منفذة",
        size: "S",
        color: "أسود",
        barcode: "TRACK",
        grade: "first",
        type: "in",
        pairs: 29,
        actorId: 1,
      },
    ];
    const ui = harness(snapshot);
    await ui.open();
    ui.fill("delete");
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    await ui.press("مراجعة الإجراء");
    expect(ui.commands()).toEqual([]);
    expect(text(ui.render())).toContain("B-001");
    expect(text(ui.render())).toContain("التعطيل مع حفظ الآثار متاح");
    ui.change("Select", "الإجراء الإداري", "disable");
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(false);
    await ui.press("مراجعة الإجراء");
    expect(text(ui.render())).toContain(
      "يتوقف العمل عليها ما دام أصلها معطلًا",
    );
    await ui.press(confirmDisable);
    expect(ui.commands()[0].action).toBe("record.disable");
    expect(ui.client().snapshot.movements).toEqual(snapshot.movements);
    expect(ui.client().snapshot.records[0].status).toBe("sent");
    expect(lifecycle.operationalSnapshot(ui.client().snapshot).records).toEqual(
      [],
    );
    ui.change("Select", "حالة الأعمال", "disabled");
    ui.change("Select", "العمل المطلوب إدارته", order.id);
    expect(
      control(ui.render(), "Select", "الإجراء الإداري").props.options,
    ).toEqual([{ label: "إعادة تفعيل العمل", value: "restore" }]);
    ui.fill("restore");
    await ui.press("مراجعة الإجراء");
    await ui.press(confirmRestore);
    expect(ui.commands()[1].action).toBe("record.restore");
    expect(ui.commands()[1].version).toBe(4);
    expect(
      lifecycle
        .operationalSnapshot(ui.client().snapshot)
        .records.map((item: OpRecord) => item.id),
    ).toEqual([order.id, batch.id]);
  });
  it("requires a reason and fresh signature for restore and never offers restore for deleted work", async () => {
    const disabled = savedRecord(makeRecord(), {
      key: "x",
      action: "record.disable",
      data: { reason: "قديم", signature: "old" },
    });
    const deleted = savedRecord(
      makeRecord({ id: "deleted-1", reference: "PO-DELETED" }),
      {
        key: "x",
        action: "record.delete",
        data: { reason: "أرشفة نهائية", signature: "old" },
      },
    );
    const ui = harness(makeSnapshot([disabled, deleted]));
    await ui.open("");
    ui.change("Select", "حالة الأعمال", "disabled");
    ui.change("Select", "العمل المطلوب إدارته", disabled.id);
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    expect(control(ui.render(), "Signature").props.value).toBe("");
    ui.change("Field", reasonLabel, "  ");
    ui.change("Signature", undefined, "new");
    expect(button(ui.render(), "مراجعة الإجراء").props.disabled).toBe(true);
    ui.change("Select", "حالة الأعمال", "deleted");
    ui.change("Select", "العمل المطلوب إدارته", deleted.id);
    expect(text(ui.render())).toContain("أرشفة نهائية");
    expect(ui.render().some((item) => item.type === "Signature")).toBe(false);
    expect(
      ui
        .render()
        .some(
          (item) =>
            item.type === "Select" && item.props.label === "الإجراء الإداري",
        ),
    ).toBe(false);
    expect(ui.commands()).toEqual([]);
  });
  it("searches references, Arabic kinds, product identity and quantities, with explicit module/all scope", async () => {
    const order = makeRecord();
    const sale = makeRecord({
      id: "sale-1",
      reference: "SALE-002",
      kind: "sales_order",
      data: {
        lines: [{ name: "جوارب أطفال", size: "XXS", color: "أحمر", pairs: 13 }],
      },
    });
    const ui = harness(makeSnapshot([order, sale]));
    await ui.open("");
    const options = () =>
      control(ui.render(), "Select", "العمل المطلوب إدارته").props.options;
    expect(options().map((item: any) => item.value)).toEqual(["", order.id]);
    ui.change("Select", "نطاق الأعمال", "all");
    expect(options()).toHaveLength(3);
    for (const term of [
      "SALE-002",
      "طلب بيع",
      "جوارب أطفال",
      "XXS",
      "أحمر",
      "13 زوج",
    ]) {
      ui.change("Field", "بحث في الأعمال", term);
      expect(options().map((item: any) => item.value)).toEqual(["", sale.id]);
    }
    expect(options()[1].label).toContain("1 درزن و1 زوج");
    expect(ui.commands()).toEqual([]);
    for (const module of ["reports", "kpis"]) {
      const all = harness(makeSnapshot([order, sale]));
      all.setRoute(module);
      await all.open("");
      expect(
        control(all.render(), "Select", "نطاق الأعمال").props.options,
      ).toEqual([{ label: "جميع الوحدات", value: "all" }]);
      expect(
        control(all.render(), "Select", "العمل المطلوب إدارته").props.options,
      ).toHaveLength(3);
    }
  });
  it("displays the administrative event history with reason, actor, time and version", async () => {
    const snapshot = makeSnapshot();
    snapshot.events = [
      {
        id: "event-1",
        recordId: "order-1",
        recordKind: "production_order",
        key: "x",
        at,
        actorId: 1,
        actorName: "أدمن سابق",
        version: 2,
        action: "record.disable",
        snapshot: { adminLifecycle: { reason: "مراجعة قديمة" } },
      },
    ];
    const ui = harness(snapshot);
    await ui.open();
    expect(text(ui.render())).toContain("مراجعة قديمة");
    expect(text(ui.render())).toContain("أدمن سابق");
    expect(text(ui.render())).toContain("الإصدار: 2");
  });
  it.each([
    "missing",
    "id",
    "state",
    "actor",
    "actorName",
    "reason",
    "signature",
    "version",
    "at",
  ])(
    "keeps the signed draft and rejects incomplete/mismatched result %s",
    async (fault) => {
      const ui = harness();
      await ui.open();
      ui.fill("delete");
      await ui.press("مراجعة الإجراء");
      ui.respond(async (command) => {
        if (fault === "missing") return {};
        const record = savedRecord(makeRecord(), command);
        const value = record.data.adminLifecycle;
        if (fault === "id") record.id = "somebody-else";
        if (fault === "state") value.state = "active";
        if (fault === "actor") value.by = 999;
        if (fault === "actorName") value.byName = "شخص آخر";
        if (fault === "reason") value.reason = "سبب آخر";
        if (fault === "signature") value.signature = "old";
        if (fault === "version") record.version = 3;
        if (fault === "at") value.at = "not-a-time";
        return { record, snapshot: makeSnapshot() };
      });
      await ui.press(confirmDelete);
      expect(ui.commands()).toHaveLength(1);
      expect(text(ui.render())).toContain("تعذر تأكيد الإجراء");
      expect(text(ui.render())).not.toContain("تم تأكيد الإجراء الإداري");
      expect(control(ui.render(), "Field", reasonLabel).props.value).toBe(
        "  إجراء إداري مسبب  ",
      );
      expect(control(ui.render(), "Signature").props.value).toBe(
        "new-signature",
      );
    },
  );
  it("preserves signature on rejection, prevents double submits and retains the retry command key", async () => {
    const ui = harness();
    await ui.open();
    ui.fill("disable");
    await ui.press("مراجعة الإجراء");
    ui.respond(async () => {
      throw new Error("تعذر الاتصال");
    });
    await ui.press(confirmDisable);
    expect(text(ui.render())).toContain("تعذر الاتصال");
    expect(control(ui.render(), "Signature").props.value).toBe("new-signature");
    let finish: ((result: any) => void) | undefined;
    ui.respond(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const confirm = button(ui.render(), confirmDisable).props.onPress;
    const first = confirm();
    const duplicate = confirm();
    await settle();
    expect(ui.commands()).toHaveLength(2);
    expect(button(ui.render(), confirmDisable).props.disabled).toBe(true);
    const command = ui.commands()[1];
    expect(command.key).toBe(ui.commands()[0].key);
    finish!({
      record: savedRecord(makeRecord(), command),
      snapshot: makeSnapshot([savedRecord(makeRecord(), command)]),
    });
    await Promise.all([first, duplicate]);
    await settle();
    expect(ui.commands()).toHaveLength(2);
    expect(text(ui.render())).toContain("تم تأكيد الإجراء الإداري");
  });
  it("refreshes the actual client snapshot when a valid response omits its snapshot", async () => {
    const ui = harness();
    await ui.open();
    ui.fill("delete");
    await ui.press("مراجعة الإجراء");
    ui.respond(async (command) => {
      const record = savedRecord(makeRecord(), command);
      ui.setServer(makeSnapshot([record]));
      return { record };
    });
    await ui.press(confirmDelete);
    expect(ui.snapshotCalls()).toBe(2);
    expect(lifecycle.adminLifecycleState(ui.client().snapshot.records[0])).toBe(
      "deleted",
    );
    expect(text(ui.render())).toContain("تم تأكيد الإجراء الإداري");
  });
  it("blocks administrative confirmation while another real client command is busy", async () => {
    const ui = harness();
    await ui.open();
    ui.fill("delete");
    await ui.press("مراجعة الإجراء");
    let finish: ((result: any) => void) | undefined;
    ui.respond(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const other = ui
      .client()
      .run({ key: "other-command", action: "unrelated.action", data: {} });
    await settle();
    expect(button(ui.render(), confirmDelete).props.disabled).toBe(true);
    await ui.press(confirmDelete);
    expect(ui.commands()).toHaveLength(1);
    finish!({ snapshot: makeSnapshot() });
    await other;
    expect(button(ui.render(), confirmDelete).props.disabled).toBe(false);
    expect(control(ui.render(), "Signature").props.value).toBe("new-signature");
  });
});

describe("module root raw/operational snapshot boundaries", () => {
  it("suppresses the unverified generic success for lifecycle commands, preserving it for normal actions", async () => {
    const ui = harness();
    const elements = await ui.boot(true);
    const management = control(elements, "OperationsAdminLifecycle");
    ui.respond(async () => ({ snapshot: makeSnapshot() }));
    await management.props.run({
      key: "incomplete-result",
      action: "record.delete",
      id: "order-1",
      version: 3,
      data: { reason: "سبب", signature: "signature" },
    });
    expect(text(ui.render(true))).not.toContain(
      "تم حفظ الإجراء وتحديث صندوق المسؤول بنجاح",
    );
    const normal = control(ui.render(true), "OrdersPanel");
    await normal.props.run({
      key: "normal",
      action: "order.receive",
      id: "order-1",
      version: 3,
      data: { signature: "signature" },
    });
    expect(text(ui.render(true))).toContain(
      "تم حفظ الإجراء وتحديث صندوق المسؤول بنجاح",
    );
  });
  it.each([
    "yarn.submit",
    "yarn.warehouseReceive",
    "yarn.issue",
    "yarn.receive",
    "batch.startGroup",
    "batch.finishAndSend",
    "machine.syncApproved",
  ])(
    "leaves success confirmation to the responsible panel for %s",
    async (action) => {
      const ui = harness();
      const elements = await ui.boot(true);
      const panel = control(elements, "OrdersPanel");
      ui.respond(async () => ({
        record: makeRecord(),
        state: makeSnapshot(),
        snapshot: makeSnapshot(),
        idempotent: false,
      }));
      await panel.props.run({ key: "panel-confirmed", action, data: {} });
      expect(text(ui.render(true))).not.toContain(
        "تم حفظ الإجراء وتحديث صندوق المسؤول بنجاح",
      );
    },
  );
  it.each(model.OP_MODULES)(
    "passes the correct snapshot to %s without filtering reporting/admin/correction history",
    async (module) => {
      const active = makeRecord();
      const disabled = savedRecord(
        makeRecord({ id: "disabled", reference: "PO-DISABLED" }),
        {
          action: "record.disable",
          key: "x",
          data: { reason: "توقف", signature: "s" },
        },
      );
      const snapshot = makeSnapshot([active, disabled]);
      snapshot.productCatalog = [
        makeRecord({ id: "product-active", kind: "product" }),
        savedRecord(makeRecord({ id: "product-disabled", kind: "product" }), {
          action: "record.disable",
          key: "x",
          data: { reason: "توقف", signature: "s" },
        }),
      ];
      const ui = harness(snapshot);
      ui.setRoute(module);
      const elements = await ui.boot(true);
      const panelName = {
        planning: "PlanningPanel",
        orders: "OrdersPanel",
        production: "ProductionPanel",
        stages: "StagesPanel",
        sales: "SalesPanel",
        warehouse: "WarehousePanel",
        returns: "ReturnsPanel",
        reports: "ReportsPanel",
        kpis: "KpisPanel",
      }[module];
      const panel = control(elements, panelName);
      const management = control(elements, "OperationsAdminLifecycle");
      const correction = control(elements, "OperationsCorrection");
      expect(management.props.snapshot).toBe(correction.props.snapshot);
      expect(management.props.snapshot.records).toHaveLength(2);
      expect(management.props.snapshot.productCatalog).toHaveLength(2);
      if (["production", "orders", "sales", "warehouse"].includes(module)) {
        expect(panel.props.accountingSnapshot).toBe(management.props.snapshot);
        expect(panel.props.accountingSnapshot.records).toHaveLength(2);
      } else {
        expect(panel.props.accountingSnapshot).toBeUndefined();
      }
      expect(elements.indexOf(management)).toBeLessThan(
        elements.indexOf(panel),
      );
      if (["reports", "kpis"].includes(module))
        expect(panel.props.snapshot).toBe(management.props.snapshot);
      else {
        expect(
          panel.props.snapshot.records.map((item: OpRecord) => item.id),
        ).toEqual([active.id]);
        expect(
          panel.props.snapshot.productCatalog.map((item: OpRecord) => item.id),
        ).toEqual(["product-active"]);
        expect(panel.props.snapshot.events).toBe(
          management.props.snapshot.events,
        );
        expect(panel.props.snapshot.movements).toBe(
          management.props.snapshot.movements,
        );
      }
      expect(ui.commands()).toEqual([]);
    },
  );
});

/** The order exception uses the same real reusable component and real client as the card. */
describe("admin lifecycle production-order cascade exception", () => {
  const finalTitle = "تأكيد الحذف النهائي لأمر الإنتاج وتوابعه";
  const success = "تم حذف أمر الإنتاج وجميع عملياته المرتبطة بنجاح";
  function facts() {
    const order = makeRecord({ kind: "production_order", status: "completed" });
    const batch = makeRecord({
      id: "batch-1",
      reference: "B-001",
      kind: "batch",
      status: "finished",
      data: { orderId: order.id, adminLifecycle: { state: "disabled" } },
    });
    const snapshot = makeSnapshot([order, batch]);
    snapshot.productCatalog = [
      makeRecord({ id: "catalog-1", kind: "product" }),
    ];
    return { order, batch, snapshot };
  }
  async function reviewed(initial = facts().snapshot) {
    const ui = harness(initial);
    await ui.open();
    expect(hasButton(ui.render(), "تأكيد حذف العمل غير المنفذ")).toBe(false);
    expect(text(ui.render())).not.toContain("الحذف غير متاح:");
    await ui.press("حذف");
    ui.change("Field", "سبب حذف أمر الإنتاج", "سبب كامل");
    ui.change("Signature", undefined, "new-cascade-signature");
    await ui.press("مراجعة الحذف الكامل");
    return ui;
  }
  it("deletes completed orders and disabled production children instead of suggesting the obsolete execution blocker", async () => {
    const ui = await reviewed();
    expect(ui.commands()).toEqual([]);
    expect(text(ui.render())).toContain("دفعات الإنتاج: 1");
    expect(text(ui.render())).not.toContain(
      "استخدم التعطيل لمنع إجراء جديد دون عكس الآثار",
    );
    await ui.press(finalTitle);
    expect(ui.commands()).toHaveLength(1);
    expect(ui.commands()[0]).toMatchObject({
      action: "order.deleteCascade",
      version: 3,
      data: {
        confirmCascade: true,
        expectedRevision: 1,
        reason: "سبب كامل",
        signature: "new-cascade-signature",
      },
    });
    expect(text(ui.render())).toContain(success);
    expect(
      ui.client().snapshot.records.some((r: OpRecord) => r.id === "batch-1"),
    ).toBe(false);
    expect(ui.client().snapshot.productCatalog).toHaveLength(1);
  });
  it("keeps client snapshot/catalog and signed draft on an incomplete reply, reuses the key, and validates an idempotent retry", async () => {
    const before = facts().snapshot;
    const ui = await reviewed(before);
    let committed:
      | ReturnType<typeof cascade.executeProductionOrderDeletion>
      | undefined;
    ui.respond(async (command) => {
      committed = cascade.executeProductionOrderDeletion(
        before,
        cascade.productionOrderDeletionPlan(before, command.id!),
        command,
        admin,
        at,
        command.data.reason,
        command.data.signature,
      );
      ui.setServer({ ...before, ...committed.state });
      return { record: committed.record, idempotent: false }; // response lost the committed snapshot
    });
    await ui.press(finalTitle);
    expect(ui.commands()).toHaveLength(1);
    expect(ui.client().snapshot.revision).toBe(before.revision);
    expect(ui.client().snapshot.records).toHaveLength(2);
    expect(ui.client().snapshot.productCatalog).toEqual(before.productCatalog);
    expect(control(ui.render(), "Signature").props.value).toBe(
      "new-cascade-signature",
    );
    expect(text(ui.render())).not.toContain(success);
    ui.respond(async () => ({
      ...committed!,
      idempotent: true,
      snapshot: { ...before, ...committed!.state, productCatalog: undefined },
    }));
    await ui.press(finalTitle);
    expect(ui.commands()).toHaveLength(2);
    expect(ui.commands()[1].key).toBe(ui.commands()[0].key);
    expect(ui.client().snapshot.productCatalog).toEqual(before.productCatalog);
    expect(text(ui.render())).toContain("تم تنفيذه مسبقًا");
    expect(text(ui.render())).not.toContain(success);
  });
  it("invalidates a reviewed cascade when raw snapshot revision changes without changing the root version", async () => {
    const initial = facts().snapshot;
    const ui = await reviewed(initial);
    const stale = button(ui.render(), finalTitle).props.onPress;
    ui.setServer({ ...initial, revision: 2 });
    await ui.client().reload();
    ui.render();
    await stale();
    expect(ui.commands()).toEqual([]);
    expect(hasButton(ui.render(), finalTitle)).toBe(false);
    expect(button(ui.render(), "مراجعة الحذف الكامل").props.disabled).toBe(
      false,
    );
  });
});

describe("admin cascade late receipt selection isolation", () => {
  it("does not clear a newly selected order when a previous order deletion finishes", async () => {
    const first = makeRecord({ kind: "production_order", status: "completed" });
    const second = makeRecord({
      id: "order-other",
      reference: "PO-OTHER",
      kind: "production_order",
    });
    const initial = makeSnapshot([first, second]);
    const ui = harness(initial);
    await ui.open(first.id);
    await ui.press("حذف");
    ui.change("Field", "سبب حذف أمر الإنتاج", "سبب معتمد");
    ui.change("Signature", undefined, "signed");
    await ui.press("مراجعة الحذف الكامل");
    let finish!: (result: any) => void;
    ui.respond(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = button(
      ui.render(),
      "تأكيد الحذف النهائي لأمر الإنتاج وتوابعه",
    ).props.onPress();
    await settle();
    ui.change("Select", "العمل المطلوب إدارته", second.id);
    ui.render();
    const command = ui.commands()[0];
    const result = cascade.executeProductionOrderDeletion(
      initial,
      cascade.productionOrderDeletionPlan(initial, first.id),
      command,
      admin,
      at,
      command.data.reason,
      command.data.signature,
    );
    finish({ ...result, snapshot: { ...initial, ...result.state } });
    await pending;
    await settle();
    expect(
      control(ui.render(), "Select", "العمل المطلوب إدارته").props.value,
    ).toBe(second.id);
    expect(text(ui.render())).not.toContain(
      "تم حذف أمر الإنتاج وجميع عملياته المرتبطة بنجاح",
    );
  });
});
