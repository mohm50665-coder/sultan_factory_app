import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as operationsModel from "../shared/operations-model";
import * as orderTracking from "../shared/operations-order-tracking";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";

const require = createRequire(import.meta.url);
const orderDate = "2026-12-15T07:00:00.000Z";
const actionDate = "2026-12-17T12:00:00.000Z";
const record = (overrides: Partial<OpRecord> = {}): OpRecord => ({
  id: "order-1",
  reference: "PO-001",
  kind: "production_order",
  status: "sent",
  ownerId: 1,
  assigneeId: 2,
  version: 3,
  createdAt: orderDate,
  updatedAt: actionDate,
  data: {
    name: "جوارب",
    size: "40",
    color: "أبيض",
    type: "رياضي",
    pairs: 12,
    orderKind: "sample",
  },
  ...overrides,
});
const snapshot = (
  records: OpRecord[],
  overrides: Partial<OpSnapshot> = {},
): OpSnapshot => ({
  revision: 1,
  records,
  movements: [],
  events: [],
  permissions: ["orders", "production", "stages"],
  staff: [
    {
      id: 2,
      name: "مدير اختبار",
      role: "manager",
      department: "الإنتاج",
      position: "مدير الإنتاج",
    },
  ],
  serverTime: actionDate,
  ...overrides,
});
const stage = (overrides: Partial<OpRecord> = {}) =>
  record({
    id: "stage-1",
    reference: "ST-007",
    kind: "stage",
    status: "received",
    createdAt: actionDate,
    data: {
      name: "جوارب",
      size: "40",
      color: "أبيض",
      type: "رياضي",
      stage: "storage",
      barcode: "BATCH-001",
      firstPairs: 12,
      secondPairs: 0,
      remainingFirstPairs: 12,
      remainingSecondPairs: 0,
      receivedAt: actionDate,
      orderId: "order-1",
      orderNumber: "PO-001",
      orderDate,
      orderKind: "sample",
    },
    ...overrides,
  });
const label = (overrides: Partial<OpRecord> = {}) =>
  record({
    id: "label-1",
    reference: "LB-003",
    kind: "label",
    status: "created",
    createdAt: actionDate,
    data: {
      name: "جوارب",
      size: "40",
      color: "أبيض",
      stageId: "stage-1",
      packPairs: 12,
      grade: "first",
      price: 15,
      labelBarcode: "LABEL-001",
      barcode: "BATCH-001",
      printCount: 0,
      orderId: "order-1",
      orderNumber: "PO-001",
      orderDate,
      orderKind: "sample",
    },
    ...overrides,
  });

// Execute actual production components with inert native/UI components and local hooks.
// No browser, API, auth session, filesystem writes, or database access is involved.
function harness() {
  const printRecords = vi.fn();
  const printHtml = vi.fn(async (_html: string) => undefined);
  const cache: Record<string, any> = {};
  const hookStates = new Map<string, any[]>();
  let activeStates: any[] = [];
  let cursor = 0;
  const react = {
    ...React,
    useState: (initial: any) => {
      const states = activeStates;
      const index = cursor++;
      if (!(index in states))
        states[index] = typeof initial === "function" ? initial() : initial;
      return [
        states[index],
        (next: any) => {
          states[index] =
            typeof next === "function" ? next(states[index]) : next;
        },
      ];
    },
    useRef: (initial: any) => {
      const index = cursor++;
      if (!(index in activeStates)) activeStates[index] = { current: initial };
      return activeStates[index];
    },
    useEffect: () => undefined,
  };
  const ui = Object.fromEntries(
    [
      "Attachments",
      "Button",
      "Card",
      "Empty",
      "Field",
      "Notice",
      "Quantity",
      "Row",
      "Select",
      "Signature",
    ].map((name) => [name, name]),
  );
  const dependencies: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      Text: "Text",
      View: "View",
      Image: "Image",
      Linking: { openURL: vi.fn() },
      StyleSheet: { create: (styles: unknown) => styles },
    },
    "../../shared/operations-model": operationsModel,
    "../../shared/operations-order-tracking": orderTracking,
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
    "../../lib/auth-context": {
      useAuth: () => ({ user: { id: 1, role: "admin" } }),
    },
    "../operations-ui": {
      ...ui,
      printRecords,
      printHtml,
      barcodeSvg: (value: string) => `<svg data-barcode="${value}"></svg>`,
    },
    "./yarn": { YarnPanel: "YarnPanel" },
  };
  function load(name: string): any {
    if (cache[name]) return cache[name];
    const exports: Record<string, any> = {};
    cache[name] = exports;
    const source = readFileSync(
      new URL(
        `../components/operations-production/${name}.tsx`,
        import.meta.url,
      ),
      "utf8",
    );
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const expose = name === "orders" ? "\nexports.OrderCard = OrderCard;" : "";
    runInNewContext(
      code + expose,
      {
        exports,
        crypto: { randomUUID: () => "ui-test-key" },
        require: (dependency: string) => {
          if (dependency in dependencies) return dependencies[dependency];
          if (["./common", "./storage", "./order-details"].includes(dependency))
            return load(dependency.slice(2));
          throw new Error(`Unexpected production UI dependency: ${dependency}`);
        },
      },
      { filename: `${name}.ui-test.js` },
    );
    return exports;
  }
  function render(component: any, props: any) {
    const elements: React.ReactElement<any>[] = [];
    function visit(node: React.ReactNode, path: string) {
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const element = child as React.ReactElement<any>;
        const childPath = `${path}/${child.key ?? index}`;
        if (typeof child.type === "function") {
          activeStates = hookStates.get(childPath) ?? [];
          hookStates.set(childPath, activeStates);
          cursor = 0;
          visit((child.type as any)(element.props), `${childPath}/component`);
        } else {
          elements.push(element);
          visit(element.props.children, childPath);
        }
      });
    }
    visit(React.createElement(component, props), "root");
    return elements;
  }
  return { load, render, printRecords, printHtml };
}
function text(elements: React.ReactElement<any>[]) {
  const flatten = (value: React.ReactNode): string =>
    React.Children.toArray(value)
      .map((child) =>
        React.isValidElement<any>(child)
          ? flatten((child as React.ReactElement<any>).props.children)
          : String(child),
      )
      .join("");
  return elements
    .filter((element) => element.type === "Text")
    .map((element) => flatten(element.props.children))
    .join("\n");
}
function button(elements: React.ReactElement<any>[], title: string) {
  const found = elements.find(
    (element) => element.type === "Button" && element.props.title === title,
  );
  expect(found, `Expected actual Button: ${title}`).toBeDefined();
  return found!;
}

