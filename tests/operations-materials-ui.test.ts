import * as stageDeliveryResponse from "../shared/operations-stage-delivery-response";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as composition from "../shared/operations-order-composition";
import * as input from "../shared/operations-order-input";
import * as tracking from "../shared/operations-order-tracking";
import * as quantity from "../shared/operations-order-quantity";
import * as receipt from "../shared/operations-order-receipt";
import * as approval from "../shared/operations-order-approval";
import * as timeline from "../shared/operations-order-timeline";
import * as orderMediaHelpers from "../shared/operations-order-media";
import * as materials from "../shared/operations-materials";
import * as yarnCustody from "../shared/operations-yarn-custody";
import * as cascade from "../shared/operations-order-cascade";
import * as cascadeResponse from "../shared/operations-order-cascade-response";
import * as reportDate from "../shared/report-date-input";
import { applyCommand, operationDepartment } from "../shared/operations-engine";
import { readApiJson } from "../lib/api-response";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";
const require = createRequire(import.meta.url);
const at = "2026-12-20T07:00:00.000Z";
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const manager: OpActor = {
  id: 2,
  name: "مدير الإنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 3,
  name: "مدير المستودع",
  role: "supervisor",
  department: "storage",
  isActive: 1,
};
/** Executes the actual components/hooks in a VM, with no browser, network or database. */
function harness(actor: OpActor = admin, transport?: typeof fetch) {
  const states = new Map<string, any[]>();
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
    useEffect: () => undefined,
    useCallback: (callback: any) => callback,
  };
  const push = vi.fn();
  const ui = Object.fromEntries(
    [
      "Attachments",
      "Button",
      "Card",
      "Empty",
      "Field",
      "Notice",
      "Row",
      "Select",
      "Signature",
    ].map((name) => [name, name]),
  );
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      Platform: { OS: "web" },
      TouchableOpacity: "TouchableOpacity",
      Text: "Text",
      View: "View",
      Pressable: "Pressable",
      Image: "Image",
      Linking: { openURL: vi.fn() },
      StyleSheet: {
        create: (value: any) => value,
        flatten: (value: any) => value || {},
      },
    },
    "expo-router": { useRouter: () => ({ push }) },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "@react-native-community/datetimepicker": { default: "DateTimePicker" },
    "../shared/report-date-input": reportDate,
    "../../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "@/constants/oauth": { getApiBaseUrl: () => "https://isolated.invalid" },
    "@/lib/local-session": {
      getLocalSessionId: async () => "isolated-session",
    },
    "@/lib/api-response": { readApiJson },
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
    "../../shared/operations-stage-delivery-response": stageDeliveryResponse,
    "@/shared/operations-stage-delivery-response": stageDeliveryResponse,
    "../../shared/operations-model": model,
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-input": input,
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-quantity": quantity,
    "../../shared/operations-order-receipt": receipt,
    "../../shared/operations-order-approval": approval,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-order-media": orderMediaHelpers,
    "../../shared/operations-materials": materials,
    "../../shared/operations-yarn-custody": yarnCustody,
    "../../shared/operations-order-cascade": cascade,
    "../../shared/operations-order-cascade-response": cascadeResponse,
    "@/shared/operations-order-cascade-response": cascadeResponse,
    "../../shared/operations-engine": { operationDepartment },
    "../operations-ui": {
      ...ui,
      palette: {
        primary: "green",
        border: "gray",
        accent: "gold",
        danger: "red",
      },
      printRecords: vi.fn(),
      printHtml: vi.fn(),
    },
    "./order-details": {
      OrderDetails: "OrderDetails",
      OrderWarehouseProgress: "OrderWarehouseProgress",
      orderReceiptTime: (value: string) => value,
    },
    "../date-field": { DateField: "DateField" },
    "../time-field": { TimeField: "TimeField" },
  };
  const cache: Record<string, any> = {};
  const load = (name: string): any => {
    if (cache[name]) return cache[name];
    const exports: Record<string, any> = {};
    cache[name] = exports;
    const source = readFileSync(
      new URL(
        name === "client"
          ? "../lib/operations-client.tsx"
          : ["date-field", "time-field"].includes(name)
            ? `../components/${name}.tsx`
            : `../components/operations-production/${name}.tsx`,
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
    const expose =
      name === "orders"
        ? "\nexports.OrderForm = OrderForm; exports.OrderCard = OrderCard;"
        : name === "product-catalog"
          ? "\nexports.ProductForm = ProductForm; exports.ProductCard = ProductCard;"
          : name === "yarn"
            ? "\nexports.ProductionOrderInboxCard = ProductionOrderInboxCard;"
            : "";
    runInNewContext(code + expose, {
      exports,
      Error,
      Date,
      JSON,
      AbortController,
      setTimeout,
      clearTimeout,
      fetch: transport,
      crypto: { randomUUID: () => "ui-key" },
      require: (dependency: string) => {
        if (dependency in deps) return deps[dependency];
        if (
          [
            "./common",
            "./product-catalog",
            "./yarn",
            "./materials-request",
            "./order-composition",
            "./order-quantity",
            "./order-deletion",
            "./order-approval",
          ].includes(dependency)
        )
          return load(dependency.slice(2));
        throw new Error(`Unexpected UI dependency: ${dependency}`);
      },
    });
    // Printing is a separate integration owned by the reporting UI tests.
    // Keep the actual action hook and command builder under test here.
    if (name === "common") exports.RecordPrint = "RecordPrint";
    return exports;
  };
  const render = (Component: any, props: any) => {
    const elements: React.ReactElement<any>[] = [];
    const visit = (node: any, path: string) =>
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const nextPath = `${path}/${child.key ?? index}`;
        if (typeof child.type === "function") {
          current = states.get(nextPath) ?? [];
          states.set(nextPath, current);
          cursor = 0;
          visit((child.type as any)(child.props), `${nextPath}/component`);
        } else {
          elements.push(child);
          visit(child.props.children, nextPath);
        }
      });
    visit(React.createElement(Component, props), "root");
    return elements;
  };
  return { load, render, push };
}
function control(
  elements: React.ReactElement<any>[],
  type: string,
  label?: string,
) {
  const found = elements.find(
    (element) =>
      element.type === type && (!label || element.props.label === label),
  );
  expect(found, `${type}: ${label ?? ""}`).toBeDefined();
  return found!;
}
function button(elements: React.ReactElement<any>[], title: string) {
  const found = elements.find(
    (element) => element.type === "Button" && element.props.title === title,
  );
  expect(found, `Button: ${title}`).toBeDefined();
  return found!;
}
function texts(elements: React.ReactElement<any>[]) {
  const flatten = (node: any): string =>
    React.Children.toArray(node)
      .map((child) =>
        React.isValidElement<any>(child)
          ? flatten((child as React.ReactElement<any>).props.children)
          : String(child),
      )
      .join("");
  return (
    elements
      .filter((element) => element.type === "Text")
      .map((element) => flatten(element.props.children))
      .join("\n") +
    elements
      .filter((element) => element.type === "Notice")
      .map((element) => element.props.text)
      .join("\n") +
    elements
      .filter((element) => element.type === "Card")
      .map((element) => element.props.title || "")
      .join("\n")
  );
}
function order(overrides: Partial<OpRecord> = {}): OpRecord {
  return {
    id: "order-1",
    kind: "production_order",
    reference: "PO-001",
    status: "sent",
    version: 3,
    ownerId: 1,
    assigneeId: 2,
    createdAt: at,
    updatedAt: at,
    data: {
      name: "جوارب",
      size: "M",
      color: "أبيض",
      colorNumber: "0012",
      pairs: 23,
      sendCount: 1,
      receivedSendCount: 1,
      receivedAt: at,
      receivedBy: 2,
      receivedByName: manager.name,
    },
    ...overrides,
  };
}
const yarnLine = (i = 1) => ({
  name: `خيط ${i}`,
  number: `Y${i}`,
  color: "أبيض",
  colorNumber: "0012",
  grams: 100,
  issuedGrams: 0,
  receivedGrams: 0,
});
const rawLine = () => ({
  name: "عبوة",
  number: "R1",
  quantity: 8,
  unit: "كرتون",
  issuedQuantity: 0,
  receivedQuantity: 0,
});
function request(overrides: Partial<OpRecord> = {}): OpRecord {
  return {
    id: "materials-1",
    kind: "yarn_request",
    reference: "YARN-001",
    status: "sent",
    ownerId: 2,
    assigneeId: 3,
    version: 1,
    createdAt: at,
    updatedAt: at,
    data: {
      materialsWorkflowVersion: 2,
      productionOrderId: "order-1",
      productionManagerId: 2,
      productionManagerName: manager.name,
      warehouseManagerId: 3,
      warehouseManagerName: warehouse.name,
      lines: [yarnLine()],
      materials: [rawLine()],
      requestNotes: "تجهيز أمر الإنتاج",
      sentAt: at,
      supplyDeadlineAt: "2026-12-20T15:00:00.000Z",
      responseCount: 0,
      receivedResponseCount: 0,
    },
    ...overrides,
  };
}
function snapshot(records: OpRecord[] = [order()]): OpSnapshot {
  return {
    revision: 1,
    records,
    movements: [],
    events: [],
    staff: [admin, manager, warehouse],
    permissions: ["orders", "production"],
    serverTime: at,
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function form(actor = manager, currentOrder = order()) {
  const ui = harness(actor);
  const close = vi.fn();
  const run = vi.fn(
    async (command: OpCommand): Promise<any> => ({
      record: request({
        data: {
          ...request().data,
          ...command.data,
          requestNotes: command.data.notes,
          lines: command.data.lines.map((line: any) => ({
            ...line,
            issuedGrams: 0,
            receivedGrams: 0,
          })),
          materials: command.data.materials.map((line: any) => ({
            ...line,
            issuedQuantity: 0,
            receivedQuantity: 0,
          })),
        },
      }),
    }),
  );
  const props = {
    snapshot: snapshot([currentOrder]),
    initialOrderId: currentOrder.id,
    busy: false,
    run,
    close,
  };
  const render = () => ui.render(ui.load("materials-request").YarnForm, props);
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const press = async (title: string) => {
    button(render(), title).props.onPress();
    await settle();
  };
  const fillYarn = (i = 1) => {
    change("Field", `اسم صنف الخيط ${i}`, `قطن ${i}`);
    change("Field", `رقم صنف الخيط ${i}`, `Y${i}`);
    change("Field", `لون الخيط ${i}`, "أبيض");
    change("Field", `رقم لون الخيط ${i}`, "0012");
    change("Field", `كمية الخيط بالجرام ${i}`, "100");
  };
  const fillRaw = (i = 1) => {
    change("Field", `اسم المادة الخام ${i}`, `عبوة ${i}`);
    change("Field", `رقم صنف المادة الخام ${i}`, `R${i}`);
    change("Field", `كمية المادة الخام ${i}`, "8");
    change("Select", `وحدة المادة الخام ${i}`, "كرتون");
  };
  const fill = () => {
    fillYarn();
    change("Select", "مدير المستودعات المستلم", "3");
    change("Field", "ملاحظات الطلب والإجراءات", "تجهيز الطلب والإجراءات");
  };
  return {
    ...ui,
    props,
    close,
    run,
    render,
    change,
    press,
    fillYarn,
    fillRaw,
    fill,
  };
}
function card(actor = warehouse, current = request()) {
  const ui = harness(actor);
  const run = vi.fn(async (command: OpCommand): Promise<any> => {
    const before = props.record;
    const data = { ...before.data };
    const saved = { ...before, data, version: before.version + 1 };
    if (command.action === "yarn.warehouseReceive") {
      Object.assign(data, {
        warehouseReceiptNotes: command.data.notes,
        warehouseReceivedAt: at,
        warehouseReceivedBy: actor.id,
        warehouseReceivedByName: actor.name,
        warehouseReceiveSignature: command.data.signature,
      });
      saved.status = "warehouse_received";
    } else if (command.action === "yarn.issue") {
      Object.assign(data, {
        warehouseNotes: command.data.notes,
        respondedAt: at,
        respondedBy: actor.id,
        respondedByName: actor.name,
        issueSignature: command.data.signature,
        responseCount: data.responseCount + 1,
        shortageDueAt: command.data.shortageDueAt,
      });
      data.lines = data.lines.map((line: any, i: number) => ({
        ...line,
        issuedGrams: line.issuedGrams + command.data.lines[i].issuedGrams,
      }));
      data.materials = data.materials.map((line: any, i: number) => ({
        ...line,
        issuedQuantity:
          line.issuedQuantity + command.data.materials[i].issuedQuantity,
      }));
      saved.status = command.data.mode === "full" ? "issued" : "partial";
      saved.assigneeId = data.productionManagerId;
    } else {
      Object.assign(data, {
        receiptNotes: command.data.notes,
        receivedAt: at,
        receivedBy: actor.id,
        receivedByName: actor.name,
        receiveSignature: command.data.signature,
        receivedResponseCount: data.responseCount,
      });
      data.lines = data.lines.map((line: any) => ({
        ...line,
        receivedGrams: line.issuedGrams,
      }));
      data.materials = data.materials.map((line: any) => ({
        ...line,
        receivedQuantity: line.issuedQuantity,
      }));
      const incomplete =
        data.lines.some((line: any) => line.grams > line.issuedGrams) ||
        data.materials.some((line: any) => line.quantity > line.issuedQuantity);
      saved.status = incomplete ? "partial" : "received";
      saved.assigneeId = incomplete
        ? data.warehouseManagerId
        : data.productionManagerId;
    }
    return { record: saved };
  });
  const props = {
    snapshot: snapshot([order(), current]),
    record: current,
    busy: false,
    run,
  };
  const render = () => ui.render(ui.load("materials-request").YarnCard, props);
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const press = async (title: string) => {
    button(render(), title).props.onPress();
    await settle();
  };
  return { ...ui, props, run, render, change, press };
}
const receivedWarehouse = () =>
  request({
    status: "warehouse_received",
    data: {
      ...request().data,
      warehouseReceivedAt: at,
      warehouseReceivedBy: 3,
      warehouseReceivedByName: warehouse.name,
      warehouseReceiptNotes: "وصل الطلب",
      warehouseReceiveSignature: "signed",
    },
  });

describe("materials request actual UI and useAction", () => {
  it("requires a linked currently received order and displays its identity and pairs/dozens", async () => {
    const ui = form();
    const options = control(ui.render(), "Select", "أمر الإنتاج المرتبط").props
      .options;
    expect(options.map((option: any) => option.label).join(" ")).not.toContain(
      "بدون ربط",
    );
    expect(options[1].label).toContain("PO-001");
    expect(texts(ui.render())).toContain("23 زوج");
    expect(texts(ui.render())).toContain("1 درزن و11 زوج");
    ui.fill();
    ui.change("Select", "أمر الإنتاج المرتبط", "");
    await ui.press("مراجعة طلب المواد");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Select", "أمر الإنتاج المرتبط", "order-1");
    ui.props.snapshot.records[0].data.receivedSendCount = 0;
    await ui.press("مراجعة طلب المواد");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("استلم الإرسال الحالي");
  });
  it.each([
    { ...manager, role: "user" },
    { ...manager, id: 9 },
    { ...manager, isActive: 0 },
    admin,
  ])(
    "denies worker, unassigned manager/admin and inactive creator %j",
    async (actor) => {
      const ui = form(actor);
      ui.fill();
      await ui.press("مراجعة طلب المواد");
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.render().some((element) => element.type === "Signature")).toBe(
        false,
      );
    },
  );
  it("allows assigned admin and lists active warehouse managers/supervisors/admins including aliases only", () => {
    const ui = form({ ...admin, id: 2 });
    ui.props.snapshot.staff.push(
      { id: 8, name: "عامل", role: "user", department: "warehouse" },
      {
        id: 9,
        name: "موقوف",
        role: "manager",
        department: "warehouse",
        isActive: 0,
      } as any,
      {
        id: 10,
        name: "مشرف عربي",
        role: "supervisor",
        department: "إدارة المستودعات",
      },
    );
    expect(
      control(
        ui.render(),
        "Select",
        "مدير المستودعات المستلم",
      ).props.options.map((option: any) => option.value),
    ).toEqual(["", "1", "3", "10"]);
    expect(button(ui.render(), "مراجعة طلب المواد").props.disabled).toBe(false);
  });
  it("enforces fifteen combined rows, blocks a sixteenth and rejects empty rows", async () => {
    const ui = form();
    ui.fill();
    ui.change("Select", "محتوى طلب المواد", "both");
    for (let i = 0; i < 13; i++) await ui.press("إضافة بند خيوط");
    expect(texts(ui.render())).toContain("إجمالي البنود: 15 / 15");
    expect(button(ui.render(), "إضافة بند مادة خام").props.disabled).toBe(true);
    await ui.press("إضافة بند مادة خام");
    expect(
      ui
        .render()
        .filter(
          (element) =>
            element.type === "Field" &&
            /^اسم صنف الخيط/.test(element.props.label),
        ),
    ).toHaveLength(14);
    await ui.press("مراجعة طلب المواد");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("اسم صنف الخيط 2 مطلوب");
  });
  it("sends fifteen actual lines atomically only after review and signature", async () => {
    const ui = form();
    ui.fill();
    for (let i = 2; i <= 15; i++) {
      await ui.press("إضافة بند خيوط");
      ui.fillYarn(i);
    }
    await ui.press("مراجعة طلب المواد");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("قطن 15");
    await ui.press("تأكيد إرسال طلب المواد للمستودعات");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "signed");
    await ui.press("تأكيد إرسال طلب المواد للمستودعات");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "yarn.submit",
      data: {
        productionOrderId: "order-1",
        warehouseManagerId: 3,
        notes: "تجهيز الطلب والإجراءات",
        signature: "signed",
        attachments: [],
        materials: [],
      },
    });
    expect(ui.run.mock.calls[0][0].data.lines).toHaveLength(15);
    expect(Object.keys(ui.run.mock.calls[0][0].data.lines[0]).sort()).toEqual([
      "color",
      "colorNumber",
      "grams",
      "name",
      "number",
    ]);
    expect(ui.close).toHaveBeenCalledOnce();
  });
  it.each(["materials", "both"])(
    "supports %s and explicit other unit, without section metadata or issued fields",
    async (content) => {
      const ui = form();
      ui.fill();
      ui.change("Select", "محتوى طلب المواد", content);
      ui.fillRaw();
      ui.change("Select", "وحدة المادة الخام 1", "أخرى");
      await ui.press("مراجعة طلب المواد");
      expect(texts(ui.render())).toContain("اسم الوحدة الأخرى 1 مطلوب");
      ui.change("Field", "اسم الوحدة الأخرى 1", "لفة");
      await ui.press("مراجعة طلب المواد");
      ui.change("Signature", undefined, "signed");
      await ui.press("تأكيد إرسال طلب المواد للمستودعات");
      const data = ui.run.mock.calls[0][0].data;
      expect(data.lines).toHaveLength(content === "materials" ? 0 : 1);
      expect(data.materials).toEqual([
        {
          name: "عبوة 1",
          number: "R1",
          quantity: 8,
          unit: "أخرى",
          otherUnit: "لفة",
        },
      ]);
      expect(data.content).toBeUndefined();
      expect(data.productionManagerId).toBeUndefined();
      expect(ui.close).toHaveBeenCalledOnce();
    },
  );
  it.each(["", " ", "x".repeat(4001)])(
    "rejects empty/overlong request notes",
    async (notes) => {
      const ui = form();
      ui.fill();
      ui.change("Field", "ملاحظات الطلب والإجراءات", notes);
      await ui.press("مراجعة طلب المواد");
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.render().some((element) => element.type === "Signature")).toBe(
        false,
      );
    },
  );
  it.each([
    undefined,
    { record: { id: "incomplete", status: "sent", assigneeId: 3, data: {} } },
  ])(
    "retains inputs/signature on incomplete submit response %j",
    async (response) => {
      const ui = form();
      ui.fill();
      await ui.press("مراجعة طلب المواد");
      ui.change("Signature", undefined, "preserved");
      ui.run.mockResolvedValueOnce(response);
      await ui.press("تأكيد إرسال طلب المواد للمستودعات");
      expect(control(ui.render(), "Signature").props.value).toBe("preserved");
      expect(texts(ui.render())).toContain("قطن 1");
      expect(ui.close).not.toHaveBeenCalled();
      expect(texts(ui.render())).toContain("احتُفظ بالحقول والتوقيع");
    },
  );
  it("preserves on thrown submit failure and accepts optional missing color number", async () => {
    const ui = form();
    ui.fill();
    ui.change("Field", "رقم لون الخيط 1", "");
    await ui.press("مراجعة طلب المواد");
    ui.change("Signature", undefined, "signed");
    ui.run.mockRejectedValueOnce(new Error("تعذر الاتصال"));
    await ui.press("تأكيد إرسال طلب المواد للمستودعات");
    expect(control(ui.render(), "Signature").props.value).toBe("signed");
    await ui.press("تأكيد إرسال طلب المواد للمستودعات");
    expect(ui.run.mock.calls[1][0].data.lines[0].colorNumber).toBe("");
  });
});

