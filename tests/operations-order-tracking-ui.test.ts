import * as stageDeliveryResponse from "../shared/operations-stage-delivery-response";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as operationsModel from "../shared/operations-model";
import * as orderTracking from "../shared/operations-order-tracking";
import * as orderTimeline from "../shared/operations-order-timeline";
import * as orderReceipt from "../shared/operations-order-receipt";
import * as approval from "../shared/operations-order-approval";
import * as orderMediaHelpers from "../shared/operations-order-media";
import * as productionDetailReport from "../shared/operations-production-detail-report";
import * as productModel from "../shared/operations-products";
import * as operationsEngine from "../shared/operations-engine";
import * as orderInput from "../shared/operations-order-input";
import * as orderQuantity from "../shared/operations-order-quantity";
import * as orderComposition from "../shared/operations-order-composition";
import * as reportDateInput from "../shared/report-date-input";
import * as cascade from "../shared/operations-order-cascade";
import * as cascadeResponse from "../shared/operations-order-cascade-response";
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
  orderApprovalManagers: [
    {
      id: 4,
      name: "مدير التسويق والمبيعات",
      role: "manager",
      department: "sales",
      isActive: 1,
    },
  ],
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
  const dateFieldProps: any[] = [];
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
      Pressable: "Pressable",
      Image: "Image",
      Linking: { openURL: vi.fn() },
      Platform: { OS: "web" },
      TouchableOpacity: "TouchableOpacity",
      StyleSheet: {
        create: (styles: unknown) => styles,
        flatten: (styles: any): any =>
          Array.isArray(styles)
            ? Object.assign(
                {},
                ...styles.map((style: any) =>
                  dependencies["react-native"].StyleSheet.flatten(style),
                ),
              )
            : styles,
      },
    },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "@react-native-community/datetimepicker": { default: "DateTimePicker" },
    "../../shared/operations-stage-delivery-response": stageDeliveryResponse,
    "@/shared/operations-stage-delivery-response": stageDeliveryResponse,
    "../../shared/operations-model": operationsModel,
    "../../shared/operations-order-tracking": orderTracking,
    "../../shared/operations-order-timeline": orderTimeline,
    "../../shared/operations-order-receipt": orderReceipt,
    "../../shared/operations-order-approval": approval,
    "../../shared/operations-order-media": orderMediaHelpers,
    "../../shared/operations-production-detail-report": productionDetailReport,
    "../../shared/operations-products": productModel,
    "../../shared/operations-engine": operationsEngine,
    "../../shared/operations-order-input": orderInput,
    "../../shared/operations-order-quantity": orderQuantity,
    "../../shared/operations-order-composition": orderComposition,
    "../../shared/operations-order-cascade": cascade,
    "../../shared/operations-order-cascade-response": cascadeResponse,
    "../shared/report-date-input": reportDateInput,
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
    "../../lib/auth-context": {
      useAuth: () => ({ user: { id: 1, role: "admin" } }),
    },
    "../operations-ui": {
      ...ui,
      printRecords,
      printHtml,
      palette: {
        primary: "#123D32",
        danger: "#AA3434",
        accent: "#B8944D",
        border: "#DDE5DF",
      },
      barcodeSvg: (value: string) => `<svg data-barcode="${value}"></svg>`,
    },
    "./yarn": { YarnPanel: "YarnPanel" },
    "../date-field": {
      DateField: (props: any) => {
        dateFieldProps.push(props);
        return load("../date-field").DateField(props);
      },
    },
    "../time-field": {
      TimeField: (props: any) => load("../time-field").TimeField(props),
    },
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
        target: ts.ScriptTarget.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const expose =
      name === "orders"
        ? "\nexports.OrderCard = OrderCard; exports.OrderForm = OrderForm;"
        : "";
    runInNewContext(
      code + expose,
      {
        exports,
        crypto: { randomUUID: () => "ui-test-key" },
        require: (dependency: string) => {
          if (dependency in dependencies) return dependencies[dependency];
          if (
            [
              "./common",
              "./storage",
              "./order-details",
              "./order-quantity",
              "./order-composition",
              "./order-deletion",
              "./order-approval",
              "./product-catalog",
            ].includes(dependency)
          )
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
  return { load, render, printRecords, printHtml, dateFieldProps };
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
function editOrderAction(
  elements: React.ReactElement<any>[],
  reference: string,
) {
  const found = elements.find(
    (element) =>
      element.type === "Pressable" &&
      element.props.accessibilityLabel === `تعديل أمر الإنتاج ${reference}`,
  );
  expect(found, "Expected actual accessible order edit action").toBeDefined();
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
        dueAt: "2026-12-22T11:30:00.000Z",
        sentAt: actionDate,
        durationHours: 48,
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
    expect(content).toContain("موعد الاستلام المطلوب: 2026-12-22 14:30");
    expect(content).toContain("وقت التسليم الآلي: لا يوجد حدث إرسال متاح");
    expect(content).toContain("التصميم أو صورة المنتج — إلزامي");
    expect(content).not.toContain("مدة التنفيذ");
    expect(content).not.toContain("ساعة");
    expect(
      button(output, "فتح المرفق: مرفق اختبار").props.disabled,
    ).toBeUndefined();
  });
  it.each(["OrderCard", "OrderDetails"])(
    "%s shows only the three customer values in order and hides legacy fields",
    (name) => {
      const ui = harness();
      const order = record({
        data: {
          ...record().data,
          customer: {
            name: "عميل محفوظ",
            responsible: "مسؤول محفوظ",
            phone: "0500000001",
            email: "legacy-email@example.invalid",
            registration: "legacy-registration",
            taxNumber: "legacy-tax",
            commercialName: "legacy-commercial",
          },
        },
      });
      const content = text(
        ui.render(
          ui.load(name === "OrderCard" ? "orders" : "order-details")[name],
          {
            record: order,
            snapshot: snapshot([order]),
            run: vi.fn(),
            busy: false,
          },
        ),
      );
      expect(content).toContain(
        "اسم العميل: عميل محفوظ · الشخص المسؤول: مسؤول محفوظ · رقم الجوال: 0500000001",
      );
      for (const legacy of [
        "legacy-email",
        "legacy-registration",
        "legacy-tax",
        "legacy-commercial",
        "الاسم التجاري",
        "السجل التجاري",
        "الرقم الضريبي",
        "البريد الإلكتروني",
      ])
        expect(content).not.toContain(legacy);
    },
  );
  it.each(["OrderCard", "OrderDetails"])(
    "%s shows a stored responsible even when a legacy customer has no name, without inventing an absent responsible",
    (name) => {
      for (const responsible of [undefined, "مسؤول قديم"]) {
        const ui = harness();
        const order = record({
          data: {
            ...record().data,
            customer: { phone: "0500000001", responsible },
          },
        });
        const content = text(
          ui.render(
            ui.load(name === "OrderCard" ? "orders" : "order-details")[name],
            {
              record: order,
              snapshot: snapshot([order]),
              run: vi.fn(),
              busy: false,
            },
          ),
        );
        expect(content).toContain("رقم الجوال: 0500000001");
        if (responsible)
          expect(content).toContain(`الشخص المسؤول: ${responsible}`);
        else expect(content).not.toContain("الشخص المسؤول:");
      }
    },
  );
  it("shows server-stored warehouse progress and completion time without recalculating the remaining quantity", () => {
    const ui = harness();
    const order = record({
      status: "completed",
      data: {
        ...record().data,
        storedPairs: 24,
        remainingPairs: 7,
        completedAt: actionDate,
        completionBasis: "storage_finished",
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
      `الفرق عن المطلوب: ${operationsModel.pairsText(7)}`,
    );
    expect(content).toContain("انتهت مرحلة التخزين؛ الكميات المعروضة فعلية");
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
    const edit = editOrderAction(output, order.reference);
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
        `${status === "completed" ? "الفرق عن المطلوب" : "المتبقي من الطلب"}: ${operationsModel.pairsText(order.data.remainingPairs)}`,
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
      expect(editOrderAction(output, order.reference).props.disabled).toBe(
        false,
      );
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
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledTimes(1));
    const html = ui.printHtml.mock.calls[0][0];
    for (const value of [
      "رقم أمر الإنتاج",
      "PO-001",
      "تاريخ الطلب",
      productionDetailReport.productionDetailTime(orderDate),
      "عينة",
      "ST-007",
      "التخزين",
      productionDetailReport.productionDetailTime(actionDate),
      "استلام المرحلة",
    ])
      expect(html).toContain(value);
    expect(html).not.toContain("stage.receive");
    button(output, "طباعة سجل الإجراءات").props.onPress();
    await vi.waitFor(() => expect(ui.printHtml).toHaveBeenCalledTimes(2));
    for (const value of [
      "PO-001",
      "ST-007",
      "استلام المرحلة",
      "event-1",
      "إصدار 3",
      productionDetailReport.productionDetailTime(orderDate),
      productionDetailReport.productionDetailTime(actionDate),
    ])
      expect(ui.printHtml.mock.calls[1][0]).toContain(value);
    expect(ui.printRecords).not.toHaveBeenCalled();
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

function control(
  elements: React.ReactElement<any>[],
  type: string,
  label?: string,
) {
  const found = elements.find(
    (element) =>
      element.type === type && (!label || element.props.label === label),
  );
  expect(found, `Expected actual ${type}: ${label ?? ""}`).toBeDefined();
  return found!;
}
function picker(elements: React.ReactElement<any>[], type: "date" | "time") {
  const found = elements.find(
    (element) => element.type === "input" && element.props.type === type,
  );
  expect(found, `Expected real input[type=${type}]`).toBeDefined();
  return found!;
}
function formHarness(order?: OpRecord) {
  const ui = harness();
  const run = vi.fn(async (command: operationsModel.OpCommand) => ({
    record: order
      ? record({ data: command.data, status: "sent" })
      : record({
          status: "pending_approval",
          assigneeId: 4,
          data: {
            ...command.data,
            approvalWorkflowVersion: 1,
            approvalCycle: 1,
            approvalManagerId: 4,
            approvalSubmittedAt: actionDate,
          },
        }),
  }));
  const props = {
    record: order,
    snapshot: snapshot(order ? [order] : []),
    run,
    busy: false,
  };
  const render = () => ui.render(ui.load("orders").OrderForm, props);
  const change = (type: string, label: string | undefined, value: any) => {
    control(render(), type, label).props.onChange(value);
  };
  const selectReceipt = (date = "2026-12-22", time = "14:30") => {
    picker(render(), "date").props.onChange({ currentTarget: { value: date } });
    picker(render(), "time").props.onChange({ currentTarget: { value: time } });
  };
  const fill = () => {
    change("Field", "اسم المنتج", "جوارب اختبار");
    change("Select", "المقاس", "M");
    change("Field", "اسم اللون", "أبيض");
    change("Field", "زوج", "36");
    change("Select", "نوع الخيط 1", "قطن ممشط");
    change("Field", "النسبة المئوية 1", "100");
    selectReceipt();
    change("Field", "اسم العميل", "عميل اختبار");
    change("Field", "رقم الجوال", "0500000000");
    change("Attachments", undefined, [
      {
        key: "private/operations/ui/design.pdf",
        name: "design.pdf",
        mime: "application/pdf",
      },
    ]);
    change("Signature", undefined, "signed");
  };
  const save = async () => {
    button(
      render(),
      order ? "حفظ التعديل وإرساله لمدير الإنتاج" : "حفظ وإرسال للتعميد",
    ).props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const errors = () =>
    render()
      .filter(
        (element) =>
          element.type === "Notice" && element.props.tone === "error",
      )
      .map((element) => element.props.text)
      .join("\n");
  const composition = (rows: { name: string; percentage: any }[]) => {
    const count = () =>
      render().filter(
        (element) =>
          element.type === "Select" &&
          element.props.label.startsWith("نوع الخيط "),
      ).length;
    while (count() < rows.length)
      button(render(), "إضافة نوع خيط").props.onPress();
    while (count() > rows.length)
      button(render(), `حذف نوع الخيط ${count()}`).props.onPress();
    rows.forEach((row, index) => {
      change("Select", `نوع الخيط ${index + 1}`, row.name);
      change("Field", `النسبة المئوية ${index + 1}`, row.percentage);
    });
  };
  return {
    ...ui,
    run,
    render,
    change,
    selectReceipt,
    fill,
    save,
    errors,
    composition,
  };
}

describe("production order-only linked dozen and total-pairs inputs", () => {
  it.each([
    ["1.1", "13"],
    ["1.11", "23"],
    ["1.10", "22"],
    ["2", "24"],
    ["3", "36"],
    ["١٫١١", "23"],
  ])(
    "links dozen input %s to %s total pairs and submits only that integer",
    async (dozens, pairs) => {
      const form = formHarness();
      form.fill();
      form.change("Field", "درزن", dozens);
      const output = form.render();
      expect(control(output, "Field", "درزن").props.value).toBe(dozens);
      expect(control(output, "Field", "زوج").props.value).toBe(pairs);
      expect(output.some((element) => element.type === "Quantity")).toBe(false);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.pairs).toBe(Number(pairs));
      expect(control(form.render(), "Field", "درزن").props.value).toBe("0");
      expect(control(form.render(), "Field", "زوج").props.value).toBe("0");
    },
  );
  it.each([
    ["13", "1.1"],
    ["23", "1.11"],
    ["24", "2"],
    ["١٣", "1.1"],
  ])(
    "links total-pairs input %s back to dozen notation %s",
    (pairs, dozens) => {
      const form = formHarness();
      form.change("Field", "زوج", pairs);
      expect(control(form.render(), "Field", "درزن").props.value).toBe(dozens);
      expect(control(form.render(), "Field", "زوج").props.value).toBe(pairs);
    },
  );
  it("keeps the in-progress 1. draft when its controlled total is still 12, then accepts the remainder", () => {
    const form = formHarness();
    form.change("Field", "درزن", "1");
    form.change("Field", "درزن", "1.");
    expect(control(form.render(), "Field", "درزن").props.value).toBe("1.");
    expect(control(form.render(), "Field", "زوج").props.value).toBe("12");
    form.change("Field", "اسم المنتج", "تحديث مستقل");
    expect(control(form.render(), "Field", "درزن").props.value).toBe("1.");
    form.change("Field", "درزن", "1.11");
    expect(control(form.render(), "Field", "زوج").props.value).toBe("23");
  });
  it.each([
    ["درزن", "1.12"],
    ["درزن", "1.111"],
    ["درزن", "-1"],
    ["زوج", "1.5"],
    ["زوج", "-1"],
    ["زوج", "invalid"],
  ])(
    "retains invalid %s draft %s with a clear error and never submits NaN",
    async (label, input) => {
      const form = formHarness();
      form.fill();
      form.change("Field", label, input);
      expect(control(form.render(), "Field", label).props.value).toBe(input);
      expect(form.errors()).not.toBe("");
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain(
        "عدد الأزواج يجب أن يكون عددًا صحيحًا موجبًا",
      );
      expect(control(form.render(), "Field", label).props.value).toBe(input);
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      form.change("Field", "زوج", "23");
      expect(control(form.render(), "Field", "درزن").props.value).toBe("1.11");
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.pairs).toBe(23);
    },
  );
  it("initializes an existing order from its total pairs and follows external reset values", () => {
    const ui = harness();
    const props = { value: 23, onChange: vi.fn() };
    const render = () =>
      ui.render(ui.load("order-quantity").OrderQuantity, props);
    expect(control(render(), "Field", "درزن").props.value).toBe("1.11");
    expect(control(render(), "Field", "زوج").props.value).toBe("23");
    props.value = 0;
    expect(control(render(), "Field", "درزن").props.value).toBe("0");
    expect(control(render(), "Field", "زوج").props.value).toBe("0");
    props.value = 13;
    expect(control(render(), "Field", "درزن").props.value).toBe("1.1");
    expect(control(render(), "Field", "زوج").props.value).toBe("13");
  });
});

describe("production order size and separate color fields in the actual UI", () => {
  it("offers the exact ordered, unique size list in Select without guessing a new order's size", async () => {
    const form = formHarness();
    const output = form.render();
    const size = control(output, "Select", "المقاس");
    const sizes = [
      "FREE SIZE",
      "M",
      "S",
      "FLAT",
      "XXS",
      "XS",
      "L",
      "XL",
      "طويل فوق الركبة",
      "طويل تحت الركبة",
      "طويل فوق الركبة مقصوص",
      "طويل تحت الركبة مقصوص",
      "رياضي تمارين (FREE SIZE)",
    ];
    expect(size.props.value).toBe("");
    expect(size.props.options).toEqual(
      sizes.map((value) => ({ label: value, value })),
    );
    expect(
      new Set(size.props.options.map((option: any) => option.value)).size,
    ).toBe(sizes.length);
    expect(
      output.some(
        (element) =>
          element.type === "Field" && element.props.label === "المقاس",
      ),
    ).toBe(false);
    expect(control(output, "Field", "اسم اللون").props.value).toBe("");
    expect(control(output, "Field", "رقم اللون").props.value).toBe("");
    form.fill();
    form.change("Select", "المقاس", "");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("المقاس مطلوب");
  });
  it.each(["", "0012", "0", "AB-0012"])(
    "submits optional color number %j as text without losing leading zeros or letters",
    async (colorNumber) => {
      const form = formHarness();
      form.fill();
      form.change("Field", "رقم اللون", colorNumber);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data).toMatchObject({
        size: "M",
        color: "أبيض",
        colorNumber,
      });
      expect(control(form.render(), "Select", "المقاس").props.value).toBe("");
      expect(control(form.render(), "Field", "رقم اللون").props.value).toBe("");
    },
  );
  it("keeps the color name required without imposing a new color-number requirement", async () => {
    const form = formHarness();
    form.fill();
    form.change("Field", "اسم اللون", "  ");
    form.change("Field", "رقم اللون", "0012");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("اسم اللون مطلوب");
    expect(control(form.render(), "Field", "رقم اللون").props.value).toBe(
      "0012",
    );
  });
  it("preserves an existing text color number and allows a newly selected size before resubmission", async () => {
    const order = record({ data: { ...record().data, colorNumber: "00A12" } });
    const form = formHarness(order);
    expect(control(form.render(), "Field", "اسم اللون").props.value).toBe(
      "أبيض",
    );
    expect(control(form.render(), "Field", "رقم اللون").props.value).toBe(
      "00A12",
    );
    form.fill();
    form.change("Select", "المقاس", "FREE SIZE");
    form.change("Field", "اسم اللون", "أسود");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      id: order.id,
      version: order.version,
      action: "order.submit",
      data: { size: "FREE SIZE", color: "أسود", colorNumber: "00A12" },
    });
    expect(order.data).toMatchObject({
      size: "40",
      color: "أبيض",
      colorNumber: "00A12",
    });
  });
  it.each([undefined, "", "0012", "0", "AB-0012"])(
    "shows the separate color name/number on cards and details for %j without inventing a legacy number",
    (colorNumber) => {
      for (const [module, name] of [
        ["orders", "OrderCard"],
        ["order-details", "OrderDetails"],
      ]) {
        const ui = harness();
        const order = record({
          data: {
            ...record().data,
            ...(colorNumber !== undefined ? { colorNumber } : {}),
          },
        });
        const content = text(
          ui.render(ui.load(module)[name], {
            record: order,
            snapshot: snapshot([order]),
            run: vi.fn(),
            busy: false,
          }),
        );
        expect(content).toContain("اسم اللون: أبيض");
        if (colorNumber) expect(content).toContain(`رقم اللون: ${colorNumber}`);
        else expect(content).not.toContain("رقم اللون:");
      }
    },
  );
});

describe("production order receipt/customer/design in the actual order form", () => {
  it.each(["warehouse", "representative", "custom"])(
    "shows only the three ordered customer fields for %s with a phone keyboard",
    (source) => {
      const form = formHarness();
      form.change("Select", "مصدر الطلب", source);
      const fields = form
        .render()
        .filter((element) => element.type === "Field");
      const firstCustomer = fields.findIndex(
        (element) => element.props.label === "اسم العميل",
      );
      expect(
        fields
          .slice(firstCustomer, firstCustomer + 3)
          .map((element) => element.props.label),
      ).toEqual(["اسم العميل", "الشخص المسؤول", "رقم الجوال"]);
      for (const label of ["اسم العميل", "الشخص المسؤول", "رقم الجوال"])
        expect(control(form.render(), "Field", label).props.value).toBe("");
      expect(
        control(form.render(), "Field", "رقم الجوال").props.keyboardType,
      ).toBe("phone-pad");
      expect(
        fields.some((element) =>
          [
            "الجوال",
            "الاسم التجاري",
            "السجل التجاري",
            "الرقم الضريبي",
            "البريد الإلكتروني",
            "المسؤول عن الطلب",
          ].includes(element.props.label),
        ),
      ).toBe(false);
    },
  );
  it("starts with empty separate real date/time inputs, no guessed date, no duration field and clear requirements", () => {
    const form = formHarness();
    const output = form.render();
    expect(picker(output, "date").props.value).toBe("");
    expect(picker(output, "time").props.value).toBe("");
    expect(picker(output, "date").props["aria-label"]).toBe(
      "تاريخ الاستلام المطلوب",
    );
    expect(picker(output, "time").props["aria-label"]).toBe(
      "وقت الاستلام المطلوب",
    );
    expect(form.dateFieldProps.at(-1).defaultToToday).toBe(false);
    expect(
      output.some(
        (element) =>
          element.props.type === "datetime-local" ||
          element.props.label === "مدة التنفيذ بالساعات",
      ),
    ).toBe(false);
    expect(text(output)).toContain("موعد الاستلام المطلوب — بتوقيت الرياض");
    expect(text(output)).toContain("الاسم والجوال إلزاميان");
    expect(text(output)).toContain(
      "وقت التسليم الآلي: يسجله النظام بعد التعميد عند إرساله فعليًا إلى مدير الإنتاج",
    );
    expect(text(output)).toContain("التصميم أو صورة المنتج — إلزامي");
    expect(control(output, "Attachments").props.value).toEqual([]);
  });
  it.each(["date", "time"] as const)(
    "keeps the actual %s picker trigger connected",
    (type) => {
      const form = formHarness();
      const output = form.render();
      const input = picker(output, type);
      const showPicker = vi.fn();
      input.props.ref.current = { showPicker, focus: vi.fn() };
      const label =
        type === "date"
          ? "فتح التقويم: تاريخ الاستلام المطلوب"
          : "فتح اختيار الوقت: وقت الاستلام المطلوب";
      const trigger = output.find(
        (element) =>
          element.type === "TouchableOpacity" &&
          element.props.accessibilityLabel === label,
      )!;
      expect(trigger).toBeDefined();
      trigger.props.onPress();
      expect(showPicker).toHaveBeenCalledOnce();
      expect(form.run).not.toHaveBeenCalled();
    },
  );
  it("submits the selected Riyadh receipt as dueAt once, with customer and PDF, without form-only fields or duration", async () => {
    const form = formHarness();
    form.fill();
    form.change("Field", "الشخص المسؤول", "مسؤول العميل");
    form.change("Select", "نوع أمر الإنتاج", "sample");
    form.change("Field", "تعليمات ومواصفات التنفيذ", "تعليمات العينة");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    const command = form.run.mock.calls[0][0];
    expect(command).toMatchObject({
      action: "order.submit",
      data: {
        dueAt: "2026-12-22T11:30:00.000Z",
        size: "M",
        color: "أبيض",
        colorNumber: "",
        orderKind: "sample",
        pairs: 36,
        customer: {
          name: "عميل اختبار",
          responsible: "مسؤول العميل",
          phone: "0500000000",
        },
        planId: null,
        instructions: "تعليمات العينة",
        attachments: [{ mime: "application/pdf" }],
      },
    });
    expect(command.data).not.toHaveProperty("durationHours");
    expect(command.data).not.toHaveProperty("receiptDate");
    expect(command.data).not.toHaveProperty("receiptTime");
    expect(Object.keys(command.data.customer)).toEqual([
      "name",
      "responsible",
      "phone",
    ]);
  });
  it.each(["warehouse", "representative", "custom"])(
    "requires the baseline customer name and phone for %s before any save",
    async (source) => {
      for (const missing of ["اسم العميل", "رقم الجوال"]) {
        const form = formHarness();
        form.fill();
        form.change("Select", "مصدر الطلب", source);
        form.change("Field", "الشخص المسؤول", "مسؤول العميل");
        form.change("Field", missing, "  ");
        form.change("Signature", undefined, "signed");
        await form.save();
        expect(form.run).not.toHaveBeenCalled();
        expect(form.errors()).toContain(`${missing} مطلوب`);
        expect(picker(form.render(), "date").props.value).toBe("2026-12-22");
        expect(control(form.render(), "Signature").props.value).toBe("signed");
      }
    },
  );
  it.each(["warehouse", "representative"])(
    "keeps responsible optional and submits only three customer keys for a %s request",
    async (source) => {
      const form = formHarness();
      form.fill();
      form.change("Select", "مصدر الطلب", source);
      form.change("Select", "نوع المنتج", "تصنيع خاص");
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.customer).toEqual({
        name: "عميل اختبار",
        responsible: "",
        phone: "0500000000",
      });
    },
  );
  it.each(["", "  "])(
    "requires the custom-source responsible when its value is %j and retains unsaved inputs",
    async (responsible) => {
      const form = formHarness();
      form.fill();
      form.change("Select", "مصدر الطلب", "custom");
      form.change("Field", "الشخص المسؤول", responsible);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain("الشخص المسؤول مطلوب");
      expect(control(form.render(), "Field", "اسم العميل").props.value).toBe(
        "عميل اختبار",
      );
      expect(control(form.render(), "Field", "رقم الجوال").props.value).toBe(
        "0500000000",
      );
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      expect(control(form.render(), "Attachments").props.value).toHaveLength(1);
      form.change("Field", "الشخص المسؤول", "مسؤول العميل");
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.customer).toEqual({
        name: "عميل اختبار",
        responsible: "مسؤول العميل",
        phone: "0500000000",
      });
    },
  );
  it.each(["date", "time"] as const)(
    "requires an explicitly selected %s, retaining all unsaved data",
    async (missing) => {
      const form = formHarness();
      form.fill();
      picker(form.render(), missing).props.onChange({
        currentTarget: { value: "" },
      });
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain("موعد الاستلام المطلوب");
      expect(control(form.render(), "Field", "اسم المنتج").props.value).toBe(
        "جوارب اختبار",
      );
      expect(control(form.render(), "Attachments").props.value).toHaveLength(1);
    },
  );
  it("requires at least one uploaded attachment before saving and preserves the signature on rejection", async () => {
    const form = formHarness();
    form.fill();
    form.change("Attachments", undefined, []);
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("التصميم أو صورة المنتج إلزامي");
    expect(control(form.render(), "Signature").props.value).toBe("signed");
    expect(control(form.render(), "Field", "اسم العميل").props.value).toBe(
      "عميل اختبار",
    );
  });
  it.each(["application/pdf", "image/jpeg", "image/png"])(
    "accepts the existing Attachments output for %s",
    async (mime) => {
      const form = formHarness();
      form.fill();
      form.change("Attachments", undefined, [
        { key: "private/operations/ui/design", name: "design", mime },
      ]);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.attachments[0].mime).toBe(mime);
    },
  );
  it.each(["warehouse", "representative", "custom"])(
    "edits an old %s record while dropping extra customer fields and duration and preserving identity/version/options",
    async (source) => {
      const order = record({
        data: {
          ...record().data,
          source,
          dueAt: "2026-12-22T21:15:00.000Z",
          yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
          durationHours: 48,
          customer: {
            name: "عميل محفوظ",
            responsible: "مسؤول محفوظ",
            phone: "0500000001",
            email: "legacy-invalid-email",
            registration: "legacy-registration",
            taxNumber: "legacy-tax",
            commercialName: "legacy-commercial",
            unexpected: "legacy-extra",
          },
          attachments: [
            {
              key: "private/operations/old/design.pdf",
              name: "old.pdf",
              mime: "application/pdf",
            },
          ],
          instructions: "تعليمات محفوظة",
          storedPairs: 0,
          remainingPairs: 12,
          planId: null,
        },
      });
      const form = formHarness(order);
      expect(picker(form.render(), "date").props.value).toBe("2026-12-23");
      expect(picker(form.render(), "time").props.value).toBe("00:15");
      expect(control(form.render(), "Signature").props.value).toBe("");
      const size = control(form.render(), "Select", "المقاس");
      expect(size.props.value).toBe("40");
      expect(size.props.options).toContainEqual({
        label: "40 (مقاس محفوظ سابقًا)",
        value: "40",
      });
      expect(control(form.render(), "Field", "اسم اللون").props.value).toBe(
        "أبيض",
      );
      expect(control(form.render(), "Field", "رقم اللون").props.value).toBe("");
      expect(control(form.render(), "Field", "اسم العميل").props.value).toBe(
        "عميل محفوظ",
      );
      expect(control(form.render(), "Field", "الشخص المسؤول").props.value).toBe(
        "مسؤول محفوظ",
      );
      expect(control(form.render(), "Field", "رقم الجوال").props.value).toBe(
        "0500000001",
      );
      form.change("Field", "الشخص المسؤول", "مسؤول محدث");
      form.change("Signature", undefined, "new-signature");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      const command = form.run.mock.calls[0][0];
      expect(command).toMatchObject({
        id: order.id,
        version: order.version,
        action: "order.submit",
        data: {
          source,
          size: "40",
          color: "أبيض",
          colorNumber: "",
          dueAt: order.data.dueAt,
          orderKind: "sample",
          storedPairs: 0,
          remainingPairs: 12,
          instructions: "تعليمات محفوظة",
          assigneeId: 2,
          planId: null,
          customer: {
            name: "عميل محفوظ",
            responsible: "مسؤول محدث",
            phone: "0500000001",
          },
          attachments: order.data.attachments,
        },
      });
      expect(command.data.customer).toEqual({
        name: "عميل محفوظ",
        responsible: "مسؤول محدث",
        phone: "0500000001",
      });
      expect(Object.keys(command.data.customer)).toEqual([
        "name",
        "responsible",
        "phone",
      ]);
      expect(order.data.customer).toMatchObject({
        responsible: "مسؤول محفوظ",
        email: "legacy-invalid-email",
        registration: "legacy-registration",
        taxNumber: "legacy-tax",
        commercialName: "legacy-commercial",
        unexpected: "legacy-extra",
      });
      expect(command.data).not.toHaveProperty("durationHours");
      expect(order.reference).toBe("PO-001");
      expect(order.createdAt).toBe(orderDate);
      expect(order.data.durationHours).toBe(48);
      expect(order.data.size).toBe("40");
      expect(order.data).not.toHaveProperty("colorNumber");
    },
  );
  it("blocks editing a legacy custom order without its responsible and retains the draft", async () => {
    const order = record({
      data: {
        ...record().data,
        source: "custom",
        dueAt: "2026-12-22T11:30:00.000Z",
        customer: {
          name: "عميل قديم",
          phone: "0500000001",
          email: "invalid-legacy-email",
        },
        attachments: [
          {
            key: "private/operations/old/design.pdf",
            name: "old.pdf",
            mime: "application/pdf",
          },
        ],
      },
    });
    const form = formHarness(order);
    form.change("Signature", undefined, "new-signature");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("الشخص المسؤول مطلوب");
    expect(control(form.render(), "Field", "اسم العميل").props.value).toBe(
      "عميل قديم",
    );
    expect(control(form.render(), "Signature").props.value).toBe(
      "new-signature",
    );
  });
  it("keeps a date-only legacy order's date but never invents its missing time from duration", async () => {
    const order = record({
      data: { ...record().data, dueAt: "2026-12-22", durationHours: 48 },
    });
    const form = formHarness(order);
    expect(picker(form.render(), "date").props.value).toBe("2026-12-22");
    expect(picker(form.render(), "time").props.value).toBe("");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("وقتًا صالحًا لموعد الاستلام المطلوب");
  });
  it.each(["اسم العميل", "رقم الجوال", "attachments"])(
    "requires missing %s when editing a legacy warehouse record too",
    async (missing) => {
      const order = record({
        data: {
          ...record().data,
          source: "warehouse",
          dueAt: "2026-12-22T11:30:00.000Z",
          durationHours: 48,
        },
      });
      const form = formHarness(order);
      form.fill();
      if (missing === "attachments") form.change("Attachments", undefined, []);
      else form.change("Field", missing, "");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain(
        missing === "attachments"
          ? "التصميم أو صورة المنتج إلزامي"
          : `${missing} مطلوب`,
      );
    },
  );
  it("retains current goal matching rules", async () => {
    const form = formHarness();
    form.fill();
    form.change("Select", "هدف الإنتاج المرتبط (اختياري)", "unavailable-goal");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("الهدف المختار غير متاح");
  });
  it("keeps the order card's receipt label and never displays legacy duration", () => {
    const ui = harness();
    const order = record({
      data: {
        ...record().data,
        dueAt: "2026-12-22T11:30:00.000Z",
        durationHours: 48,
      },
    });
    const output = text(
      ui.render(ui.load("orders").OrderCard, {
        record: order,
        snapshot: snapshot([order]),
        run: vi.fn(),
        busy: false,
      }),
    );
    expect(output).toContain("موعد الاستلام المطلوب: 2026-12-22 14:30");
    expect(output).not.toContain("المدة");
    expect(output).not.toContain("ساعة");
    expect(output).toContain("رقم الطلب: PO-001");
    expect(output).toContain(
      `تاريخ الطلب: ${operationsModel.riyadhTime(orderDate)}`,
    );
  });
});

