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
import {
  isRecordVoided,
  operationDepartment,
} from "../shared/operations-engine";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-18T07:00:00.000Z";
const admin: OpActor = { id: 1, name: "أدمن", role: "admin", isActive: 1 };
const sales: OpActor = {
  id: 3,
  name: "مندوب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const manager: OpActor = {
  id: 2,
  name: "مدير الإنتاج",
  role: "manager",
  department: "production",
  isActive: 1,
};
const approvalManager: OpActor = {
  id: 4,
  name: "مدير التسويق والمبيعات",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const product = (overrides: Partial<OpRecord> = {}): OpRecord => ({
  id: "op-1-1",
  kind: "product",
  reference: "PRODUCT-000001",
  status: "active",
  ownerId: 1,
  assigneeId: null,
  version: 2,
  createdAt: at,
  updatedAt: at,
  data: {
    name: "جوارب رياضية",
    size: "M",
    color: "أبيض",
    colorNumber: "0012",
    type: "رياضي",
    yarnComposition: [
      { name: "قطن ممشط", percentage: 80 },
      { name: "نايلون", percentage: 20 },
    ],
    technicalSpecifications: "قطن ممشط 80% + نايلون 20%",
  },
  ...overrides,
});
const order = (overrides: Partial<OpRecord> = {}): OpRecord => ({
  id: "op-2-1",
  kind: "production_order",
  reference: "PO-001",
  status: "sent",
  ownerId: 1,
  assigneeId: 2,
  version: 3,
  createdAt: at,
  updatedAt: at,
  data: {
    ...product().data,
    productId: product().id,
    productVersion: 2,
    pairs: 12,
    source: "warehouse",
    orderKind: "product",
    dueAt: "2026-12-22T11:30:00.000Z",
    customer: { name: "عميل", phone: "0500000000", responsible: "" },
    attachments: [{ key: "private/operations/design.pdf", name: "design.pdf" }],
    sendCount: 1,
  },
  ...overrides,
});
const snapshot = (
  records: OpRecord[] = [],
  products?: OpRecord[],
): OpSnapshot => ({
  revision: 1,
  records,
  movements: [],
  events: [],
  permissions: ["orders", "production"],
  staff: [manager],
  orderApprovalManagers: [approvalManager],
  serverTime: at,
  ...(products ? { productCatalog: products } : {}),
});

/** Executes the actual components/hooks in a VM, with no browser, network or database. */
function harness(actor: OpActor = admin) {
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
      Text: "Text",
      View: "View",
      Modal: "Modal",
      ScrollView: "ScrollView",
      Pressable: "Pressable",
      Image: "Image",
      Linking: { openURL: vi.fn() },
      StyleSheet: { create: (value: any) => value },
    },
    "@/components/localized-text": {
      Text: "Text",
      TextInput: "TextInput",
      useDisplayLanguage: () => "ar",
    },
    "expo-router": { useRouter: () => ({ push }) },
    "../../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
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
    "../../shared/operations-engine": { isRecordVoided, operationDepartment },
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
        `../components/operations-production/${name}.tsx`,
        import.meta.url,
      ),
      "utf8",
    );
    const code = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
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
    // Keep the actual print action composition; print/file operations remain mocked above.
    // A named host preserves record-prop assertions without bypassing the real component.
    if (name === "common") {
      const ActualRecordPrint = exports.RecordPrint;
      exports.RecordPrint = (props: any) =>
        React.createElement(
          "RecordPrint",
          props,
          React.createElement(ActualRecordPrint, props),
        );
    }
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
  return {
    load,
    render,
    push,
    setActor: (next: OpActor) => {
      actor = next;
    },
  };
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
function orderForm(actor = admin, current?: OpRecord, products = [product()]) {
  const ui = harness(actor);
  const run = vi.fn(async (command: OpCommand) => ({
    record: current
      ? order({ data: command.data })
      : order({
          status: "pending_approval",
          assigneeId: approvalManager.id,
          data: {
            ...command.data,
            approvalWorkflowVersion: 1,
            approvalCycle: 1,
            approvalManagerId: approvalManager.id,
            approvalSubmittedAt: at,
            productionAssigneeId: manager.id,
          },
        }),
  }));
  const props = {
    record: current,
    snapshot: snapshot(current ? [current] : [], products),
    run,
    busy: false,
  };
  const render = () => ui.render(ui.load("orders").OrderForm, props);
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const fillOrder = () => {
    change("Field", "زوج", "12");
    change("DateField", "تاريخ الاستلام المطلوب", "2026-12-22");
    change("TimeField", "وقت الاستلام المطلوب", "14:30");
    change("Field", "اسم العميل", "عميل");
    change("Field", "رقم الجوال", "0500000000");
    change("Attachments", undefined, [
      { key: "private/operations/design.pdf", name: "design.pdf" },
    ]);
    change("Signature", undefined, "signed");
  };
  const save = async () => {
    button(
      render(),
      current ? "حفظ التعديل وإرساله لمدير الإنتاج" : "حفظ وإرسال للتعميد",
    ).props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { ...ui, render, change, fillOrder, save, run, props };
}

describe("saved product catalog UI", () => {
  it("uses the server catalog when present, and only active product records as fallback", () => {
    const ui = harness();
    const { catalogProducts } = ui.load("product-catalog");
    expect(
      catalogProducts(
        snapshot([
          order(),
          product(),
          product({ id: "op-3-1", status: "deleted" }),
        ]),
      ).map((item: OpRecord) => item.id),
    ).toEqual([product().id]);
    expect(catalogProducts(snapshot([product()], []))).toEqual([]);
    const legacy = product({ id: "legacy-product-4", version: 1 });
    expect(catalogProducts(snapshot([], [legacy]))).toEqual([legacy]);
  });
  it("searches every match after two characters with an optional size and no count cap", () => {
    const ui = harness();
    const products = Array.from({ length: 145 }, (_, index) =>
      product({
        id: `op-${index + 1}-1`,
        data: { ...product().data, size: index % 2 ? "L" : "M" },
      }),
    );
    const { searchProducts } = ui.load("product-catalog");
    expect(searchProducts(products, "ج")).toEqual([]);
    expect(searchProducts(products, "جوارب")).toHaveLength(145);
    expect(searchProducts(products, "جوارب", "M")).toHaveLength(73);
    expect(searchProducts(products, "0012")).toHaveLength(145);
    const render = () =>
      ui.render(ui.load("product-catalog").ProductPicker, {
        products,
        productId: "",
        onSelect: vi.fn(),
      });
    control(render(), "Field", "بحث عن منتج محفوظ").props.onChange("جوارب");
    expect(
      control(render(), "Select", "المنتج المحفوظ").props.options,
    ).toHaveLength(146);
  });
  it("restricts master editing to active admins and production managers/supervisors", () => {
    const { canManageProducts } = harness().load("product-catalog");
    expect(canManageProducts(admin)).toBe(true);
    expect(canManageProducts(manager)).toBe(true);
    expect(canManageProducts({ ...manager, role: "supervisor" })).toBe(true);
    expect(canManageProducts(sales)).toBe(false);
    expect(canManageProducts({ ...manager, department: "sales" })).toBe(false);
    expect(canManageProducts({ ...manager, isActive: 0 })).toBe(false);
  });
  it("renders a read-only catalog for nonprivileged users without inventory quantities", () => {
    const ui = harness(sales);
    const output = ui.render(ui.load("product-catalog").ProductCatalogPanel, {
      snapshot: snapshot([], [product()]),
      run: vi.fn(),
      busy: false,
    });
    expect(texts(output)).toContain("جوارب رياضية");
    expect(
      output.some(
        (element) =>
          element.type === "Button" &&
          /إضافة منتج|تعديل ملف المنتج|حذف المنتج/.test(element.props.title),
      ),
    ).toBe(false);
    expect(texts(output)).not.toMatch(/الرصيد|المخزون|الكمية المتاحة/);
  });
  it("materializes legacy edits with payload productId/version, never a legacy command id", async () => {
    const ui = harness();
    const legacy = product({ id: "legacy-product-8", version: 1 });
    const run = vi.fn(async (_command: OpCommand) => ({ record: product() }));
    const close = vi.fn();
    const props = {
      record: legacy,
      snapshot: snapshot([], [legacy]),
      run,
      close,
      busy: false,
    };
    const render = () =>
      ui.render(ui.load("product-catalog").ProductForm, props);
    control(render(), "Signature").props.onChange("signed");
    button(render(), "حفظ تعديل المنتج").props.onPress();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][0]).toMatchObject({
      action: "product.save",
      data: {
        productId: legacy.id,
        productVersion: 1,
        signature: "signed",
        yarnComposition: legacy.data.yarnComposition,
      },
    });
    expect(run.mock.calls[0][0].id).toBeUndefined();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  });
  it("keeps legacy master editing and directs deletion to the unified admin workflow", () => {
    const ui = harness();
    const legacy = product({ id: "legacy-product-8", version: 1 });
    const run = vi.fn();
    const output = ui.render(ui.load("product-catalog").ProductCard, {
      record: legacy,
      snapshot: snapshot([], [legacy]),
      run,
      busy: false,
    });
    expect(button(output, "تعديل ملف المنتج")).toBeDefined();
    expect(
      output.some(
        (element) =>
          element.type === "Button" && /حذف/.test(element.props.title),
      ),
    ).toBe(false);
    expect(texts(output)).toContain("إدارة الأعمال — للأدمن");
    expect(texts(output)).toContain("احفظ ملفه المستقل أولًا");
    expect(run).not.toHaveBeenCalled();
  });
  it("never exposes the retired product.delete bypass to admins or production managers", () => {
    for (const actor of [admin, manager]) {
      const ui = harness(actor);
      const master = product();
      const run = vi.fn();
      const output = ui.render(ui.load("product-catalog").ProductCard, {
        record: master,
        snapshot: snapshot([master], [master]),
        run,
        busy: false,
      });
      expect(button(output, "تعديل ملف المنتج")).toBeDefined();
      expect(
        output.some(
          (element) =>
            element.type === "Button" && /حذف|تعطيل/.test(element.props.title),
        ),
      ).toBe(false);
      expect(texts(output)).toContain("الحذف والتعطيل من لوحة");
      expect(run).not.toHaveBeenCalled();
    }
  });
});