describe("production order tracking in actual UI components", () => {
  it("shows source order number/date independently of the internal reference and last action", () => {
    const ui = harness();
    const current = stage();
    const output = text(
      ui.render(ui.load("common").Header, {
        record: current,
        snapshot: snapshot([current]),
      }),
    );
    expect(output).toContain("ST-007");
    expect(output).toContain("رقم الطلب: PO-001");
    expect(output).toContain(
      `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
    );
    expect(output).toContain(
      `آخر إجراء: ${operationsModel.riyadhTime(actionDate)}`,
    );
  });
  it.each(["batch", "stage", "label"] as const)(
    "retains order identity in a restricted %s snapshot",
    (kind) => {
      const ui = harness();
      const current = stage({ kind });
      const output = text(
        ui.render(ui.load("common").Header, {
          record: current,
          snapshot: snapshot([current]),
        }),
      );
      expect(output).toContain("رقم الطلب: PO-001");
      expect(output).toContain(
        `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
      );
    },
  );
  it("does not invent an order number or use a stage action date as a missing order date", () => {
    const ui = harness();
    const current = stage({
      data: { stage: "rosso", batchId: "hidden-batch", name: "جوارب" },
    });
    const output = text(
      ui.render(ui.load("common").Header, {
        record: current,
        snapshot: snapshot([current]),
      }),
    );
    expect(output).not.toContain("رقم الطلب:");
    expect(output).not.toContain("تاريخ الطلب:");
    expect(output).toContain(
      `آخر إجراء: ${operationsModel.riyadhTime(actionDate)}`,
    );
  });
  it("labels only a completed production order as منتهي, keeping completed stages as مكتمل", () => {
    const ui = harness();
    const order = record({ status: "completed" });
    const completedStage = stage({ status: "completed" });
    expect(
      text(
        ui.render(ui.load("common").Header, {
          record: order,
          snapshot: snapshot([order]),
        }),
      ),
    ).toContain("الحالة: منتهي");
    expect(
      text(
        ui.render(ui.load("common").Header, {
          record: completedStage,
          snapshot: snapshot([completedStage]),
        }),
      ),
    ).toContain("الحالة: مكتمل");
  });
  it("OrderDetails keeps source identity, instructions, customer, signature and attachments", () => {
    const ui = harness();
    const order = record({
      data: {
        ...record().data,
        orderNumber: "NOT-THE-SOURCE",
        orderDate: actionDate,
        instructions: "تعليمات اختبار",
        customer: { name: "عميل اختبار", phone: "000" },
        signature: "signed",
        attachments: [{ key: "private/operations/test", name: "مرفق اختبار" }],
      },
    });
    const output = ui.render(ui.load("order-details").OrderDetails, {
      record: order,
      snapshot: snapshot([order]),
    });
    const content = text(output);
    expect(content).toContain("رقم الطلب: PO-001");
    expect(content).toContain(
      `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
    );
    expect(content).not.toContain("NOT-THE-SOURCE");
    expect(content).toContain("نوع الأمر: عينة");
    expect(content).toContain("تعليمات اختبار");
    expect(content).toContain("عميل اختبار");
    expect(content).toContain("توقيع الأمر: موثق");
    expect(
      button(output, "فتح المرفق: مرفق اختبار").props.disabled,
    ).toBeUndefined();
  });
  it("shows server-stored warehouse progress and completion time without recalculating the remaining quantity", () => {
    const ui = harness();
    const order = record({
      status: "completed",
      data: {
        ...record().data,
        storedPairs: 24,
        remainingPairs: 7,
        completedAt: actionDate,
      },
    });
    const content = text(
      ui.render(ui.load("order-details").OrderDetails, {
        record: order,
        snapshot: snapshot([order]),
      }),
    );
    expect(content).toContain(`المخزن: ${operationsModel.pairsText(24)}`);
    expect(content).toContain(
      `المتبقي من الطلب: ${operationsModel.pairsText(7)}`,
    );
    expect(content).toContain(
      `وقت إنهاء الطلب: ${operationsModel.riyadhTime(actionDate)}`,
    );
    expect(content.match(/رقم الطلب:/g)).toHaveLength(1);
    expect(content.match(/تاريخ الطلب:/g)).toHaveLength(1);
  });
  it("preserves explicit zero progress but does not invent missing warehouse progress or completion time", () => {
    const ui = harness();
    const order = record({
      data: { ...record().data, storedPairs: 0, remainingPairs: 0 },
    });
    const content = text(
      ui.render(ui.load("order-details").OrderDetails, {
        record: order,
        snapshot: snapshot([order]),
      }),
    );
    expect(content).toContain(`المخزن: ${operationsModel.pairsText(0)}`);
    expect(content).toContain(
      `المتبقي من الطلب: ${operationsModel.pairsText(0)}`,
    );
    expect(content).not.toContain("وقت إنهاء الطلب:");
    const missing = record({ status: "completed" });
    const missingContent = text(
      ui.render(ui.load("order-details").OrderDetails, {
        record: missing,
        snapshot: snapshot([missing]),
      }),
    );
    expect(missingContent).not.toContain("المخزن:");
    expect(missingContent).not.toContain("المتبقي من الطلب:");
    expect(missingContent).not.toContain("وقت إنهاء الطلب:");
  });
  it("shows order identity once in a warehouse stage section before its storage controls", () => {
    const ui = harness();
    const current = stage();
    const content = text(
      ui.render(ui.load("stages").StagesPanel, {
        snapshot: snapshot([current]),
        run: vi.fn(),
        busy: false,
      }),
    );
    expect(content).toContain("تعبئة التخزين وملصقات الأسعار");
    expect(content.match(/رقم الطلب:/g)).toHaveLength(1);
    expect(content.match(/تاريخ الطلب:/g)).toHaveLength(1);
  });
  it("disables completed order mutation actions while leaving real detail/history print buttons available", async () => {
    const ui = harness();
    const run = vi.fn(async () => ({}));
    const order = record({ status: "completed" });
    const props = {
      record: order,
      snapshot: snapshot([order]),
      run,
      busy: false,
    };
    const output = ui.render(ui.load("orders").OrderCard, props);
    const edit = button(output, "تعديل الأمر");
    const resend = button(output, "إعادة إرسال وإشعار المستلم");
    expect(edit.props.disabled).toBe(true);
    expect(resend.props.disabled).toBe(true);
    expect(button(output, "طباعة التفاصيل").props.disabled).toBe(false);
    expect(button(output, "طباعة سجل الإجراءات").props.disabled).toBe(false);
    expect(
      output.filter((element) => element.type === "Signature"),
    ).toHaveLength(0);
    edit.props.onPress();
    resend.props.onPress();
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    const refreshed = ui.render(ui.load("orders").OrderCard, props);
    expect(
      refreshed.some(
        (element) =>
          element.type === "Button" &&
          element.props.title === "حفظ التعديل وإرساله لمدير الإنتاج",
      ),
    ).toBe(false);
  });
  it.each(["sent", "completed"])(
    "shows server warehouse progress on the actual %s order card",
    (status) => {
      const ui = harness();
      const order = record({
        status,
        data: {
          ...record().data,
          storedPairs: status === "sent" ? 6 : 12,
          remainingPairs: status === "sent" ? 6 : 0,
          ...(status === "completed" ? { completedAt: actionDate } : {}),
        },
      });
      const content = text(
        ui.render(ui.load("orders").OrderCard, {
          record: order,
          snapshot: snapshot([order]),
          run: vi.fn(),
          busy: false,
        }),
      );
      expect(content).toContain(
        `المخزن: ${operationsModel.pairsText(order.data.storedPairs)}`,
      );
      expect(content).toContain(
        `المتبقي من الطلب: ${operationsModel.pairsText(order.data.remainingPairs)}`,
      );
      if (status === "completed")
        expect(content).toContain(
          `وقت إنهاء الطلب: ${operationsModel.riyadhTime(actionDate)}`,
        );
      else expect(content).not.toContain("وقت إنهاء الطلب:");
    },
  );
  it.each(["draft", "sent"])(
    "retains existing edit and send actions for a %s order",
    (status) => {
      const ui = harness();
      const order = record({ status });
      const output = ui.render(ui.load("orders").OrderCard, {
        record: order,
        snapshot: snapshot([order]),
        run: vi.fn(),
        busy: false,
      });
      expect(button(output, "تعديل الأمر").props.disabled).toBe(false);
      expect(
        button(
          output,
          status === "draft"
            ? "إرسال إلى مدير الإنتاج"
            : "إعادة إرسال وإشعار المستلم",
        ).props.disabled,
      ).toBe(false);
    },
  );
  it("prints source identity alongside stage action dates and keeps the internal reference", async () => {
    const ui = harness();
    const current = stage();
    const output = ui.render(ui.load("common").RecordPrint, {
      record: current,
      snapshot: snapshot([current], {
        events: [
          {
            id: "event-1",
            key: "event-key",
            action: "stage.receive",
            recordId: current.id,
            recordKind: "stage",
            at: actionDate,
            actorId: 2,
            actorName: "مدير اختبار",
            version: 3,
            signature: "signed",
            snapshot: current.data,
          },
        ],
      }),
    });
    button(output, "طباعة التفاصيل").props.onPress();
    await vi.waitFor(() => expect(ui.printRecords).toHaveBeenCalledTimes(1));
    expect(ui.printRecords.mock.calls[0][1][0]).toMatchObject({
      "رقم الطلب": "PO-001",
      "تاريخ الطلب": operationsModel.riyadhTime(orderDate),
      "نوع الطلب": "عينة",
      المرجع: "ST-007",
      المرحلة: "التخزين",
      الإنشاء: operationsModel.riyadhTime(actionDate),
      التحديث: operationsModel.riyadhTime(actionDate),
    });
    button(output, "طباعة سجل الإجراءات").props.onPress();
    await vi.waitFor(() => expect(ui.printRecords).toHaveBeenCalledTimes(2));
    expect(ui.printRecords.mock.calls[1][1][0]).toMatchObject({
      "رقم الطلب": "PO-001",
      "تاريخ الطلب": operationsModel.riyadhTime(orderDate),
      المرجع: "ST-007",
      الإجراء: "stage.receive",
      الوقت: operationsModel.riyadhTime(actionDate),
    });
  });
  it("shows storage/label identity and prints escaped source fields without changing barcodes or moving stock", async () => {
    const ui = harness();
    const run = vi.fn(async (_command: operationsModel.OpCommand) => ({}));
    const current = stage();
    const savedLabel = label({
      data: { ...label().data, orderNumber: 'PO-<test>&"' },
    });
    const props = {
      record: current,
      snapshot: snapshot([current, savedLabel]),
      run,
      busy: false,
    };
    const output = ui.render(ui.load("storage").Storage, props);
    const content = text(output);
    expect(content).toContain('رقم الطلب: PO-<test>&"');
    expect(content.match(/رقم الطلب:/g)).toHaveLength(1);
    expect(content.match(/تاريخ الطلب:/g)).toHaveLength(1);
    expect(content).toContain(
      `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
    );
    expect(content).toContain("LB-003");
    button(output, "طباعة الملصق").props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledTimes(1));
    const html = ui.printHtml.mock.calls[0][0] as string;
    expect(html).toContain("رقم الطلب: PO-&lt;test&gt;&amp;&quot;");
    expect(html).toContain(
      `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
    );
    expect(html).toContain("LB-003");
    expect(html).toContain("LABEL-001");
    expect(html).toContain("BATCH-001");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({
      action: "label.print",
      id: savedLabel.id,
      version: savedLabel.version,
      data: {},
    });
  });
  it("includes order identity in the filtered stage report independently of stage timestamps", async () => {
    const ui = harness();
    const current = stage();
    const output = ui.render(ui.load("stages").StagesPanel, {
      snapshot: snapshot([current]),
      run: vi.fn(),
      busy: false,
    });
    button(output, "طباعة تفاصيل المراحل المعروضة").props.onPress();
    await vi.waitFor(() => expect(ui.printRecords).toHaveBeenCalledTimes(1));
    expect(ui.printRecords.mock.calls[0][1][0]).toMatchObject({
      "رقم الطلب": "PO-001",
      "تاريخ الطلب": operationsModel.riyadhTime(orderDate),
      المرجع: "ST-007",
      المرحلة: "التخزين",
      الاستلام: operationsModel.riyadhTime(actionDate),
    });
  });
});