describe("materials warehouse/production actual round UI", () => {
  it("opens without API, requires notes/signature, confirms warehouse receipt once", async () => {
    const ui = card();
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("استلام طلب المواد");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تأكيد استلام المستودع");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change(
      "Field",
      "ملاحظات وإجراءات استلام المستودع",
      "تم استلام ومراجعة الطلب",
    );
    await ui.press("تأكيد استلام المستودع");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "warehouse-signature");
    await ui.press("تأكيد استلام المستودع");
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "yarn.warehouseReceive",
      id: "materials-1",
      version: 1,
      data: {
        notes: "تم استلام ومراجعة الطلب",
        signature: "warehouse-signature",
      },
    });
    ui.props.record = (await ui.run.mock.results[0].value).record;
    expect(button(ui.render(), "تجهيز طلب المواد")).toBeDefined();
    expect(
      ui
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            element.props.title === "استلام طلب المواد",
        ),
    ).toBe(false);
  });
  it.each([
    admin,
    { ...warehouse, id: 7 },
    { ...warehouse, role: "user" },
    { ...warehouse, isActive: 0 },
  ])("denies warehouse actions for nonassigned/ordinary actor %j", (actor) => {
    const ui = card(actor);
    expect(
      ui
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            /استلام طلب المواد|تجهيز طلب المواد/.test(element.props.title),
        ),
    ).toBe(false);
    expect(texts(ui.render())).toContain(actor.name);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("requires electronic Riyadh date/time without defaults and permits zero partial availability", async () => {
    const ui = card(warehouse, receivedWarehouse());
    await ui.press("تجهيز طلب المواد");
    expect(
      control(ui.render(), "DateField", "تاريخ توفير النواقص").props.value,
    ).toBe("");
    expect(
      control(ui.render(), "DateField", "تاريخ توفير النواقص").props
        .defaultToToday,
    ).toBe(false);
    expect(
      control(ui.render(), "TimeField", "وقت توفير النواقص").props.value,
    ).toBe("");
    ui.change(
      "Field",
      "ملاحظات التجهيز والرد",
      "غير متوفر؛ متابعة نموذج الشراء",
    );
    ui.change("Signature", undefined, "issue-sig");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("DateField", "تاريخ توفير النواقص", "2026-12-21");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("TimeField", "وقت توفير النواقص", "14:30");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "yarn.issue",
      data: {
        mode: "partial",
        lines: [{ index: 0, issuedGrams: 0 }],
        materials: [{ index: 0, issuedQuantity: 0 }],
        shortageDueAt: "2026-12-21T11:30:00.000Z",
        signature: "issue-sig",
      },
    });
    expect(texts(ui.render())).not.toContain("تعذر تأكيد الرد");
  });
  it("displays fifteen issuer rows and issues full remaining quantities in separate units", async () => {
    const current = receivedWarehouse();
    current.data.lines = Array.from({ length: 14 }, (_, i) => yarnLine(i + 1));
    const ui = card(warehouse, current);
    await ui.press("تجهيز طلب المواد");
    expect(
      ui
        .render()
        .filter(
          (element) =>
            element.type === "Field" &&
            /كمية صرف الخيط/.test(element.props.label),
        ),
    ).toHaveLength(14);
    expect(texts(ui.render())).toContain("خيط 14");
    expect(texts(ui.render())).toContain("مادة خام 1: عبوة");
    ui.change("Select", "حالة توفر الطلب", "full");
    ui.change("Field", "ملاحظات التجهيز والرد", "تم تجهيز كامل الكمية");
    ui.change("Signature", undefined, "signed");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run.mock.calls[0][0].data.lines).toHaveLength(14);
    expect(ui.run.mock.calls[0][0].data.materials).toEqual([
      { index: 0, issuedQuantity: 8 },
    ]);
    expect(ui.run.mock.calls[0][0].data.shortageDueAt).toBeUndefined();
  });
  it("rejects overissue and partial without shortage, retaining signature", async () => {
    const ui = card(warehouse, receivedWarehouse());
    await ui.press("تجهيز طلب المواد");
    ui.change("Field", "ملاحظات التجهيز والرد", "مراجعة");
    ui.change("Signature", undefined, "signed");
    ui.change("Field", "كمية صرف الخيط 1 بالجرام", "101");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "كمية صرف الخيط 1 بالجرام", "100");
    ui.change("Field", "كمية صرف المادة الخام 1", "8");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("نقصًا فعليًا");
    expect(control(ui.render(), "Signature").props.value).toBe("signed");
  });
  it("requires production ack before a second issue; partial ack returns warehouse without synthetic receipt; full second ack closes", async () => {
    const first = card(warehouse, receivedWarehouse());
    await first.press("تجهيز طلب المواد");
    first.change("Field", "كمية صرف الخيط 1 بالجرام", "40");
    first.change("Field", "كمية صرف المادة الخام 1", "3");
    first.change("Field", "ملاحظات التجهيز والرد", "صرف المتاح وتأمين الباقي");
    first.change("DateField", "تاريخ توفير النواقص", "2026-12-21");
    first.change("TimeField", "وقت توفير النواقص", "11:00");
    first.change("Signature", undefined, "issue-1");
    await first.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    const partial = (await first.run.mock.results[0].value).record;
    expect(
      card(warehouse, partial)
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            element.props.title === "تجهيز طلب المواد",
        ),
    ).toBe(false);
    for (const actor of [
      admin,
      { ...manager, id: 8 },
      { ...manager, role: "user" },
    ])
      expect(
        card(actor, partial)
          .render()
          .some(
            (element) =>
              element.type === "Button" &&
              element.props.title === "تم الاستلام",
          ),
      ).toBe(false);
    const production = card(manager, partial);
    await production.press("تم الاستلام");
    expect(production.run).not.toHaveBeenCalled();
    production.change(
      "Field",
      "ملاحظات وإجراءات استلام الإنتاج",
      "استلمت المتاح وبانتظار الباقي",
    );
    production.change("Signature", undefined, "receive-1");
    await production.press("تأكيد استلام الإنتاج وحفظ الملاحظات");
    const ack = (await production.run.mock.results[0].value).record;
    expect(ack.status).toBe("partial");
    expect(ack.assigneeId).toBe(3);
    expect(texts(production.render())).not.toContain("تعذر تأكيد الرد");
    const second = card(warehouse, ack);
    expect(
      second
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            element.props.title === "استلام طلب المواد",
        ),
    ).toBe(false);
    await second.press("تجهيز طلب المواد");
    second.change("Select", "حالة توفر الطلب", "full");
    second.change("Field", "ملاحظات التجهيز والرد", "تم تأمين كامل النواقص");
    second.change("Signature", undefined, "issue-2");
    await second.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(second.run.mock.calls[0][0].data.lines).toEqual([
      { index: 0, issuedGrams: 60 },
    ]);
    expect(second.run.mock.calls[0][0].data.materials).toEqual([
      { index: 0, issuedQuantity: 5 },
    ]);
    const last = card(manager, (await second.run.mock.results[0].value).record);
    await last.press("تم الاستلام");
    last.change(
      "Field",
      "ملاحظات وإجراءات استلام الإنتاج",
      "تم استلام كامل المواد",
    );
    last.change("Signature", undefined, "receive-2");
    await last.press("تأكيد استلام الإنتاج وحفظ الملاحظات");
    expect((await last.run.mock.results[0].value).record.status).toBe(
      "received",
    );
    expect(texts(last.render())).not.toContain("تعذر تأكيد الرد");
  });
  it.each(["warehouseReceive", "issue", "receive"])(
    "requires <=4000 notes and retains fields/signature on incomplete %s",
    async (step) => {
      const pending = request({
        status: "partial",
        assigneeId: 2,
        data: { ...receivedWarehouse().data, responseCount: 1 },
      });
      const ui = card(
        step === "receive" ? manager : warehouse,
        step === "warehouseReceive"
          ? request()
          : step === "issue"
            ? receivedWarehouse()
            : pending,
      );
      const open =
        step === "warehouseReceive"
          ? "استلام طلب المواد"
          : step === "issue"
            ? "تجهيز طلب المواد"
            : "تم الاستلام";
      const confirm =
        step === "warehouseReceive"
          ? "تأكيد استلام المستودع"
          : step === "issue"
            ? "تأكيد التجهيز وإرسال الرد للإنتاج"
            : "تأكيد استلام الإنتاج وحفظ الملاحظات";
      const label =
        step === "warehouseReceive"
          ? "ملاحظات وإجراءات استلام المستودع"
          : step === "issue"
            ? "ملاحظات التجهيز والرد"
            : "ملاحظات وإجراءات استلام الإنتاج";
      await ui.press(open);
      ui.change("Signature", undefined, "preserved");
      if (step === "issue") ui.change("Select", "حالة توفر الطلب", "full");
      await ui.press(confirm);
      expect(ui.run).not.toHaveBeenCalled();
      ui.change("Field", label, "x".repeat(4001));
      await ui.press(confirm);
      expect(ui.run).not.toHaveBeenCalled();
      ui.change("Field", label, "إجراءات محفوظة");
      ui.run.mockResolvedValueOnce(undefined);
      await ui.press(confirm);
      expect(control(ui.render(), "Signature").props.value).toBe("preserved");
      expect(control(ui.render(), "Field", label).props.value).toBe(
        "إجراءات محفوظة",
      );
      expect(texts(ui.render())).toContain("احتُفظ بالحقول والتوقيع");
    },
  );
  it("keeps legacy >15 lines, missing color number and issued history readable without writes", () => {
    const current = request({
      data: {
        lines: Array.from({ length: 19 }, (_, i) => ({
          name: `قديم ${i}`,
          number: `${i}`,
          color: "أبيض",
          grams: 100,
          issuedGrams: 25,
        })),
        signature: "old-signature",
      },
    });
    const ui = card(warehouse, current);
    expect(texts(ui.render())).toContain("قديم 18");
    expect(texts(ui.render())).toContain("المصروف 25 جم");
    expect(texts(ui.render())).toContain("سجل سابق");
    expect(ui.run).not.toHaveBeenCalled();
    expect(current.data.lines).toHaveLength(19);
  });
  it("displays actual purchase reference, raw shortages and historical round snapshots, no external purchase button", () => {
    const ui = card();
    ui.props.snapshot.records.push({
      ...request(),
      id: "purchase-1",
      kind: "purchase_request",
      reference: "PURCHASE-001",
      status: "pending",
      data: {
        yarnRequestId: "materials-1",
        lines: [{ ...yarnLine(), missingGrams: 60 }],
        materials: [{ ...rawLine(), missingQuantity: 5 }],
      },
    });
    ui.props.snapshot.events.push({
      id: "event-1",
      key: "event-key",
      recordId: "materials-1",
      recordKind: "yarn_request",
      action: "yarn.issue",
      at,
      actorId: 3,
      actorName: warehouse.name,
      version: 2,
      signature: "data:image/png;base64,c2lnbmVk",
      snapshot: {
        ...request().data,
        warehouseNotes: "الجولة الأولى",
        shortageDueAt: "2026-12-21T08:00:00.000Z",
      },
    });
    const output = ui.render();
    expect(texts(output)).toContain("PURCHASE-001");
    expect(texts(output)).toContain("بانتظار تأمين النواقص");
    expect(texts(output)).toContain("5 كرتون");
    expect(texts(output)).toContain("الجولة الأولى");
    expect(ui.run).not.toHaveBeenCalled();
  });
});