describe("order product selection UI", () => {
  it("does not guess a size for a new free product", () => {
    const form = orderForm();
    expect(control(form.render(), "Select", "المقاس").props.value).toBe("");
    expect(
      control(form.render(), "Select", "مقاس البحث (اختياري)").props.value,
    ).toBe("");
  });
  it("auto-fills and submits the existing master/version and exact composition for a sales user", async () => {
    const form = orderForm(sales);
    form.change("Field", "بحث عن منتج محفوظ", "جوارب");
    form.change("Select", "المنتج المحفوظ", product().id);
    form.fillOrder();
    expect(texts(form.render())).toContain("المنتج المعتمد المختار");
    expect(texts(form.render())).toContain("قطن ممشط 80% + نايلون 20%");
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Field" && element.props.label === "اسم المنتج",
        ),
    ).toBe(false);
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Select" && element.props.label === "نوع الخيط 1",
        ),
    ).toBe(false);
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "order.submit",
      data: {
        productId: product().id,
        productVersion: product().version,
        name: "جوارب رياضية",
        size: "M",
        color: "أبيض",
        colorNumber: "0012",
        type: "رياضي",
        yarnComposition: product().data.yarnComposition,
        technicalSpecifications: "قطن ممشط 80% + نايلون 20%",
      },
    });
  });
  it("prevents nonprivileged free product or sample creation", async () => {
    const form = orderForm(sales);
    form.change("Select", "نوع أمر الإنتاج", "sample");
    expect(button(form.render(), "حفظ وإرسال للتعميد").props.disabled).toBe(
      true,
    );
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            /إنشاء منتج|إنشاء متغير/.test(element.props.title),
        ),
    ).toBe(false);
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("اختر منتجًا محفوظًا");
  });
  it("requires explicit new variant selection instead of changing a saved master identity", async () => {
    const current = order();
    const form = orderForm(admin, current);
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Field" && element.props.label === "اسم المنتج",
        ),
    ).toBe(false);
    button(form.render(), "إنشاء متغير جديد من المنتج المختار").props.onPress();
    form.change("Field", "اسم المنتج", "جوارب متغير جديد");
    form.change("Select", "المقاس", "L");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).toMatchObject({
      productId: null,
      name: "جوارب متغير جديد",
      size: "L",
    });
    expect(product().data.name).toBe("جوارب رياضية");
  });
  it("retains historical product data/version and requires reselection when catalog version advances", async () => {
    const current = order({ data: { ...order().data, productVersion: 1 } });
    const form = orderForm(admin, current);
    form.change("Signature", undefined, "signed");
    expect(texts(form.render())).toContain(
      "اختر المنتج مجددًا لمراجعة النسخة الحالية",
    );
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Select", "المنتج المحفوظ", product().id);
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.productVersion).toBe(2);
  });
  it("permits legacy missing-field completion and requires exact 100% composition", async () => {
    const legacy = product({
      id: "legacy-product-5",
      version: 1,
      data: { name: "جوارب قديمة", color: "أبيض", type: "رياضي" },
    });
    const form = orderForm(sales, undefined, [legacy]);
    form.change("Field", "بحث عن منتج محفوظ", "جوارب");
    form.change("Select", "المنتج المحفوظ", legacy.id);
    expect(control(form.render(), "Select", "المقاس").props.value).toBe("");
    form.fillOrder();
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("المقاس مطلوب");
    form.change("Select", "المقاس", "M");
    form.change("Select", "نوع الخيط 1", "قطن ممشط");
    form.change("Field", "النسبة المئوية 1", "99.99");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("100%");
    form.change("Field", "النسبة المئوية 1", "100");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).toMatchObject({
      productId: legacy.id,
      productVersion: 1,
      size: "M",
      yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
    });
  });
});

describe("production inbox receipt UI", () => {
  const inbox = (actor = manager, current = order()) => {
    const ui = harness(actor);
    const run = vi.fn(async (_command: OpCommand) => ({
      record: order({
        version: current.version + 1,
        data: {
          ...current.data,
          receivedAt: at,
          receivedBy: actor.id,
          receivedByName: actor.name,
          receivedVersion: current.version + 1,
          receivedSendCount: current.data.sendCount,
        },
      }),
    }));
    const requestMaterials = vi.fn();
    const props = {
      record: current,
      snapshot: snapshot([current]),
      run,
      busy: false,
      requestMaterials,
    };
    const render = () =>
      ui.render(ui.load("yarn").ProductionOrderInboxCard, props);
    return { ...ui, run, props, render, requestMaterials };
  };
  it("never receives on viewing, navigating or requesting materials; gates both actions until signed receipt", async () => {
    const ui = inbox();
    const output = ui.render();
    expect(ui.run).not.toHaveBeenCalled();
    expect(button(output, "تنفيذ الأمر PO-001").props.disabled).toBe(true);
    expect(button(output, "طلب مواد خام للأمر PO-001").props.disabled).toBe(
      true,
    );
    button(output, "تنفيذ الأمر PO-001").props.onPress();
    button(output, "طلب مواد خام للأمر PO-001").props.onPress();
    expect(ui.push).not.toHaveBeenCalled();
    expect(ui.requestMaterials).not.toHaveBeenCalled();
    button(output, "تم الاستلام والموافقة").props.onPress();
    expect(ui.run).not.toHaveBeenCalled();
    button(ui.render(), "تأكيد استلام أمر الإنتاج").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("التوقيع مطلوب");
    control(ui.render(), "Signature").props.onChange("signed");
    button(ui.render(), "تأكيد استلام أمر الإنتاج").props.onPress();
    await vi.waitFor(() => expect(ui.run).toHaveBeenCalledOnce());
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.receive",
      id: ui.props.record.id,
      version: ui.props.record.version,
      data: { signature: "signed" },
    });
    ui.props.record = ui.run.mock.results[0].value
      ? (await ui.run.mock.results[0].value).record
      : ui.props.record;
    await vi.waitFor(() =>
      expect(button(ui.render(), "تنفيذ الأمر PO-001").props.disabled).toBe(
        false,
      ),
    );
    button(ui.render(), "تنفيذ الأمر PO-001").props.onPress();
    expect(ui.push).toHaveBeenCalledWith(
      `/operations/production?orderId=${encodeURIComponent(order().id)}`,
    );
  });
  it.each([
    { ...admin, id: 1 },
    { ...manager, id: 9 },
    { ...manager, isActive: 0 },
    { ...manager, role: "user" },
    { ...manager, department: "sales" },
  ])(
    "denies receipt to an unassigned/inactive/non-production-manager actor %j",
    (actor) => {
      const ui = inbox(actor);
      expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
        true,
      );
      button(ui.render(), "تم الاستلام والموافقة").props.onPress();
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.render().some((element) => element.type === "Signature")).toBe(
        false,
      );
    },
  );
  it("allows assigned admins and production supervisors to receive", () => {
    for (const actor of [
      { ...admin, id: 2 },
      { ...manager, role: "supervisor" },
    ]) {
      const ui = inbox(actor);
      expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
        false,
      );
    }
  });
  it("keeps execution enabled after a stock-only version increment but rejects a new send cycle", () => {
    const current = order({
      version: 9,
      data: {
        ...order().data,
        receivedAt: at,
        receivedBy: 2,
        receivedByName: manager.name,
        receivedVersion: 4,
        receivedSendCount: 1,
      },
    });
    const ui = inbox(manager, current);
    expect(button(ui.render(), "تنفيذ الأمر PO-001").props.disabled).toBe(
      false,
    );
    expect(texts(ui.render())).toContain("مستلم");
    ui.props.record = order({
      ...current,
      data: { ...current.data, sendCount: 2 },
    });
    expect(button(ui.render(), "تنفيذ الأمر PO-001").props.disabled).toBe(true);
    expect(button(ui.render(), "تم الاستلام والموافقة")).toBeDefined();
  });
  it("blocks linked material requests if current order receipt was invalidated", async () => {
    const ui = harness(manager);
    const run = vi.fn();
    const props = {
      snapshot: snapshot([order()]),
      run,
      busy: false,
      initialOrderId: order().id,
    };
    const render = () => ui.render(ui.load("yarn").YarnForm, props);
    for (const [label, value] of [
      ["اسم صنف الخيط 1", "قطن"],
      ["رقم صنف الخيط 1", "40"],
      ["لون الخيط 1", "أبيض"],
      ["كمية الخيط بالجرام 1", "100"],
    ])
      control(render(), "Field", label).props.onChange(value);
    button(render(), "مراجعة طلب المواد").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).not.toHaveBeenCalled();
    expect(texts(render())).toContain("استلم الإرسال الحالي");
  });
});