describe("legacy receipt display without guessed time", () => {
  it.each([undefined, "not-a-date", "2026-02-30", "2026-12-22"])(
    "does not invent a receipt time from %s or from legacy duration",
    (dueAt) => {
      const ui = harness();
      const order = record({
        data: { ...record().data, dueAt, durationHours: 48 },
      });
      for (const [module, name] of [
        ["orders", "OrderCard"],
        ["order-details", "OrderDetails"],
      ]) {
        const content = text(
          ui.render(ui.load(module)[name], {
            record: order,
            snapshot: snapshot([order]),
            run: vi.fn(),
            busy: false,
          }),
        );
        expect(content).toContain("موعد الاستلام المطلوب:");
        expect(content).toContain(
          dueAt === "2026-12-22" ? "2026-12-22 · لم يحدد الوقت" : "غير محدد",
        );
        expect(content).not.toContain("مدة التنفيذ");
        expect(content).not.toContain("48 ساعة");
      }
    },
  );
});

describe("production order yarn composition in actual components", () => {
  const yarnTypes = [
    "قطن ممشط",
    "بامبو",
    "نايلون",
    "اسبان",
    "اسباندكس 70/40",
    "اسباندكس 70/20",
    "مطاط 110",
  ];

  it("starts with an unguessed dropdown and manual decimal percentage immediately after product type", () => {
    const form = formHarness();
    const output = form.render();
    const typeIndex = output.findIndex(
      (element) =>
        element.type === "Select" && element.props.label === "نوع المنتج",
    );
    const yarnIndex = output.findIndex(
      (element) =>
        element.type === "Select" && element.props.label === "نوع الخيط 1",
    );
    const sourceIndex = output.findIndex(
      (element) =>
        element.type === "Select" && element.props.label === "مصدر الطلب",
    );
    expect(yarnIndex).toBeGreaterThan(typeIndex);
    expect(yarnIndex).toBeLessThan(sourceIndex);
    expect(control(output, "Select", "نوع الخيط 1").props.value).toBe("");
    expect(control(output, "Select", "نوع الخيط 1").props.options).toEqual(
      yarnTypes.map((name) => ({ label: name, value: name })),
    );
    expect(control(output, "Field", "النسبة المئوية 1").props.value).toBe("");
    expect(
      control(output, "Field", "النسبة المئوية 1").props.keyboardType,
    ).toBe("decimal-pad");
    expect(text(output)).toContain("مجموع النسب: 0%");
    expect(text(output)).toContain("100% بالضبط");
    expect(text(output)).toContain("المواصفات الفنية: غير مسجلة");
    expect(button(output, "حذف نوع الخيط 1").props.disabled).toBe(true);
  });

  it("uses controlled rows, filters already-selected names, permits seven rows and preserves values when removing", () => {
    const ui = harness();
    const onChange = vi.fn();
    const props = {
      value: [
        { name: "قطن ممشط", percentage: "80" },
      ] as orderComposition.OrderYarnComponent[],
      onChange,
    };
    const render = () =>
      ui.render(ui.load("order-composition").OrderComposition, props);
    const add = () => {
      button(render(), "إضافة نوع خيط").props.onPress();
      props.value = onChange.mock.calls.at(-1)![0];
    };
    add();
    expect(props.value).toEqual([
      { name: "قطن ممشط", percentage: "80" },
      { name: "", percentage: "" },
    ]);
    expect(
      control(render(), "Select", "نوع الخيط 2").props.options,
    ).not.toContainEqual({ label: "قطن ممشط", value: "قطن ممشط" });
    expect(
      control(render(), "Select", "نوع الخيط 1").props.options,
    ).toContainEqual({ label: "قطن ممشط", value: "قطن ممشط" });
    while (props.value.length < 7) add();
    expect(button(render(), "إضافة نوع خيط").props.disabled).toBe(true);
    const calls = onChange.mock.calls.length;
    button(render(), "إضافة نوع خيط").props.onPress();
    expect(onChange).toHaveBeenCalledTimes(calls);
    button(render(), "حذف نوع الخيط 2").props.onPress();
    props.value = onChange.mock.calls.at(-1)![0];
    expect(props.value).toHaveLength(6);
    expect(props.value[0]).toEqual({ name: "قطن ممشط", percentage: "80" });
    expect(button(render(), "إضافة نوع خيط").props.disabled).toBe(false);
  });

  it("updates amount and read-only technical summary without deriving grams or changing the quantity", () => {
    const form = formHarness();
    form.fill();
    form.composition([
      { name: "قطن ممشط", percentage: "80" },
      { name: "نايلون", percentage: "15" },
      { name: "اسباندكس 70/40", percentage: "5" },
    ]);
    expect(text(form.render())).toContain("مجموع النسب: 100%");
    expect(text(form.render())).toContain(
      "المواصفات الفنية: قطن ممشط 80% + نايلون 15% + اسباندكس 70/40 5%",
    );
    form.change("Field", "النسبة المئوية 1", "79");
    expect(text(form.render())).toContain("مجموع النسب: 99%");
    expect(text(form.render())).toContain(
      "المواصفات الفنية: قطن ممشط 79% + نايلون 15% + اسباندكس 70/40 5%",
    );
    const output = form.render();
    expect(
      output.some(
        (element) =>
          element.type === "Field" &&
          element.props.label === "المواصفات الفنية",
      ),
    ).toBe(false);
    const summary = output.find(
      (element) =>
        element.type === "Text" &&
        element.props.accessibilityLabel === "المواصفات الفنية",
    )!;
    expect(summary).toBeDefined();
    expect(summary.props.onChange).toBeUndefined();
    expect(control(output, "Field", "زوج").props.value).toBe("36");
    expect(control(output, "Field", "درزن").props.value).toBe("3");
    expect(text(output)).not.toContain("جرام");
  });

  it.each([
    ["99", "79"],
    ["101", "81"],
    ["99.99", "79.99"],
    ["100.01", "80.01"],
  ])(
    "blocks sum %s before API and keeps the signature and draft",
    async (total, cotton) => {
      const form = formHarness();
      form.fill();
      form.composition([
        { name: "قطن ممشط", percentage: cotton },
        { name: "نايلون", percentage: "15" },
        { name: "اسباندكس 70/40", percentage: "5" },
      ]);
      expect(text(form.render())).toContain(`مجموع النسب: ${total}%`);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain("100% بالضبط");
      expect(
        control(form.render(), "Field", "النسبة المئوية 1").props.value,
      ).toBe(cotton);
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      expect(control(form.render(), "Field", "اسم المنتج").props.value).toBe(
        "جوارب اختبار",
      );
      expect(control(form.render(), "Attachments").props.value).toHaveLength(1);
      form.change("Field", "النسبة المئوية 1", "80");
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.yarnComposition).toEqual([
        { name: "قطن ممشط", percentage: 80 },
        { name: "نايلون", percentage: 15 },
        { name: "اسباندكس 70/40", percentage: 5 },
      ]);
    },
  );

  it.each([
    "",
    "0",
    "٠",
    "-1",
    "101",
    "NaN",
    "Infinity",
    "1.001",
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])(
    "rejects invalid percentage %s with no API and retains the original input",
    async (percentage) => {
      const form = formHarness();
      form.fill();
      form.composition([{ name: "قطن ممشط", percentage }]);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).not.toBe("");
      expect(
        control(form.render(), "Field", "النسبة المئوية 1").props.value,
      ).toBe(percentage);
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      if (
        ["NaN", "Infinity", "1.001", "-1", "101"].includes(String(percentage))
      )
        expect(text(form.render())).toContain("مجموع النسب: غير صالح");
    },
  );

  it.each(["", "خيط غير معروف", "قطن ممشط"])(
    "blocks missing, unknown or duplicate dropdown name %j even if a callback is tampered",
    async (name) => {
      const form = formHarness();
      form.fill();
      form.composition([
        { name: "قطن ممشط", percentage: "80" },
        { name, percentage: "20" },
      ]);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(form.errors()).toContain(
        name === "قطن ممشط" ? "مكرر" : "نوع الخيط",
      );
      expect(control(form.render(), "Signature").props.value).toBe("signed");
    },
  );

  it.each([
    ["33.33", "33.33", "33.34"],
    ["٣٣٫٣٣", "٣٣٫٣٣", "٣٣٫٣٤"],
    ["۳۳٫۳۳", "۳۳٫۳۳", "۳۳٫۳۴"],
  ])(
    "normalizes exact 100%% with fractional/Arabic inputs %s + %s + %s",
    async (first, second, third) => {
      const form = formHarness();
      form.fill();
      form.composition([
        { name: "قطن ممشط", percentage: first },
        { name: "بامبو", percentage: second },
        { name: "نايلون", percentage: third },
      ]);
      expect(text(form.render())).toContain("مجموع النسب: 100%");
      expect(text(form.render())).toContain(
        "المواصفات الفنية: قطن ممشط 33.33% + بامبو 33.33% + نايلون 33.34%",
      );
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data.yarnComposition).toEqual([
        { name: "قطن ممشط", percentage: 33.33 },
        { name: "بامبو", percentage: 33.33 },
        { name: "نايلون", percentage: 33.34 },
      ]);
      expect(form.run.mock.calls[0][0].data.pairs).toBe(36);
      expect(control(form.render(), "Select", "نوع الخيط 1").props.value).toBe(
        "",
      );
      expect(
        control(form.render(), "Field", "النسبة المئوية 1").props.value,
      ).toBe("");
    },
  );

  it("prefills stored composition on edit, updates only the draft and submits normalized percentages", async () => {
    const yarnComposition = [
      { name: "بامبو", percentage: 90.5 },
      { name: "مطاط 110", percentage: 9.5 },
    ];
    const order = record({
      data: {
        ...record().data,
        yarnComposition,
        source: "warehouse",
        dueAt: "2026-12-22T11:30:00.000Z",
        customer: { name: "عميل محفوظ", phone: "0500000001" },
        attachments: [
          {
            key: "private/operations/edit/design.pdf",
            name: "edit.pdf",
            mime: "application/pdf",
          },
        ],
      },
    });
    const form = formHarness(order);
    expect(control(form.render(), "Select", "نوع الخيط 1").props.value).toBe(
      "بامبو",
    );
    expect(
      control(form.render(), "Field", "النسبة المئوية 1").props.value,
    ).toBe(90.5);
    expect(control(form.render(), "Select", "نوع الخيط 2").props.value).toBe(
      "مطاط 110",
    );
    expect(
      control(form.render(), "Field", "النسبة المئوية 2").props.value,
    ).toBe(9.5);
    form.change("Field", "النسبة المئوية 1", "٩٠٫٢٥");
    form.change("Field", "النسبة المئوية 2", "٩٫٧٥");
    form.change("Signature", undefined, "new-signature");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      id: order.id,
      version: order.version,
      data: {
        yarnComposition: [
          { name: "بامبو", percentage: 90.25 },
          { name: "مطاط 110", percentage: 9.75 },
        ],
        pairs: 12,
      },
    });
    expect(order.data.yarnComposition).toEqual(yarnComposition);
    expect(order.data.yarnComposition[0].percentage).toBe(90.5);
  });

  it("requires manual composition entry when resaving a legacy order without fabricating a 100% default", async () => {
    const order = record({
      data: {
        ...record().data,
        source: "warehouse",
        dueAt: "2026-12-22T11:30:00.000Z",
        customer: { name: "عميل قديم", phone: "0500000001" },
        attachments: [
          {
            key: "private/operations/old/design.pdf",
            name: "old.pdf",
            mime: "application/pdf",
          },
        ],
        technicalSpecifications: "وصف قديم لا يحدد النسب",
      },
    });
    const form = formHarness(order);
    form.change("Signature", undefined, "new-signature");
    expect(control(form.render(), "Select", "نوع الخيط 1").props.value).toBe(
      "",
    );
    expect(
      control(form.render(), "Field", "النسبة المئوية 1").props.value,
    ).toBe("");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.errors()).toContain("نوع الخيط");
    expect(control(form.render(), "Signature").props.value).toBe(
      "new-signature",
    );
    form.composition([{ name: "اسبان", percentage: "100" }]);
    form.change("Signature", undefined, "new-signature");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.yarnComposition).toEqual([
      { name: "اسبان", percentage: 100 },
    ]);
    expect(order.data).not.toHaveProperty("yarnComposition");
  });

  it.each(["OrderCard", "OrderDetails"])(
    "%s derives stored composition and shows غير مسجلة for legacy data instead of trusting an old text",
    (name) => {
      for (const yarnComposition of [
        undefined,
        [
          { name: "قطن ممشط", percentage: 80 },
          { name: "نايلون", percentage: 20 },
        ],
      ]) {
        const ui = harness();
        const order = record({
          data: {
            ...record().data,
            yarnComposition,
            technicalSpecifications: "وصف مختلق غير موثوق",
          },
        });
        const output = ui.render(
          ui.load(name === "OrderCard" ? "orders" : "order-details")[name],
          {
            record: order,
            snapshot: snapshot([order]),
            run: vi.fn(),
            busy: false,
          },
        );
        expect(text(output)).toContain(
          yarnComposition
            ? "المواصفات الفنية: قطن ممشط 80% + نايلون 20%"
            : "المواصفات الفنية: غير مسجلة",
        );
        expect(text(output)).not.toContain("وصف مختلق");
      }
    },
  );
});