describe("materials UI real engine/client contract without network or DB", () => {
  const signature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
  it("retains drafts and nonce through HTML failure and an incomplete committed response, then retries without duplication", async () => {
    let state = {
      revision: 1,
      records: [order()],
      events: [] as model.OpEvent[],
      movements: [] as model.OpMovement[],
    };
    const commands: OpCommand[] = [];
    let fail = true;
    let loseCommittedResponse = true;
    const transport = vi.fn(async (url: any, init?: RequestInit) => {
      if (String(url).includes("operations.snapshot"))
        return new Response(
          JSON.stringify({
            result: { data: { json: { ...snapshot(), ...state } } },
          }),
          { headers: { "content-type": "application/json" } },
        );
      const command: OpCommand = JSON.parse(String(init?.body)).json;
      commands.push(command);
      if (fail) {
        fail = false;
        return new Response("<html>gateway failure</html>", {
          status: 502,
          headers: { "content-type": "text/html" },
        });
      }
      const result = applyCommand(state, command, manager, new Date(at), {
        staff: [admin, manager, warehouse],
      });
      state = result.state;
      if (loseCommittedResponse) {
        loseCommittedResponse = false;
        return new Response(
          JSON.stringify({ result: { data: { json: {} } } }),
          {
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          result: {
            data: {
              json: { ...result, snapshot: { ...snapshot(), ...state } },
            },
          },
        }),
        { headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    const ui = harness(manager, transport);
    let client: any;
    const close = vi.fn();
    function Host() {
      client = ui.load("client").useOperations();
      return client.snapshot
        ? React.createElement(ui.load("materials-request").YarnForm, {
            snapshot: client.snapshot,
            run: client.run,
            busy: client.busy,
            initialOrderId: "order-1",
            close,
          })
        : null;
    }
    const render = () => ui.render(Host, {});
    const change = (type: string, label: string | undefined, value: any) =>
      control(render(), type, label).props.onChange(value);
    const press = async (title: string) => {
      button(render(), title).props.onPress();
      await settle();
    };
    render();
    await client.reload();
    for (const [label, value] of [
      ["اسم صنف الخيط 1", "قطن"],
      ["رقم صنف الخيط 1", "001"],
      ["لون الخيط 1", "أبيض"],
      ["كمية الخيط بالجرام 1", "0.3"],
      ["ملاحظات الطلب والإجراءات", "تجهيز ومراجعة"],
    ])
      change("Field", label, value);
    change("Select", "مدير المستودعات المستلم", "3");
    await press("مراجعة طلب المواد");
    expect(commands).toHaveLength(0);
    change("Signature", undefined, signature);
    await press("تأكيد إرسال طلب المواد للمستودعات");
    expect(control(render(), "Signature").props.value).toBe(signature);
    expect(close).not.toHaveBeenCalled();
    await press("تأكيد إرسال طلب المواد للمستودعات");
    expect(commands).toHaveLength(2);
    expect(control(render(), "Signature").props.value).toBe(signature);
    expect(close).not.toHaveBeenCalled();
    expect(client.message).toBe("");
    expect(
      state.records.filter((record) => record.kind === "yarn_request"),
    ).toHaveLength(1);
    const committedRevision = state.revision;
    await press("تأكيد إرسال طلب المواد للمستودعات");
    expect(commands).toHaveLength(3);
    expect(commands[0].key).toBe(commands[1].key);
    expect(commands[1].key).toBe(commands[2].key);
    expect(state.revision).toBe(committedRevision);
    render();
    expect(client.message).toContain("تم تنفيذه مسبقًا");
    expect(commands[1].action).toBe("yarn.submit");
    expect(
      state.records.filter((record) => record.kind === "yarn_request"),
    ).toHaveLength(1);
    expect(close).toHaveBeenCalledOnce();
    expect(
      state.records.find((record) => record.kind === "yarn_request")?.data
        .supplyDeadlineAt,
    ).toBe(materials.materialsDeadline(at));
  });
  it("accepts fixed-point real engine partial rounds including 0.1 + 0.2 and raw-only/full acknowledgement", async () => {
    let state = {
      revision: 1,
      records: [order()],
      events: [] as model.OpEvent[],
      movements: [] as model.OpMovement[],
    };
    let sequence = 0;
    const execute = async (command: OpCommand, actor: OpActor) => {
      const result = applyCommand(
        state,
        { ...command, key: `ui-round-${++sequence}` },
        actor,
        new Date(at),
        { staff: [admin, manager, warehouse] },
      );
      state = result.state;
      return result;
    };
    const original = await execute(
      {
        key: "initial",
        action: "yarn.submit",
        data: {
          productionOrderId: "order-1",
          warehouseManagerId: 3,
          lines: [{ name: "قطن", number: "001", color: "أبيض", grams: 0.3 }],
          materials: [
            { name: "مادة", number: "R1", quantity: 0.3, unit: "حبة" },
          ],
          notes: "إعداد الطلب",
          signature,
        },
      },
      manager,
    );
    const receiveWarehouse = card(warehouse, original.record!);
    receiveWarehouse.props.run = vi.fn((command: OpCommand) =>
      execute(command, warehouse),
    );
    await receiveWarehouse.press("استلام طلب المواد");
    receiveWarehouse.change(
      "Field",
      "ملاحظات وإجراءات استلام المستودع",
      "وصل الطلب",
    );
    receiveWarehouse.change("Signature", undefined, signature);
    await receiveWarehouse.press("تأكيد استلام المستودع");
    expect(texts(receiveWarehouse.render())).not.toContain("تعذر تأكيد الرد");
    let current = state.records.find(
      (record) => record.kind === "yarn_request",
    )!;
    for (const [amount, mode] of [
      ["0.1", "partial"],
      ["0.2", "full"],
    ]) {
      const issue = card(warehouse, current);
      issue.props.run = vi.fn((command: OpCommand) =>
        execute(command, warehouse),
      );
      await issue.press("تجهيز طلب المواد");
      issue.change("Field", "كمية صرف الخيط 1 بالجرام", amount);
      issue.change("Field", "كمية صرف المادة الخام 1", amount);
      issue.change("Select", "حالة توفر الطلب", mode);
      if (mode === "partial") {
        issue.change("DateField", "تاريخ توفير النواقص", "2026-12-21");
        issue.change("TimeField", "وقت توفير النواقص", "13:00");
      }
      issue.change("Field", "ملاحظات التجهيز والرد", "تجهيز الجولة");
      issue.change("Signature", undefined, signature);
      await issue.press("تأكيد التجهيز وإرسال الرد للإنتاج");
      expect(texts(issue.render())).not.toContain("تعذر تأكيد الرد");
      current = state.records.find((record) => record.kind === "yarn_request")!;
      const ack = card(manager, current);
      ack.props.run = vi.fn((command: OpCommand) => execute(command, manager));
      await ack.press("تم الاستلام");
      ack.change("Field", "ملاحظات وإجراءات استلام الإنتاج", "استلام الجولة");
      ack.change("Signature", undefined, signature);
      await ack.press("تأكيد استلام الإنتاج وحفظ الملاحظات");
      expect(texts(ack.render())).not.toContain("تعذر تأكيد الرد");
      current = state.records.find((record) => record.kind === "yarn_request")!;
    }
    expect(current.status).toBe("received");
    expect(current.data.lines[0].receivedGrams).toBe(0.3);
    expect(current.data.materials[0].receivedQuantity).toBe(0.3);
    expect(current.data.responseCount).toBe(2);
    expect(current.data.receivedResponseCount).toBe(2);
  });
  it("rejects section overflow without dropping hidden inputs and allows exact 4000 notes", async () => {
    const ui = form();
    ui.fill();
    for (let i = 2; i <= 15; i++) {
      await ui.press("إضافة بند خيوط");
      ui.fillYarn(i);
    }
    ui.change("Select", "محتوى طلب المواد", "both");
    await settle();
    expect(control(ui.render(), "Select", "محتوى طلب المواد").props.value).toBe(
      "yarn",
    );
    expect(texts(ui.render())).toContain("احذف بندًا أو أكثر");
    ui.change("Field", "ملاحظات الطلب والإجراءات", "x".repeat(4000));
    await ui.press("مراجعة طلب المواد");
    ui.change("Signature", undefined, "signed");
    await ui.press("تأكيد إرسال طلب المواد للمستودعات");
    expect(ui.run.mock.calls[0][0].data.lines).toHaveLength(15);
  });
});

describe("materials UI final raw-only and preservation regressions", () => {
  it("issues and acknowledges raw-only requests with no grams or new-product input", async () => {
    const current = receivedWarehouse();
    current.data.lines = [];
    const store = card(warehouse, current);
    await store.press("تجهيز طلب المواد");
    expect(
      store
        .render()
        .some(
          (element) =>
            element.type === "Field" && /الخيط/.test(element.props.label),
        ),
    ).toBe(false);
    store.change("Select", "حالة توفر الطلب", "full");
    store.change("Field", "ملاحظات التجهيز والرد", "صرف المواد الخام فقط");
    store.change("Signature", undefined, "raw-sig");
    await store.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(store.run.mock.calls[0][0].data.lines).toEqual([]);
    expect(store.run.mock.calls[0][0].data.materials).toEqual([
      { index: 0, issuedQuantity: 8 },
    ]);
    const production = card(
      manager,
      (await store.run.mock.results[0].value).record,
    );
    await production.press("تم الاستلام");
    production.change(
      "Field",
      "ملاحظات وإجراءات استلام الإنتاج",
      "تم استلام المواد الخام",
    );
    production.change("Signature", undefined, "raw-ack");
    await production.press("تأكيد استلام الإنتاج وحفظ الملاحظات");
    expect((await production.run.mock.results[0].value).record.status).toBe(
      "received",
    );
    expect(texts(production.render())).not.toContain("تعذر تأكيد الرد");
  });
  it("rejects overprecision before API and clears no fields after a wrong-recipient receipt response", async () => {
    const ui = card(warehouse, receivedWarehouse());
    await ui.press("تجهيز طلب المواد");
    ui.change("Field", "كمية صرف الخيط 1 بالجرام", "0.0001");
    ui.change("Field", "ملاحظات التجهيز والرد", "فحص الدقة");
    ui.change("Signature", undefined, "preserved");
    await ui.press("تأكيد التجهيز وإرسال الرد للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("ثلاث خانات عشرية");
    const received = card();
    await received.press("استلام طلب المواد");
    received.change(
      "Field",
      "ملاحظات وإجراءات استلام المستودع",
      "مراجعة محفوظة",
    );
    received.change("Signature", undefined, "preserved");
    received.run.mockResolvedValueOnce({
      record: request({
        status: "warehouse_received",
        assigneeId: 99,
        version: 2,
        data: {
          ...request().data,
          warehouseReceiptNotes: "مراجعة محفوظة",
          warehouseReceivedBy: 3,
          warehouseReceivedAt: at,
          warehouseReceiveSignature: "preserved",
        },
      }),
    });
    await received.press("تأكيد استلام المستودع");
    expect(control(received.render(), "Signature").props.value).toBe(
      "preserved",
    );
    expect(
      control(received.render(), "Field", "ملاحظات وإجراءات استلام المستودع")
        .props.value,
    ).toBe("مراجعة محفوظة");
  });
  it("shows snapshot product identity when receiver cannot see original order; server deadline is not recalculated", () => {
    const current = request({
      data: {
        ...request().data,
        name: "منتج محفوظ",
        size: "L",
        color: "أزرق",
        pairs: 24,
        orderNumber: "PO-PRIVATE",
        orderDate: at,
      },
    });
    const ui = card(warehouse, current);
    ui.props.snapshot.records = [current];
    const output = texts(ui.render());
    expect(output).toContain("منتج محفوظ");
    expect(output).toContain("24 زوج");
    expect(output).toContain("PO-PRIVATE");
    expect(current.data.supplyDeadlineAt).toBe("2026-12-20T15:00:00.000Z");
  });
});

describe("materials actual date/time picker empty DOM regression", () => {
  it("passes no-default props through the actual native/web pickers and starts both DOM values empty", async () => {
    const ui = card(warehouse, receivedWarehouse());
    await ui.press("تجهيز طلب المواد");
    const dateProps = control(
      ui.render(),
      "DateField",
      "تاريخ توفير النواقص",
    ).props;
    const timeProps = control(
      ui.render(),
      "TimeField",
      "وقت توفير النواقص",
    ).props;
    expect(dateProps.defaultToToday).toBe(false);
    const pickerUi = harness(warehouse);
    const dates = pickerUi.render(
      pickerUi.load("date-field").DateField,
      dateProps,
    );
    const times = pickerUi.render(
      pickerUi.load("time-field").TimeField,
      timeProps,
    );
    const dateInput = dates.find(
      (element) => element.type === "input" && element.props.type === "date",
    )!;
    const timeInput = times.find(
      (element) => element.type === "input" && element.props.type === "time",
    )!;
    expect(dateInput.props.value).toBe("");
    expect(timeInput.props.value).toBe("");
    expect(ui.run).not.toHaveBeenCalled();
    dateInput.props.onChange({ currentTarget: { value: "2026-12-21" } });
    timeInput.props.onChange({ currentTarget: { value: "14:30" } });
    expect(
      control(ui.render(), "DateField", "تاريخ توفير النواقص").props.value,
    ).toBe("2026-12-21");
    expect(
      control(ui.render(), "TimeField", "وقت توفير النواقص").props.value,
    ).toBe("14:30");
  });
});