/** Review regressions: real handlers, mocked API only, no browser or factory data. */
describe("production order review UI", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const returned = () =>
    order({
      status: "returned",
      data: {
        ...order().data,
        returnReason: "المقاس يحتاج مراجعة",
        returnNotes: "راجع العميل",
        returnedAt: at,
        returnedByName: manager.name,
        returnedTo: 1,
        returnPending: true,
      },
    });
  function card(
    actor = manager,
    current = order(),
    area: "yarn" | "orders" = "yarn",
  ) {
    const ui = harness(actor);
    const run = vi.fn(
      async (command: OpCommand): Promise<any> => ({
        record: order({
          ...current,
          version: current.version + 1,
          status:
            command.action === "order.return"
              ? "returned"
              : command.action === "order.file"
                ? "filed"
                : "sent",
          assigneeId: command.data.assigneeId ?? current.assigneeId,
          data: {
            ...current.data,
            ...(command.action === "order.receive"
              ? {
                  receivedAt: at,
                  receivedBy: actor.id,
                  receivedByName: actor.name,
                  receivedSendCount: current.data.sendCount,
                  receiptNotes: command.data.notes,
                }
              : {}),
            ...(command.action === "order.return"
              ? {
                  returnReason: command.data.reason,
                  returnNotes: command.data.notes,
                  returnedAt: at,
                  returnedByName: actor.name,
                  returnPending: true,
                  returnedTo: current.ownerId,
                }
              : {}),
            ...(command.action === "order.file"
              ? {
                  filingReason: command.data.reason,
                  filedAt: at,
                  filedByName: actor.name,
                }
              : {}),
            ...(command.action === "order.send"
              ? {
                  sendCount: current.data.sendCount + 1,
                  resolutionNotes: command.data.resolutionNotes,
                  returnPending: false,
                }
              : {}),
          },
        }),
      }),
    );
    const requestMaterials = vi.fn();
    const props = {
      record: current,
      snapshot: {
        ...snapshot([current], [product()]),
        staff: [admin, manager],
      },
      run,
      busy: false,
      requestMaterials,
    };
    const render = () =>
      ui.render(
        ui.load(area)[
          area === "yarn" ? "ProductionOrderInboxCard" : "OrderCard"
        ],
        props,
      );
    const change = (type: string, label: string | undefined, value: any) =>
      control(render(), type, label).props.onChange(value);
    const press = async (title: string) => {
      button(render(), title).props.onPress();
      await settle();
    };
    return { ...ui, run, props, render, change, press };
  }
  it("names the assigned recipient and current admin, never bypasses, and reassigns only by an explicit signed send", async () => {
    const actualManager = { ...manager, id: 210001, name: "Shohel Rana" };
    const actualOrder = order({
      id: "op-27-2",
      reference: "PRODUCTION_ORDER-000001",
      assigneeId: 210001,
    });
    const ui = card(admin, actualOrder);
    ui.props.snapshot.staff = [admin, actualManager];
    expect(texts(ui.render())).toContain("Shohel Rana");
    expect(texts(ui.render())).toContain("الحساب الحالي: أدمن (#1)");
    expect(texts(ui.render())).toContain("حسابك ليس المستلم المعيّن");
    await ui.press("تم الاستلام والموافقة");
    await ui.press("تعديل والإعادة للمرسل");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تغيير المستلم وإعادة إرسال الأمر");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Select", "مدير الإنتاج المستلم", "1");
    await ui.press("تأكيد تغيير المستلم وإعادة الإرسال");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "new-admin-signature");
    await ui.press("تأكيد تغيير المستلم وإعادة الإرسال");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.send",
      id: actualOrder.id,
      version: actualOrder.version,
      data: { assigneeId: 1, signature: "new-admin-signature" },
    });
    ui.props.record = (await ui.run.mock.results[0].value).record;
    expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
      false,
    );
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("shows exactly one recipient decision in the main order card with no execution/material controls or duplicate details", async () => {
    const ui = card(manager, order(), "orders");
    const output = ui.render();
    expect(button(output, "تم الاستلام والموافقة").props.disabled).toBe(false);
    expect(button(output, "تعديل والإعادة للمرسل").props.disabled).toBe(false);
    expect(output.filter((e) => e.type === "Card")).toHaveLength(1);
    expect(output.some((e) => e.type === "OrderDetails")).toBe(false);
    expect(output.some((e) => e.type === "Signature")).toBe(false);
    expect(
      output.some(
        (e) =>
          e.type === "Button" && /تنفيذ الأمر|طلب مواد خام/.test(e.props.title),
      ),
    ).toBe(false);
    await ui.press("تم الاستلام والموافقة");
    expect(ui.run).not.toHaveBeenCalled();
    expect(ui.render().filter((e) => e.type === "Signature")).toHaveLength(1);
    expect(
      ui
        .render()
        .filter(
          (e) =>
            e.type === "Field" &&
            e.props.label === "ملاحظات الاستلام (اختياري)",
        ),
    ).toHaveLength(1);
  });
  it.each([
    admin,
    { ...manager, id: 9 },
    { ...manager, isActive: 0 },
    { ...manager, role: "user" },
    { ...manager, department: "sales" },
  ])(
    "hides both main-card decision buttons from an unassigned or ineligible actor %j",
    (actor) => {
      const ui = card(actor, order(), "orders");
      expect(
        ui
          .render()
          .some(
            (e) =>
              e.type === "Button" &&
              ["تم الاستلام والموافقة", "تعديل والإعادة للمرسل"].includes(
                e.props.title,
              ),
          ),
      ).toBe(false);
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...admin, id: manager.id },
    { ...manager, role: "supervisor" },
  ])(
    "allows an assigned qualified admin or production supervisor in the main card %j",
    (actor) => {
      const ui = card(actor, order(), "orders");
      expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
        false,
      );
      expect(button(ui.render(), "تعديل والإعادة للمرسل").props.disabled).toBe(
        false,
      );
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it.each(["batch", "yarn_request"])(
    "hides main-card decisions when authorized accounting contains a %s effect",
    (kind) => {
      const ui = card(manager, order(), "orders");
      Object.assign(ui.props, {
        accountingSnapshot: snapshot([
          order(),
          order({
            id: "effect-1",
            kind: kind as OpRecord["kind"],
            data:
              kind === "batch"
                ? { orderId: order().id }
                : { productionOrderId: order().id },
          }),
        ]),
      });
      expect(
        ui
          .render()
          .some(
            (e) =>
              e.type === "Button" &&
              ["تم الاستلام والموافقة", "تعديل والإعادة للمرسل"].includes(
                e.props.title,
              ),
          ),
      ).toBe(false);
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it("shows the sender the current-cycle receipt status without enabling execution or decision buttons", async () => {
    const ui = card(manager, order(), "orders");
    await ui.press("تم الاستلام والموافقة");
    ui.change("Signature", undefined, "signed");
    await ui.press("تأكيد استلام أمر الإنتاج");
    ui.props.record = (await ui.run.mock.results[0].value).record;
    ui.setActor(admin);
    expect(texts(ui.render())).toContain("الحالة: تم الاستلام والحفظ");
    expect(
      ui
        .render()
        .some(
          (e) =>
            e.type === "Button" &&
            /تنفيذ الأمر|طلب مواد خام|تم الاستلام والموافقة|تعديل والإعادة للمرسل/.test(
              e.props.title,
            ),
        ),
    ).toBe(false);
    ui.props.record = {
      ...ui.props.record,
      data: { ...ui.props.record.data, sendCount: 2 },
    };
    expect(texts(ui.render())).toContain(
      "الحالة: مرسل — بانتظار الاستلام والموافقة",
    );
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("keeps OrdersPanel separate from custody/execution, including after a successful new send", async () => {
    const ui = harness(admin);
    const current = order();
    const props = {
      snapshot: snapshot([current], [product()]),
      run: vi.fn(),
      busy: false,
    };
    const render = () => ui.render(ui.load("orders").OrdersPanel, props);
    const forbidden = (output: React.ReactElement<any>[]) =>
      output.filter(
        (e) =>
          e.type === "Button" &&
          /عهدة الإنتاج والمواد الخام|تنفيذ الأمر|طلب مواد خام|طلب خيوط/.test(
            e.props.title,
          ),
      );
    expect(forbidden(render())).toHaveLength(0);
    expect(button(render(), "ملف المنتجات")).toBeDefined();
    button(render(), "أمر إنتاج جديد").props.onPress();
    const formHost = render().find(
      (e) => e.type === "Card" && e.props.title === "أمر إنتاج جديد",
    )!;
    const form = React.Children.toArray(
      formHost.props.children,
    )[0] as React.ReactElement<any>;
    form.props.onSaved(current);
    expect(forbidden(render())).toHaveLength(0);
    expect(texts(render())).toContain(
      "تابع الاستلام والموافقة أو ملاحظات المستلم هنا",
    );
    expect(
      render().some(
        (e) => e.type === "Card" && e.props.title === current.reference,
      ),
    ).toBe(true);
    expect(
      render().some(
        (e) => e.type === "Card" && /أمر محوّل للإنتاج/.test(e.props.title),
      ),
    ).toBe(false);
    expect(props.run).not.toHaveBeenCalled();
  });
  it.each(["yarn", "orders"] as const)(
    "%s sends optional receipt notes, keeps fields and signature on incomplete or rejected receipt, and permits retry",
    async (area) => {
      const ui = card(manager, order(), area);
      await ui.press("تم الاستلام والموافقة");
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.render().filter((e) => e.type === "Signature")).toHaveLength(1);
      ui.change("Field", "ملاحظات الاستلام (اختياري)", "راجع العينة");
      await ui.press("تأكيد استلام أمر الإنتاج");
      expect(ui.run).not.toHaveBeenCalled();
      ui.change("Signature", undefined, "receipt-signature");
      ui.run.mockResolvedValueOnce({ record: order() });
      await ui.press("تأكيد استلام أمر الإنتاج");
      expect(ui.run.mock.calls[0][0].data).toEqual({
        signature: "receipt-signature",
        notes: "راجع العينة",
      });
      expect(texts(ui.render())).toContain("تعذر تأكيد القرار");
      expect(control(ui.render(), "Signature").props.value).toBe(
        "receipt-signature",
      );
      expect(
        control(ui.render(), "Field", "ملاحظات الاستلام (اختياري)").props.value,
      ).toBe("راجع العينة");
      ui.run.mockRejectedValueOnce(new Error("تعذر الاتصال"));
      await ui.press("تأكيد استلام أمر الإنتاج");
      expect(control(ui.render(), "Signature").props.value).toBe(
        "receipt-signature",
      );
      await ui.press("تأكيد استلام أمر الإنتاج");
      expect(ui.run).toHaveBeenCalledTimes(3);
    },
  );
  it.each(["yarn", "orders"] as const)(
    "%s requires return reason and a signature before the API, sends reason/notes and retains the draft on missing response",
    async (area) => {
      const ui = card(manager, order(), area);
      await ui.press("تعديل والإعادة للمرسل");
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.render().filter((e) => e.type === "Signature")).toHaveLength(1);
      await ui.press("تأكيد إعادة أمر الإنتاج");
      expect(ui.run).not.toHaveBeenCalled();
      expect(texts(ui.render())).toContain(
        "سبب عدم الموافقة وملاحظات التعديل مطلوب",
      );
      ui.change(
        "Field",
        "سبب عدم الموافقة وملاحظات التعديل",
        "  المقاس غير واضح  ",
      );
      ui.change("Field", "ملاحظات الإعادة (اختياري)", "راجع العميل");
      await ui.press("تأكيد إعادة أمر الإنتاج");
      expect(ui.run).not.toHaveBeenCalled();
      ui.change("Signature", undefined, "return-signature");
      ui.run.mockResolvedValueOnce(undefined);
      await ui.press("تأكيد إعادة أمر الإنتاج");
      expect(
        control(ui.render(), "Field", "سبب عدم الموافقة وملاحظات التعديل").props
          .value,
      ).toBe("  المقاس غير واضح  ");
      expect(control(ui.render(), "Signature").props.value).toBe(
        "return-signature",
      );
      expect(
        control(ui.render(), "Field", "ملاحظات الإعادة (اختياري)").props.value,
      ).toBe("راجع العميل");
      await ui.press("تأكيد إعادة أمر الإنتاج");
      expect(ui.run.mock.calls[1][0]).toMatchObject({
        action: "order.return",
        id: order().id,
        version: order().version,
        data: {
          reason: "المقاس غير واضح",
          notes: "راجع العميل",
          signature: "return-signature",
        },
      });
      ui.props.record = (await ui.run.mock.results[1].value).record;
      expect(ui.props.record.status).toBe("returned");
      expect(texts(ui.render())).toContain("تم الحفظ بدون تنفيذ");
      expect(texts(ui.render())).toContain("معاد إلى المرسل للمعالجة");
      expect(texts(ui.render())).toContain("مدير الإعادة: مدير الإنتاج");
      expect(
        ui
          .render()
          .some(
            (e) =>
              e.type === "Button" &&
              /تنفيذ الأمر|طلب مواد خام|تأكيد استلام/.test(e.props.title),
          ),
      ).toBe(false);
    },
  );
  it("blocks receipt, return and reassignment before API when visible production effects exist", async () => {
    const ui = card();
    ui.props.snapshot.records.push(
      order({ id: "batch-1", kind: "batch", data: { orderId: order().id } }),
    );
    expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
      true,
    );
    expect(button(ui.render(), "تعديل والإعادة للمرسل").props.disabled).toBe(
      true,
    );
    await ui.press("تم الاستلام والموافقة");
    await ui.press("تعديل والإعادة للمرسل");
    expect(ui.run).not.toHaveBeenCalled();
    const owner = card(admin);
    owner.props.snapshot.records.push(
      order({
        id: "yarn-1",
        kind: "yarn_request",
        data: { productionOrderId: order().id },
      }),
    );
    expect(
      owner
        .render()
        .some(
          (e) =>
            e.type === "Button" &&
            e.props.title === "تغيير المستلم وإعادة إرسال الأمر",
        ),
    ).toBe(false);
  });
  it("requires resolution notes and new signature on returned send, validates response, and keeps the same reference", async () => {
    const ui = card(admin, returned(), "orders");
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("بيان معالجة الملاحظة مطلوب");
    ui.change("Field", "بيان معالجة الملاحظة", "تم توضيح المقاس مع العميل");
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(ui.run).not.toHaveBeenCalled();
    const unsigned = ui.render();
    const signatureError = unsigned.findIndex(
      (element) =>
        element.type === "Notice" && element.props.text === "التوقيع مطلوب",
    );
    expect(signatureError).toBeGreaterThan(
      unsigned.indexOf(button(unsigned, "إعادة إرسال وإشعار المستلم")),
    );
    expect(control(unsigned, "Field", "بيان معالجة الملاحظة").props.value).toBe(
      "تم توضيح المقاس مع العميل",
    );
    expect(control(unsigned, "Signature").props.value).toBe("");
    expect(
      unsigned.some(
        (element) => element.type === "Modal" && element.props.visible,
      ),
    ).toBe(false);
    ui.change("Signature", undefined, "resolution-signature");
    ui.run.mockResolvedValueOnce({ record: returned() });
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(
      control(ui.render(), "Field", "بيان معالجة الملاحظة").props.value,
    ).toBe("تم توضيح المقاس مع العميل");
    expect(control(ui.render(), "Signature").props.value).toBe(
      "resolution-signature",
    );
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(ui.run.mock.calls[1][0]).toMatchObject({
      action: "order.send",
      id: order().id,
      version: order().version,
      data: {
        resolutionNotes: "تم توضيح المقاس مع العميل",
        signature: "resolution-signature",
        assigneeId: 2,
      },
    });
    expect((await ui.run.mock.results[1].value).record.reference).toBe(
      order().reference,
    );
  });
  const sentAt = "2026-12-19T12:46:00.000Z";
  const confirmedSend = (current = returned()) =>
    order({
      ...current,
      status: "sent",
      version: current.version + 1,
      data: {
        ...current.data,
        sendCount: current.data.sendCount + 1,
        sentAt,
        returnPending: false,
        resolutionNotes: "تم توضيح المقاس مع العميل",
      },
    });
  const visibleConfirmations = (output: React.ReactElement<any>[]) =>
    output.filter(
      (element) => element.type === "Modal" && element.props.visible,
    );
  const confirmationText = (output: React.ReactElement<any>[]) => {
    const flatten = (nodes: React.ReactNode): string =>
      React.Children.toArray(nodes)
        .map((node) =>
          React.isValidElement<any>(node)
            ? `${(node as React.ReactElement<any>).props.title ?? ""}${(node as React.ReactElement<any>).props.text ?? ""}${flatten((node as React.ReactElement<any>).props.children)}`
            : String(node),
        )
        .join("");
    return visibleConfirmations(output)
      .map((element) => flatten(element.props.children))
      .join("\n");
  };
  const fillResend = (ui: ReturnType<typeof card>) => {
    ui.change("Field", "بيان معالجة الملاحظة", "تم توضيح المقاس مع العميل");
    ui.change("Signature", undefined, "resolution-signature");
  };
  const panelForSend = (current?: OpRecord) => {
    const ui = harness(admin);
    const run = vi.fn(
      async (_command: OpCommand): Promise<any> => ({
        record: current
          ? confirmedSend(current)
          : order({
              status: "pending_approval",
              assigneeId: approvalManager.id,
              data: {
                ...order().data,
                approvalWorkflowVersion: 1,
                approvalCycle: 1,
                approvalManagerId: approvalManager.id,
                approvalSubmittedAt: at,
                productionAssigneeId: manager.id,
              },
            }),
      }),
    );
    const props = {
      snapshot: snapshot(current ? [current] : [], [product()]),
      run,
      busy: false,
    };
    const render = () => ui.render(ui.load("orders").OrdersPanel, props);
    const change = (type: string, label: string | undefined, value: any) =>
      control(render(), type, label).props.onChange(value);
    const press = async (title: string) => {
      button(render(), title).props.onPress();
      await settle();
    };
    return { ...ui, props, run, render, change, press };
  };
  it("shows a standalone sent Modal only after confirmed order.send, with reference, recipient and recorded server time", async () => {
    const ui = card(admin, returned(), "orders");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    fillResend(ui);
    const saved = confirmedSend();
    ui.run.mockResolvedValueOnce({ record: saved });
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.send",
      id: order().id,
      version: order().version,
      data: {
        assigneeId: manager.id,
        signature: "resolution-signature",
        resolutionNotes: "تم توضيح المقاس مع العميل",
      },
    });
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    const message = confirmationText(ui.render());
    expect(
      ui
        .render()
        .some(
          (element) =>
            element.type === "Text" && element.props.children === "تم الإرسال",
        ),
    ).toBe(true);
    expect(message).toContain("تم الإرسال");
    expect(message).toContain(saved.reference);
    expect(message).toContain(manager.name);
    expect(message).toContain(ui.load("common").time(sentAt));
    expect(control(ui.render(), "Signature").props.value).toBe("");
    expect(
      control(ui.render(), "Field", "بيان معالجة الملاحظة").props.value,
    ).toBe("");
  });
  it("dismisses sent confirmation locally without another API call, navigation or hiding the order actions", async () => {
    const ui = card(admin, returned(), "orders");
    fillResend(ui);
    ui.run.mockResolvedValueOnce({ record: confirmedSend() });
    await ui.press("إعادة إرسال وإشعار المستلم");
    await ui.press("إغلاق تأكيد الإرسال");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(button(ui.render(), "إعادة إرسال وإشعار المستلم")).toBeDefined();
    expect(button(ui.render(), "طباعة التفاصيل")).toBeDefined();
    expect(button(ui.render(), "طباعة سجل الإجراءات")).toBeDefined();
    const action = (title: string) =>
      ui
        .render()
        .find(
          (element) =>
            element.type === "Pressable" &&
            element.props.accessibilityLabel ===
              `${title} أمر الإنتاج ${order().reference}`,
        )!;
    action("حذف").props.onPress();
    await ui.press("إلغاء الحذف");
    action("تعديل").props.onPress();
    await ui.press("إلغاء التعديل");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.push).not.toHaveBeenCalled();
    expect(ui.props.record.status).toBe("returned");
  });
  it("keeps pending sends unsigned by success and blocks duplicate presses until the actual response", async () => {
    const ui = card(admin, returned(), "orders");
    fillResend(ui);
    let finish!: (result: any) => void;
    ui.run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const send = button(ui.render(), "إعادة إرسال وإشعار المستلم").props
      .onPress;
    send();
    send();
    expect(ui.run).toHaveBeenCalledOnce();
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(
      button(ui.render(), "إعادة إرسال وإشعار المستلم").props.disabled,
    ).toBe(true);
    expect(control(ui.render(), "Signature").props.value).toBe(
      "resolution-signature",
    );
    button(ui.render(), "إعادة إرسال وإشعار المستلم").props.onPress();
    expect(ui.run).toHaveBeenCalledOnce();
    finish({ record: confirmedSend() });
    await settle();
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    await ui.press("إغلاق تأكيد الإرسال");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
  });
  it("never shows sent confirmation or clears the signed resolution on rejected, missing or unconfirmed responses", async () => {
    for (const fault of [
      "throw",
      "undefined",
      "returned",
      "wrong-id",
      "wrong-status",
      "old-receipt",
    ]) {
      const ui = card(admin, returned(), "orders");
      const onSent = vi.fn();
      Object.assign(ui.props, { onSent });
      fillResend(ui);
      const saved = confirmedSend();
      if (fault === "throw")
        ui.run.mockRejectedValueOnce(new Error("تعذر الاتصال"));
      else if (fault === "undefined") ui.run.mockResolvedValueOnce(undefined);
      else {
        if (fault === "returned") Object.assign(saved, returned());
        if (fault === "wrong-id") saved.id = "other-order";
        if (fault === "wrong-status") saved.status = "draft";
        if (fault === "old-receipt")
          Object.assign(saved.data, {
            sendCount: returned().data.sendCount,
            receivedAt: at,
            receivedBy: manager.id,
            receivedSendCount: returned().data.sendCount,
          });
        ui.run.mockResolvedValueOnce({ record: saved });
      }
      await ui.press("إعادة إرسال وإشعار المستلم");
      expect(visibleConfirmations(ui.render()), fault).toHaveLength(0);
      expect(onSent, fault).not.toHaveBeenCalled();
      expect(control(ui.render(), "Signature").props.value, fault).toBe(
        "resolution-signature",
      );
      expect(
        control(ui.render(), "Field", "بيان معالجة الملاحظة").props.value,
        fault,
      ).toBe("تم توضيح المقاس مع العميل");
      expect(ui.run, fault).toHaveBeenCalledOnce();
    }
  });
  it("acknowledges idempotent order.send as the earlier send rather than claiming a new dispatch", async () => {
    const ui = card(admin, returned(), "orders");
    fillResend(ui);
    ui.run.mockResolvedValueOnce({ record: confirmedSend(), idempotent: true });
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    expect(confirmationText(ui.render())).toContain("تم الإرسال");
    expect(confirmationText(ui.render())).toMatch(/مسبقًا|سابق/);
    expect(confirmationText(ui.render())).toContain(
      ui.load("common").time(sentAt),
    );
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("lifts confirmed sends through onSent exactly once instead of rendering a competing local Modal", async () => {
    const ui = card(admin, returned(), "orders");
    const onSent = vi.fn();
    const onSaved = vi.fn();
    Object.assign(ui.props, { onSent, onSaved });
    fillResend(ui);
    const saved = confirmedSend();
    ui.run.mockResolvedValueOnce({ record: saved });
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(onSent).toHaveBeenCalledOnce();
    expect(onSent.mock.calls[0][0]).toEqual(saved);
    expect(onSaved).not.toHaveBeenCalled();
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
  });
  it("retains panel confirmation when a returned order moves from creator follow-up into the ordinary order list", async () => {
    const current = returned();
    const ui = panelForSend(current);
    const saved = confirmedSend(current);
    ui.run.mockImplementationOnce(async () => {
      ui.props.snapshot = snapshot([saved], [product()]);
      return { record: saved };
    });
    expect(texts(ui.render())).toContain("متابعة المنشئ");
    ui.change("Field", "بيان معالجة الملاحظة", "تم توضيح المقاس مع العميل");
    ui.change("Signature", undefined, "resolution-signature");
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(texts(ui.render())).not.toContain("متابعة المنشئ");
    expect(
      ui
        .render()
        .filter(
          (element) =>
            element.type === "Card" && element.props.title === saved.reference,
        ),
    ).toHaveLength(1);
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    expect(confirmationText(ui.render())).toContain(saved.reference);
    expect(confirmationText(ui.render())).toContain(manager.name);
    await ui.press("إغلاق تأكيد الإرسال");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.push).not.toHaveBeenCalled();
  });
  it("scopes standalone confirmation to the current actor and order identity", async () => {
    const ui = card(admin, returned(), "orders");
    fillResend(ui);
    ui.run.mockResolvedValueOnce({ record: confirmedSend() });
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    ui.setActor({ ...admin, isActive: 0 });
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    ui.setActor({ ...admin, id: 91 });
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    ui.setActor(admin);
    ui.props.record = {
      ...returned(),
      id: "other-order",
      reference: "PO-OTHER",
    };
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(ui.run).toHaveBeenCalledOnce();
    const panel = panelForSend(returned());
    panel.change("Field", "بيان معالجة الملاحظة", "تم توضيح المقاس مع العميل");
    panel.change("Signature", undefined, "resolution-signature");
    await panel.press("إعادة إرسال وإشعار المستلم");
    expect(visibleConfirmations(panel.render())).toHaveLength(1);
    panel.setActor({ ...admin, id: 92 });
    expect(visibleConfirmations(panel.render())).toHaveLength(0);
    panel.setActor(admin);
    expect(visibleConfirmations(panel.render())).toHaveLength(0);
    expect(panel.run).toHaveBeenCalledOnce();
  });
  it("opens the same panel send confirmation after a real new OrderForm save through onSaved", async () => {
    const ui = panelForSend();
    await ui.press("أمر إنتاج جديد");
    ui.change("Field", "بحث عن منتج محفوظ", "جوارب");
    ui.change("Select", "المنتج المحفوظ", product().id);
    ui.change("Field", "زوج", "12");
    ui.change("DateField", "تاريخ الاستلام المطلوب", "2026-12-22");
    ui.change("TimeField", "وقت الاستلام المطلوب", "14:30");
    ui.change("Field", "اسم العميل", "عميل");
    ui.change("Field", "رقم الجوال", "0500000000");
    ui.change("Attachments", undefined, order().data.attachments);
    await ui.press("حفظ وإرسال للتعميد");
    expect(ui.run).not.toHaveBeenCalled();
    const unsigned = ui.render();
    expect(
      unsigned.findIndex(
        (element) =>
          element.type === "Notice" && element.props.text === "التوقيع مطلوب",
      ),
    ).toBeGreaterThan(unsigned.indexOf(button(unsigned, "حفظ وإرسال للتعميد")));
    expect(control(unsigned, "Field", "اسم العميل").props.value).toBe("عميل");
    expect(control(unsigned, "Signature").props.value).toBe("");
    expect(visibleConfirmations(unsigned)).toHaveLength(0);
    ui.change("Signature", undefined, "new-order-signature");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    await ui.press("حفظ وإرسال للتعميد");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.submit",
      data: { signature: "new-order-signature" },
    });
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    expect(confirmationText(ui.render())).toContain("تم الإرسال");
    expect(confirmationText(ui.render())).toContain(order().reference);
    expect(confirmationText(ui.render())).toContain(approvalManager.name);
    expect(button(ui.render(), "أمر إنتاج جديد")).toBeDefined();
  });
  it("opens panel send confirmation after a real edited OrderForm save without changing its reference", async () => {
    const ui = panelForSend(returned());
    ui.render()
      .find(
        (element) =>
          element.type === "Pressable" &&
          element.props.accessibilityLabel ===
            `تعديل أمر الإنتاج ${order().reference}`,
      )!
      .props.onPress();
    ui.change("Field", "بيان معالجة الملاحظة", "تم توضيح المقاس مع العميل");
    await ui.press("حفظ التعديل وإرساله لمدير الإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    const unsigned = ui.render();
    expect(
      unsigned.findIndex(
        (element) =>
          element.type === "Notice" && element.props.text === "التوقيع مطلوب",
      ),
    ).toBeGreaterThan(
      unsigned.indexOf(button(unsigned, "حفظ التعديل وإرساله لمدير الإنتاج")),
    );
    expect(control(unsigned, "Field", "بيان معالجة الملاحظة").props.value).toBe(
      "تم توضيح المقاس مع العميل",
    );
    expect(visibleConfirmations(unsigned)).toHaveLength(0);
    ui.change("Signature", undefined, "edited-order-signature");
    await ui.press("حفظ التعديل وإرساله لمدير الإنتاج");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.submit",
      id: order().id,
      data: { signature: "edited-order-signature" },
    });
    expect(visibleConfirmations(ui.render())).toHaveLength(1);
    expect(confirmationText(ui.render())).toContain(order().reference);
    expect(confirmationText(ui.render())).toContain("تم الإرسال");
    expect(
      ui
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            element.props.title === "حفظ التعديل وإرساله لمدير الإنتاج",
        ),
    ).toBe(false);
    await ui.press("إغلاق تأكيد الإرسال");
    expect(visibleConfirmations(ui.render())).toHaveLength(0);
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("submits edited returned order only after mandatory resolution and retains form on incomplete submit", async () => {
    const form = orderForm(admin, returned());
    form.change("Signature", undefined, "new-resolution-signature");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("بيان معالجة الملاحظة مطلوب");
    form.change("Field", "بيان معالجة الملاحظة", "تمت مراجعة المقاس");
    expect(control(form.render(), "Signature").props.value).toBe("");
    form.change("Signature", undefined, "new-resolution-signature");
    form.run.mockResolvedValueOnce({ record: returned() });
    await form.save();
    expect(control(form.render(), "Signature").props.value).toBe(
      "new-resolution-signature",
    );
    expect(
      control(form.render(), "Field", "بيان معالجة الملاحظة").props.value,
    ).toBe("تمت مراجعة المقاس");
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "order.submit",
      id: order().id,
      version: order().version,
      data: {
        resolutionNotes: "تمت مراجعة المقاس",
        signature: "new-resolution-signature",
        productId: product().id,
        yarnComposition: product().data.yarnComposition,
        pairs: 12,
        customer: order().data.customer,
        attachments: order().data.attachments,
        dueAt: order().data.dueAt,
      },
    });
  });
  it("files returned order only with reason and signature; missing response retains draft; filed is final read/print only", async () => {
    const ui = card(admin, returned(), "orders");
    await ui.press("حفظ الطلب دون تنفيذ");
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "سبب حفظ الطلب دون تنفيذ", "تعذر توفير المقاس");
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "file-signature");
    ui.run.mockResolvedValueOnce({ record: returned() });
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(
      control(ui.render(), "Field", "سبب حفظ الطلب دون تنفيذ").props.value,
    ).toBe("تعذر توفير المقاس");
    expect(control(ui.render(), "Signature").props.value).toBe(
      "file-signature",
    );
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run.mock.calls[1][0]).toMatchObject({
      action: "order.file",
      id: order().id,
      version: order().version,
      data: { reason: "تعذر توفير المقاس", signature: "file-signature" },
    });
    ui.props.record = (await ui.run.mock.results[1].value).record;
    expect(texts(ui.render())).toContain("محفوظ دون تنفيذ — حالة نهائية");
    expect(texts(ui.render())).toContain("تعذر توفير المقاس");
    expect(
      ui
        .render()
        .some((e) => e.type === "Button" && /إرسال|تنفيذ/.test(e.props.title)),
    ).toBe(false);
    expect(ui.render().some((e) => e.type === "Pressable")).toBe(false);
    expect(
      ui
        .render()
        .some((e) => ["Field", "Signature", "Select"].includes(String(e.type))),
    ).toBe(false);
    expect(
      ui
        .render()
        .filter((e) => e.type === "Button")
        .map((e) => e.props.title),
    ).toEqual(["طباعة التفاصيل", "طباعة سجل الإجراءات"]);
    expect(control(ui.render(), "RecordPrint").props.record.status).toBe(
      "filed",
    );
  });
  it.each([admin, sales, manager])(
    "separates final filed orders from work and exposes read-only saved cards only to the owner/admin %j",
    (actor) => {
      const ui = harness(actor);
      const filed = order({
        id: "filed-only",
        reference: "PO-FILED",
        status: "filed",
        ownerId: sales.id,
        data: { ...order().data, filingReason: "تعذر التنفيذ", filedAt: at },
      });
      const props = {
        snapshot: snapshot([filed], [product()]),
        run: vi.fn(),
        busy: false,
      };
      const render = () => ui.render(ui.load("orders").OrdersPanel, props);
      expect(
        render().some(
          (e) => e.type === "Card" && e.props.title === filed.reference,
        ),
      ).toBe(false);
      button(render(), "الأوامر المحفوظة").props.onPress();
      const visible = actor.id === filed.ownerId || actor.role === "admin";
      expect(
        render().some(
          (e) => e.type === "Card" && e.props.title === filed.reference,
        ),
      ).toBe(visible);
      expect(
        render().some((e) =>
          ["Pressable", "Signature", "Select"].includes(String(e.type)),
        ),
      ).toBe(false);
      expect(
        render().some(
          (e) =>
            e.type === "Button" &&
            /إعادة إرسال|حفظ الطلب|تم الاستلام والموافقة|تعديل والإعادة|تنفيذ الأمر|طلب مواد/.test(
              e.props.title,
            ),
        ),
      ).toBe(false);
      const inbox = ui.render(ui.load("yarn").YarnPanel, props);
      expect(
        inbox.some(
          (e) => e.type === "Card" && /أمر محوّل للإنتاج/.test(e.props.title),
        ),
      ).toBe(false);
      expect(props.run).not.toHaveBeenCalled();
    },
  );
  it("denies returned editing/send/file to the assignee who is not the creator or admin, even through direct callbacks", async () => {
    const ui = card(manager, returned(), "orders");
    expect(control(ui.render(), "Pressable").props.disabled).toBe(true);
    expect(
      button(ui.render(), "إعادة إرسال وإشعار المستلم").props.disabled,
    ).toBe(true);
    control(ui.render(), "Pressable").props.onPress();
    await ui.press("إعادة إرسال وإشعار المستلم");
    expect(ui.run).not.toHaveBeenCalled();
    expect(
      ui
        .render()
        .some(
          (e) => e.type === "Button" && e.props.title === "حفظ الطلب دون تنفيذ",
        ),
    ).toBe(false);
    const form = orderForm(manager, returned());
    form.change("Field", "بيان معالجة الملاحظة", "تعديل غير مخول");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
  });
  it("places returned records in creator follow-up, excludes them and filed from the ready production inbox", () => {
    const current = returned();
    const filed = order({
      id: "filed-1",
      status: "filed",
      data: { ...order().data, filingReason: "تعذر التنفيذ" },
    });
    const ui = harness(admin);
    const props = {
      snapshot: snapshot([current, filed], [product()]),
      run: vi.fn(),
      busy: false,
    };
    const output = ui.render(ui.load("orders").OrdersPanel, props);
    expect(texts(output)).toContain(
      "متابعة المنشئ — تم الحفظ بدون تنفيذ، معاد إلى المرسل للمعالجة",
    );
    const inbox = ui.render(ui.load("yarn").YarnPanel, props);
    expect(
      inbox.some(
        (e) => e.type === "Card" && /أمر محوّل للإنتاج/.test(e.props.title),
      ),
    ).toBe(false);
    expect(props.run).not.toHaveBeenCalled();
  });
  it("allows the assigned recipient to return after receipt but before effects, not receive twice or execute during the decision", async () => {
    const current = order({
      data: {
        ...order().data,
        receivedAt: at,
        receivedBy: manager.id,
        receivedSendCount: order().data.sendCount,
      },
    });
    const ui = card(manager, current);
    expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
      true,
    );
    expect(button(ui.render(), "تعديل والإعادة للمرسل").props.disabled).toBe(
      false,
    );
    await ui.press("تعديل والإعادة للمرسل");
    expect(button(ui.render(), "تنفيذ الأمر PO-001").props.disabled).toBe(true);
    ui.change(
      "Field",
      "سبب عدم الموافقة وملاحظات التعديل",
      "توضيح تعليمات التنفيذ",
    );
    ui.change("Signature", undefined, "new-return-signature");
    await ui.press("تأكيد إعادة أمر الإنتاج");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.return",
      data: {
        reason: "توضيح تعليمات التنفيذ",
        signature: "new-return-signature",
      },
    });
  });
  it("does not open editing or emit submit for filed orders", async () => {
    const current = order({
      status: "filed",
      data: { ...order().data, filingReason: "تعذر المعالجة" },
    });
    const form = orderForm(admin, current);
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("الأمر نهائي للقراءة والطباعة");
  });
});

/** Actual reusable delete component + actual plan/response validator; all data stays in memory. */
describe("production order full deletion UI", () => {
  const reviewTitle = "مراجعة الحذف الكامل";
  const finalTitle = "تأكيد الحذف النهائي لأمر الإنتاج وتوابعه";
  const success = "تم حذف أمر الإنتاج وجميع عملياته المرتبطة بنجاح";
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  function setup(actor = admin, panel = false) {
    const ui = harness(actor);
    const root = order();
    const batch = order({
      id: "batch-1",
      kind: "batch",
      status: "finished",
      data: { orderId: root.id, adminLifecycle: { state: "disabled" } },
    });
    const stage = order({
      id: "stage-1",
      kind: "stage",
      status: "completed",
      data: { batchId: batch.id, stage: "rosso" },
    });
    const raw = snapshot([
      root,
      batch,
      stage,
      product(),
      order({ id: "other-order", reference: "PO-OTHER" }),
    ]);
    raw.events = [
      {
        id: "event-old",
        key: "old",
        action: "batch.finish",
        recordId: batch.id,
        recordKind: "batch",
        at,
        actorId: 2,
        actorName: manager.name,
        version: 1,
        snapshot: {},
      },
    ];
    raw.movements = [
      {
        id: "move-old",
        key: "old-move",
        at,
        recordId: stage.id,
        batchId: batch.id,
        orderId: root.id,
        barcode: "X",
        name: "جوارب",
        size: "M",
        color: "أبيض",
        grade: "first",
        pairs: 12,
        type: "in",
        actorId: 2,
      },
    ];
    const run = vi.fn(
      async (command: OpCommand): Promise<any> => receiptFor(raw, command),
    );
    const onDeleted = vi.fn();
    const props = {
      record: root,
      snapshot: raw,
      accountingSnapshot: raw,
      run,
      busy: false,
      onDeleted,
      onEdit: vi.fn(),
      editDisabled: true,
    };
    const render = () =>
      ui.render(
        panel
          ? ui.load("orders").OrdersPanel
          : ui.load("order-deletion").ProductionOrderDeletion,
        props,
      );
    const action = (title: string) => {
      const found = render().find(
        (e) =>
          e.type === "Pressable" &&
          e.props.accessibilityLabel ===
            `${title} أمر الإنتاج ${root.reference}`,
      );
      expect(found).toBeDefined();
      return found!;
    };
    const change = (type: string, label: string | undefined, value: any) =>
      control(render(), type, label).props.onChange(value);
    const press = async (title: string) => {
      await button(render(), title).props.onPress();
      await tick();
      render();
    };
    const open = () => {
      action("حذف").props.onPress();
      render();
    };
    const fill = () => {
      change("Field", "سبب حذف أمر الإنتاج", "  حذف مسبب  ");
      change("Signature", undefined, "cascade-signature");
    };
    return {
      ...ui,
      props,
      raw,
      root,
      run,
      onDeleted,
      render,
      action,
      change,
      press,
      open,
      fill,
    };
  }
  function receiptFor(before: OpSnapshot, command: OpCommand) {
    const result = cascade.executeProductionOrderDeletion(
      before,
      cascade.productionOrderDeletionPlan(before, command.id!, {
        ...(command.data.financialAdjustments?.length
          ? { financialAdjustments: command.data.financialAdjustments }
          : {}),
      }),
      command,
      admin,
      at,
      command.data.reason,
      command.data.signature,
    );
    return { ...result, snapshot: { ...before, ...result.state } };
  }
  it("composes send, print, edit and delete in one wrapping RTL bar with meaningful order labels and 44px targets", () => {
    const ui = setup(admin, true);
    const row = ui
      .render()
      .find(
        (e) =>
          e.type === "View" &&
          e.props.accessibilityLabel ===
            `إجراءات أمر الإنتاج ${ui.root.reference}`,
      )!;
    expect(row.props.style).toMatchObject({
      direction: "rtl",
      flexDirection: "row",
      flexWrap: "wrap",
      width: "100%",
      minWidth: 0,
    });
    const titles: string[] = [];
    const collect = (nodes: React.ReactNode) =>
      React.Children.forEach(nodes, (node) => {
        if (!React.isValidElement<any>(node)) return;
        const element = node as React.ReactElement<any>;
        if (element.props.title) titles.push(element.props.title);
        collect(element.props.children);
      });
    collect(row.props.children);
    expect(titles).toEqual([
      "إعادة إرسال وإشعار المستلم",
      "طباعة التفاصيل",
      "طباعة سجل الإجراءات",
      "تعديل",
      "حذف",
    ]);
    const item = React.Children.toArray(
      row.props.children,
    )[0] as React.ReactElement<any>;
    expect(item.props.style).toMatchObject({
      flexBasis: 120,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      minHeight: 44,
    });
    // At 390px even a padded card can fit at least two 120px actions plus the gap.
    expect(
      item.props.style.flexBasis * 2 + row.props.style.gap,
    ).toBeLessThanOrEqual(300);
    expect(ui.action("تعديل").props.disabled).toBe(true);
    expect(ui.action("حذف").props.disabled).toBe(false);
    expect(ui.action("حذف").props.style[0]).toMatchObject({
      flex: 1,
      minHeight: 44,
      minWidth: 0,
    });
    expect(ui.render().some((e) => e.type === "RecordPrint")).toBe(true);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("does not write on open/review/back/cancel and describes the raw disabled children, stock and exclusions", async () => {
    const ui = setup();
    ui.open();
    expect(texts(ui.render())).toContain("PO-001");
    expect(texts(ui.render())).toContain("جوارب رياضية");
    expect(texts(ui.render())).toContain("0012");
    expect(texts(ui.render())).toContain("الأمر و2 تابعًا");
    expect(texts(ui.render())).toContain("1 حركة مخزون");
    expect(texts(ui.render())).toContain("الروسو");
    expect(texts(ui.render())).toContain("لا يحذف دليل المنتجات أو الحسابات");
    expect(button(ui.render(), reviewTitle).props.disabled).toBe(true);
    ui.fill();
    await ui.press(reviewTitle);
    expect(ui.run).not.toHaveBeenCalled();
    const stale = button(ui.render(), finalTitle).props.onPress;
    await ui.press("العودة لمراجعة الحذف");
    await stale();
    await ui.press(reviewTitle);
    await ui.press("إلغاء الحذف");
    expect(ui.run).not.toHaveBeenCalled();
    ui.open();
    expect(control(ui.render(), "Signature").props.value).toBe(
      "cascade-signature",
    );
  });
  it("submits exactly one signed final command, validates full deletion and keeps success after the order card disappears", async () => {
    const ui = setup(admin, true);
    ui.open();
    ui.fill();
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.deleteCascade",
      id: ui.root.id,
      version: ui.root.version,
      data: {
        reason: "حذف مسبب",
        signature: "cascade-signature",
        confirmCascade: true,
        expectedRevision: ui.raw.revision,
      },
    });
    expect(texts(ui.render())).toContain(success);
    expect(
      ui
        .render()
        .some((e) => e.type === "Card" && e.props.title === ui.root.reference),
    ).toBe(false);
    expect(
      ui
        .render()
        .some((e) => e.type === "Card" && e.props.title === "PO-OTHER"),
    ).toBe(true);
  });
  it.each(["reason", "signature", "revision", "child", "actor", "version"])(
    "invalidates review and stale callbacks on %s changes, even when later reverted",
    async (field) => {
      const ui = setup();
      ui.open();
      ui.fill();
      await ui.press(reviewTitle);
      const stale = button(ui.render(), finalTitle).props.onPress;
      if (field === "reason")
        ui.change("Field", "سبب حذف أمر الإنتاج", "سبب جديد");
      if (field === "signature")
        ui.change("Signature", undefined, "new-signature");
      if (field === "revision")
        ui.props.snapshot = { ...ui.raw, revision: ui.raw.revision + 1 };
      if (field === "child")
        ui.props.snapshot = {
          ...ui.raw,
          records: [
            ...ui.raw.records,
            order({
              id: "batch-new",
              kind: "batch",
              data: { orderId: ui.root.id },
            }),
          ],
        };
      if (field === "actor") ui.setActor({ ...admin, name: "أدمن آخر" });
      if (field === "version") {
        ui.props.record = { ...ui.root, version: 4 };
        ui.props.snapshot = {
          ...ui.raw,
          records: ui.raw.records.map((r) =>
            r.id === ui.root.id ? ui.props.record : r,
          ),
        };
      }
      ui.render();
      await stale();
      expect(ui.run).not.toHaveBeenCalled();
      expect(
        ui
          .render()
          .some((e) => e.type === "Button" && e.props.title === finalTitle),
      ).toBe(false);
      ui.props.snapshot = ui.raw;
      ui.props.record = ui.root;
      ui.setActor(admin);
      ui.render();
      await stale();
      expect(ui.run).not.toHaveBeenCalled();
      expect(
        ui
          .render()
          .some((e) => e.type === "Button" && e.props.title === finalTitle),
      ).toBe(false);
    },
  );
  it.each([
    manager,
    { ...admin, isActive: 0 },
    { ...admin, isActive: undefined },
  ])("hides deletion for actor %j", (actor) => {
    const ui = setup(actor);
    expect(
      ui
        .render()
        .some(
          (e) =>
            e.type === "Pressable" &&
            e.props.accessibilityLabel.startsWith("حذف"),
        ),
    ).toBe(false);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("blocks busy direct handlers and duplicate final submits", async () => {
    const ui = setup();
    ui.open();
    ui.fill();
    await ui.press(reviewTitle);
    const stale = button(ui.render(), finalTitle).props.onPress;
    ui.props.busy = true;
    ui.render();
    await stale();
    expect(ui.run).not.toHaveBeenCalled();
    ui.props.busy = false;
    ui.render();
    let finish!: (result: any) => void;
    ui.run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const confirm = button(ui.render(), finalTitle).props.onPress;
    const pending = confirm();
    await confirm();
    expect(ui.run).toHaveBeenCalledOnce();
    expect(button(ui.render(), finalTitle).props.disabled).toBe(true);
    finish(receiptFor(ui.raw, ui.run.mock.calls[0][0]));
    await pending;
    expect(ui.onDeleted).toHaveBeenCalledWith(
      success,
      expect.objectContaining({ status: "deleted" }),
    );
  });
  it.each([
    "missing",
    "kind",
    "id",
    "reference",
    "actor",
    "name",
    "signature",
    "reason",
    "version",
    "revision",
    "counts",
    "snapshot",
    "children",
    "movements",
  ])(
    "retains signed draft and retry key for malformed %s receipts",
    async (fault) => {
      const ui = setup();
      ui.open();
      ui.fill();
      await ui.press(reviewTitle);
      ui.run.mockImplementationOnce(async (command) => {
        const response = receiptFor(ui.raw, command);
        if (fault === "missing") return {};
        if (fault === "kind") response.record.kind = "product";
        if (fault === "id") response.record.id = "wrong";
        if (fault === "reference") response.record.reference = "OTHER";
        if (fault === "actor") response.record.data.orderCascadeDeletion.by = 8;
        if (fault === "name")
          response.record.data.orderCascadeDeletion.byName = "آخر";
        if (fault === "signature")
          response.record.data.orderCascadeDeletion.signature = "wrong";
        if (fault === "reason")
          response.record.data.orderCascadeDeletion.reason = "wrong";
        if (fault === "version") response.record.version = ui.root.version;
        if (fault === "revision")
          response.record.data.orderCascadeDeletion.revisionBefore++;
        if (fault === "counts")
          response.record.data.orderCascadeDeletion.counts.records++;
        if (fault === "snapshot") delete (response as any).snapshot;
        if (fault === "children")
          response.snapshot.records.push(ui.raw.records[1]);
        if (fault === "movements")
          response.snapshot.movements.push(ui.raw.movements[0]);
        return response;
      });
      await ui.press(finalTitle);
      expect(ui.onDeleted).not.toHaveBeenCalled();
      expect(texts(ui.render())).not.toContain(success);
      expect(control(ui.render(), "Signature").props.value).toBe(
        "cascade-signature",
      );
      expect(
        control(ui.render(), "Field", "سبب حذف أمر الإنتاج").props.value,
      ).toBe("  حذف مسبب  ");
      await ui.press(finalTitle);
      expect(ui.run.mock.calls[1][0].key).toBe(ui.run.mock.calls[0][0].key);
      expect(ui.onDeleted).toHaveBeenCalledOnce();
    },
  );
  it("does not clear a changed signed draft or claim success from a late response", async () => {
    const ui = setup();
    ui.open();
    ui.fill();
    await ui.press(reviewTitle);
    let finish!: (result: any) => void;
    ui.run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = button(ui.render(), finalTitle).props.onPress();
    ui.change("Field", "سبب حذف أمر الإنتاج", "مسودة جديدة");
    ui.change("Signature", undefined, "fresh-signature");
    ui.render();
    finish(receiptFor(ui.raw, ui.run.mock.calls[0][0]));
    await pending;
    expect(control(ui.render(), "Signature").props.value).toBe(
      "fresh-signature",
    );
    expect(
      control(ui.render(), "Field", "سبب حذف أمر الإنتاج").props.value,
    ).toBe("مسودة جديدة");
    expect(ui.onDeleted).not.toHaveBeenCalled();
  });
  it("reports idempotent acknowledgement without claiming an additional deletion", async () => {
    const ui = setup();
    ui.open();
    ui.fill();
    await ui.press(reviewTitle);
    ui.run.mockImplementationOnce(async (command) => ({
      ...receiptFor(ui.raw, command),
      idempotent: true,
    }));
    await ui.press(finalTitle);
    expect(ui.onDeleted).toHaveBeenCalledWith(
      "تم تنفيذه مسبقًا",
      expect.anything(),
    );
    expect(ui.onDeleted).not.toHaveBeenCalledWith(success, expect.anything());
  });

  function addFinancial(ui: ReturnType<typeof setup>, mixed = true) {
    const invoice = order({
      id: "invoice-financial",
      kind: "invoice",
      reference: "INV-ACTUAL",
      status: "issued",
      data: {
        amount: 123.45,
        pairs: mixed ? 12 : 6,
        lines: [
          {
            name: "جوارب",
            pairs: mixed ? 12 : 6,
            allocations: [
              { pairs: 6, batchId: "batch-1", movementId: "financial-owned" },
              ...(mixed
                ? [
                    {
                      pairs: 6,
                      batchId: "other-batch",
                      movementId: "financial-other",
                    },
                  ]
                : []),
            ],
          },
        ],
      },
    });
    ui.raw.records.push(invoice);
    ui.raw.movements.push({
      ...ui.raw.movements[0],
      id: "financial-owned",
      key: "financial-owned",
      recordId: invoice.id,
      type: "sale",
      pairs: 6,
      batchId: "batch-1",
    });
    if (mixed)
      ui.raw.movements.push({
        ...ui.raw.movements[0],
        id: "financial-other",
        key: "financial-other",
        recordId: invoice.id,
        type: "sale",
        pairs: 6,
        batchId: "other-batch",
        orderId: "other-order",
      });
    return invoice;
  }
  function addCollection(
    ui: ReturnType<typeof setup>,
    id = "receipt-1",
    amount = 80,
  ) {
    const collection = order({
      id,
      kind: "collection",
      reference: `COL-${id}`,
      status: "collected",
      data: { amount, customer: { name: "عميل" } },
    });
    ui.raw.records.push(collection);
    return collection;
  }
  const amountLabel = (reference: string) =>
    `المبلغ الفعلي المحذوف من ${reference} (ريال)`;
  function selectCollection(ui: ReturnType<typeof setup>, row: OpRecord) {
    ui.change("Select", "سند التحصيل المرتبط بأمر الإنتاج", row.id);
    button(ui.render(), "إضافة سند التحصيل المحدد").props.onPress();
    ui.render();
  }
  it("shows the complete invoice's actual recorded value and sends no empty financialAdjustments key", async () => {
    const ui = setup();
    addFinancial(ui, false);
    ui.open();
    expect(texts(ui.render())).toContain(
      "الأصلي: 123.45 ريال · المحذوف: 123.45 ريال · الباقي: 0.00 ريال",
    );
    expect(
      ui
        .render()
        .some(
          (e) =>
            e.type === "Field" && e.props.label === amountLabel("INV-ACTUAL"),
        ),
    ).toBe(false);
    expect(texts(ui.render())).toContain(
      "لا يمس ميزات التطبيق أو تعديلاته البرمجية أو إعداداته",
    );
    ui.fill();
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data).not.toHaveProperty(
      "financialAdjustments",
    );
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it("requires the actual mixed invoice removal amount without estimating by quantity", async () => {
    const ui = setup();
    addFinancial(ui);
    ui.open();
    ui.fill();
    expect(
      control(ui.render(), "Field", amountLabel("INV-ACTUAL")).props.value,
    ).toBe("");
    expect(texts(ui.render())).toContain("6 زوج من 12 زوج");
    expect(texts(ui.render())).toContain("المحذوف: لم يحدد بعد");
    expect(button(ui.render(), reviewTitle).props.disabled).toBe(true);
    await ui.press(reviewTitle);
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", amountLabel("INV-ACTUAL"), "19.25");
    expect(texts(ui.render())).toContain(
      "المحذوف: 19.25 ريال · الباقي: 104.20 ريال",
    );
    await ui.press(reviewTitle);
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data.financialAdjustments).toEqual([
      { recordId: "invoice-financial", amount: 19.25 },
    ]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it.each([
    "",
    " ",
    "-1",
    "NaN",
    "Infinity",
    "1.001",
    "1e1",
    "123.46",
    "0x10",
    "1.",
  ])(
    "blocks invalid or missing actual invoice amount %j before the API",
    async (value) => {
      const ui = setup();
      addFinancial(ui);
      ui.open();
      ui.fill();
      ui.change("Field", amountLabel("INV-ACTUAL"), value);
      const review = button(ui.render(), reviewTitle);
      expect(review.props.disabled).toBe(true);
      await review.props.onPress();
      expect(ui.run).not.toHaveBeenCalled();
      expect(
        ui
          .render()
          .some((e) => e.type === "Button" && e.props.title === finalTitle),
      ).toBe(false);
    },
  );
  it("accepts an explicit zero amount for a free portion, but never defaults it", async () => {
    const ui = setup();
    addFinancial(ui);
    ui.open();
    ui.fill();
    ui.change("Field", amountLabel("INV-ACTUAL"), "0");
    expect(texts(ui.render())).toContain(
      "المحذوف: 0.00 ريال · الباقي: 123.45 ريال",
    );
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data.financialAdjustments).toEqual([
      { recordId: "invoice-financial", amount: 0 },
    ]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it("requires explicit selection from every eligible collection, never guesses a customer match or pre-fills the total", async () => {
    const ui = setup();
    const rows = Array.from({ length: 145 }, (_, i) =>
      addCollection(ui, `receipt-${i}`),
    );
    const voided = addCollection(ui, "voided");
    const disabled = addCollection(ui, "disabled");
    disabled.data.adminLifecycle = { state: "disabled" };
    const deleted = addCollection(ui, "deleted");
    deleted.status = "deleted";
    const draft = addCollection(ui, "draft");
    draft.status = "draft";
    const invalid = addCollection(ui, "invalid");
    invalid.data.amount = NaN;
    ui.raw.records.push(
      order({
        id: "void-correction",
        kind: "correction",
        status: "applied",
        data: { targetId: voided.id, effect: "void" },
      }),
    );
    ui.open();
    ui.fill();
    const selector = control(
      ui.render(),
      "Select",
      "سند التحصيل المرتبط بأمر الإنتاج",
    );
    expect(selector.props.value).toBe("");
    expect(selector.props.options).toHaveLength(147);
    expect(selector.props.options.at(-2).label).toContain(
      "COL-receipt-144 · عميل · 80.00 ريال · 2026-12-18",
    );
    expect(selector.props.options.at(-1).label).toContain(
      "COL-disabled · عميل · 80.00 ريال · 2026-12-18 · معطل",
    );
    expect(texts(ui.render())).toContain(
      "حدد التحصيل المتعلق بهذا الأمر فقط، ولا يربطه النظام بالعميل تلقائيا",
    );
    selectCollection(ui, rows[144]);
    expect(
      control(ui.render(), "Field", amountLabel(rows[144].reference)).props
        .value,
    ).toBe("");
    expect(button(ui.render(), reviewTitle).props.disabled).toBe(true);
    ui.change("Field", amountLabel(rows[144].reference), "12.75");
    expect(texts(ui.render())).toContain(
      "الأصلي: 80.00 ريال · المحذوف: 12.75 ريال · الباقي: 67.25 ريال",
    );
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data.financialAdjustments).toEqual([
      { recordId: rows[144].id, amount: 12.75 },
    ]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it("reviews multiple selected collections and removes the full amount only when explicitly entered", async () => {
    const ui = setup();
    const first = addCollection(ui);
    const second = addCollection(ui, "receipt-2", 55.55);
    ui.open();
    ui.fill();
    selectCollection(ui, first);
    selectCollection(ui, second);
    ui.change("Field", amountLabel(first.reference), "80");
    ui.change("Field", amountLabel(second.reference), "5.55");
    expect(texts(ui.render())).toContain(
      "الأصلي: 80.00 ريال · المحذوف: 80.00 ريال · الباقي: 0.00 ريال",
    );
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    const command = ui.run.mock.calls[0][0];
    expect(command.data.financialAdjustments).toEqual([
      { recordId: first.id, amount: 80 },
      { recordId: second.id, amount: 5.55 },
    ]);
    const result = await ui.run.mock.results[0].value;
    expect(
      result.snapshot.records.some((r: OpRecord) => r.id === first.id),
    ).toBe(false);
    expect(
      result.snapshot.records.find((r: OpRecord) => r.id === second.id).data
        .amount,
    ).toBe(50);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it.each(["amount", "select", "remove", "record"])(
    "invalidates a frozen financial review on %s edits and keeps reason/signature",
    async (field) => {
      const ui = setup();
      const first = addCollection(ui);
      const second = addCollection(ui, "receipt-2");
      ui.open();
      ui.fill();
      selectCollection(ui, first);
      ui.change("Field", amountLabel(first.reference), "10");
      await ui.press(reviewTitle);
      const stale = button(ui.render(), finalTitle).props.onPress;
      if (field === "amount")
        ui.change("Field", amountLabel(first.reference), "11");
      if (field === "select")
        ui.change("Select", "سند التحصيل المرتبط بأمر الإنتاج", second.id);
      if (field === "remove")
        button(
          ui.render(),
          `إزالة سند التحصيل ${first.reference}`,
        ).props.onPress();
      if (field === "record") first.data.amount = 9;
      ui.render();
      await stale();
      expect(ui.run).not.toHaveBeenCalled();
      expect(control(ui.render(), "Signature").props.value).toBe(
        "cascade-signature",
      );
      expect(
        control(ui.render(), "Field", "سبب حذف أمر الإنتاج").props.value,
      ).toBe("  حذف مسبب  ");
      expect(
        ui
          .render()
          .some((e) => e.type === "Button" && e.props.title === finalTitle),
      ).toBe(false);
    },
  );
  it("keeps an unchanged financial review across equivalent re-renders without viewport-dependent identity", async () => {
    const ui = setup();
    addFinancial(ui);
    ui.open();
    ui.fill();
    ui.change("Field", amountLabel("INV-ACTUAL"), "23.45");
    await ui.press(reviewTitle);
    for (let i = 0; i < 4; i++) {
      ui.props.snapshot = structuredClone(ui.raw);
      ui.render();
      expect(button(ui.render(), finalTitle).props.disabled).toBe(false);
    }
    await ui.press(finalTitle);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it("retains financial fields and the unchanged retry key after a rejected receipt", async () => {
    const ui = setup();
    const row = addCollection(ui);
    ui.open();
    ui.fill();
    selectCollection(ui, row);
    ui.change("Field", amountLabel(row.reference), "20.20");
    await ui.press(reviewTitle);
    ui.run.mockRejectedValueOnce(new Error("تعذر الاتصال"));
    await ui.press(finalTitle);
    expect(ui.onDeleted).not.toHaveBeenCalled();
    expect(
      control(ui.render(), "Field", amountLabel(row.reference)).props.value,
    ).toBe("20.20");
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[1][0]).toEqual(ui.run.mock.calls[0][0]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it("does not accept a late response for a newly changed financial draft", async () => {
    const ui = setup();
    const row = addCollection(ui);
    ui.open();
    ui.fill();
    selectCollection(ui, row);
    ui.change("Field", amountLabel(row.reference), "20");
    await ui.press(reviewTitle);
    let finish!: (result: any) => void;
    ui.run.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = button(ui.render(), finalTitle).props.onPress();
    ui.change("Field", amountLabel(row.reference), "21");
    ui.render();
    finish(receiptFor(ui.raw, ui.run.mock.calls[0][0]));
    await pending;
    expect(ui.onDeleted).not.toHaveBeenCalled();
    expect(
      control(ui.render(), "Field", amountLabel(row.reference)).props.value,
    ).toBe("21");
    expect(control(ui.render(), "Signature").props.value).toBe(
      "cascade-signature",
    );
  });
  it("shows a mixed return's actual amounts and requires its own explicit removed value", async () => {
    const ui = setup();
    const returned = order({
      id: "mixed-return",
      kind: "return",
      reference: "RET-ACTUAL",
      status: "received",
      data: { pairs: 10, amount: 45.65 },
    });
    ui.raw.records.push(returned);
    ui.raw.movements.push(
      {
        ...ui.raw.movements[0],
        id: "return-owned",
        key: "return-owned",
        recordId: returned.id,
        type: "return",
        pairs: 4,
        batchId: "batch-1",
      },
      {
        ...ui.raw.movements[0],
        id: "return-other",
        key: "return-other",
        recordId: returned.id,
        type: "return",
        pairs: 6,
        batchId: "other-batch",
        orderId: "other-order",
      },
    );
    ui.open();
    ui.fill();
    expect(
      control(ui.render(), "Field", amountLabel(returned.reference)).props
        .value,
    ).toBe("");
    expect(button(ui.render(), reviewTitle).props.disabled).toBe(true);
    ui.change("Field", amountLabel(returned.reference), "5.65");
    expect(texts(ui.render())).toContain(
      "الأصلي: 45.65 ريال · المحذوف: 5.65 ريال · الباقي: 40.00 ريال",
    );
    expect(texts(ui.render())).toContain("4 زوج من 10 زوج");
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data.financialAdjustments).toEqual([
      { recordId: returned.id, amount: 5.65 },
    ]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it.each(["", "-0.01", "NaN", "80.01", "5.555"])(
    "blocks invalid selected collection amount %j",
    async (value) => {
      const ui = setup();
      const row = addCollection(ui);
      ui.open();
      ui.fill();
      selectCollection(ui, row);
      ui.change("Field", amountLabel(row.reference), value);
      const review = button(ui.render(), reviewTitle);
      expect(review.props.disabled).toBe(true);
      await review.props.onPress();
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it("keeps a newly voided collection removable and requires a fresh review afterwards", async () => {
    const ui = setup();
    const row = addCollection(ui);
    ui.open();
    ui.fill();
    selectCollection(ui, row);
    ui.change("Field", amountLabel(row.reference), "10");
    await ui.press(reviewTitle);
    const stale = button(ui.render(), finalTitle).props.onPress;
    ui.raw.records.push(
      order({
        id: "late-correction",
        kind: "correction",
        status: "applied",
        data: { targetId: row.id, effect: "void" },
      }),
    );
    ui.render();
    await stale();
    expect(ui.run).not.toHaveBeenCalled();
    expect(texts(ui.render())).toContain("سند التحصيل المختار لم يعد صالحًا");
    button(ui.render(), `إزالة سند التحصيل ${row.reference}`).props.onPress();
    expect(button(ui.render(), reviewTitle).props.disabled).toBe(false);
    expect(control(ui.render(), "Signature").props.value).toBe(
      "cascade-signature",
    );
  });
  it("does not offer collections whose recorded amount is not exact to two decimals", () => {
    const ui = setup();
    addCollection(ui, "imprecise", 80.001);
    addCollection(ui, "exact", 80.01);
    ui.open();
    const options = control(
      ui.render(),
      "Select",
      "سند التحصيل المرتبط بأمر الإنتاج",
    ).props.options;
    expect(options.map((o: any) => o.value)).toEqual(["", "exact"]);
  });
  it("permits explicitly deleting the actual financial portion of a disabled collected receipt", async () => {
    const ui = setup();
    const row = addCollection(ui);
    row.data.adminLifecycle = { state: "disabled" };
    ui.open();
    ui.fill();
    selectCollection(ui, row);
    ui.change("Field", amountLabel(row.reference), "10.25");
    await ui.press(reviewTitle);
    await ui.press(finalTitle);
    expect(ui.run.mock.calls[0][0].data.financialAdjustments).toEqual([
      { recordId: row.id, amount: 10.25 },
    ]);
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it.each(["witness", "remainder"])(
    "rejects a financial response with altered %s without clearing the signed fields",
    async (fault) => {
      const ui = setup();
      addFinancial(ui);
      ui.open();
      ui.fill();
      ui.change("Field", amountLabel("INV-ACTUAL"), "23.45");
      await ui.press(reviewTitle);
      ui.run.mockImplementationOnce(async (command) => {
        const result = receiptFor(ui.raw, command);
        if (fault === "witness")
          result.record.data.orderCascadeDeletion.financialEffects[0]
            .removedAmount++;
        else
          result.snapshot.records.find(
            (r: OpRecord) => r.id === "invoice-financial",
          )!.data.amount++;
        return result;
      });
      await ui.press(finalTitle);
      expect(ui.onDeleted).not.toHaveBeenCalled();
      expect(
        control(ui.render(), "Field", amountLabel("INV-ACTUAL")).props.value,
      ).toBe("23.45");
      await ui.press(finalTitle);
      expect(ui.run.mock.calls[1][0]).toEqual(ui.run.mock.calls[0][0]);
      expect(ui.onDeleted).toHaveBeenCalledOnce();
    },
  );
  it("reviews from the same tree after same-value reason/signature/choice/amount events without an intervening render", async () => {
    const ui = setup();
    const row = addCollection(ui);
    ui.open();
    ui.fill();
    selectCollection(ui, row);
    ui.change("Field", amountLabel(row.reference), "20");
    await ui.press("إلغاء الحذف");
    ui.open();
    const tree = ui.render();
    const reason = control(tree, "Field", "سبب حذف أمر الإنتاج");
    const signature = control(tree, "Signature");
    const choice = control(tree, "Select", "سند التحصيل المرتبط بأمر الإنتاج");
    const amount = control(tree, "Field", amountLabel(row.reference));
    reason.props.onChange(reason.props.value);
    signature.props.onChange(signature.props.value);
    choice.props.onChange(choice.props.value);
    amount.props.onChange(amount.props.value);
    await button(tree, reviewTitle).props.onPress();
    const reviewed = ui.render();
    expect(button(reviewed, finalTitle).props.disabled).toBe(false);
    control(reviewed, "Field", "سبب حذف أمر الإنتاج").props.onChange(
      reason.props.value,
    );
    control(reviewed, "Signature").props.onChange(signature.props.value);
    control(
      reviewed,
      "Select",
      "سند التحصيل المرتبط بأمر الإنتاج",
    ).props.onChange(choice.props.value);
    control(reviewed, "Field", amountLabel(row.reference)).props.onChange(
      amount.props.value,
    );
    await button(reviewed, finalTitle).props.onPress();
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.onDeleted).toHaveBeenCalledOnce();
  });
  it.each(["reason", "signature", "choice", "amount"])(
    "still blocks an old final callback immediately on a real %s edit before re-render",
    async (field) => {
      const ui = setup();
      const row = addCollection(ui);
      const second = addCollection(ui, "second");
      ui.open();
      ui.fill();
      selectCollection(ui, row);
      ui.change("Field", amountLabel(row.reference), "20");
      await ui.press(reviewTitle);
      const tree = ui.render();
      const stale = button(tree, finalTitle).props.onPress;
      if (field === "reason")
        control(tree, "Field", "سبب حذف أمر الإنتاج").props.onChange(
          "سبب مختلف",
        );
      if (field === "signature")
        control(tree, "Signature").props.onChange("different-signature");
      if (field === "choice")
        control(
          tree,
          "Select",
          "سند التحصيل المرتبط بأمر الإنتاج",
        ).props.onChange(second.id);
      if (field === "amount")
        control(tree, "Field", amountLabel(row.reference)).props.onChange("21");
      await stale();
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
});
