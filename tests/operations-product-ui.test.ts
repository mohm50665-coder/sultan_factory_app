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
import * as timeline from "../shared/operations-order-timeline";
import { operationDepartment } from "../shared/operations-engine";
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
      Image: "Image",
      StyleSheet: { create: (value: any) => value },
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
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-engine": { operationDepartment },
    "../operations-ui": { ...ui, printRecords: vi.fn() },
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
            "./order-composition",
            "./order-quantity",
          ].includes(dependency)
        )
          return load(dependency.slice(2));
        throw new Error(`Unexpected UI dependency: ${dependency}`);
      },
    });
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
function orderForm(actor = admin, current?: OpRecord, products = [product()]) {
  const ui = harness(actor);
  const run = vi.fn(async (command: OpCommand) => ({
    record: order({ data: command.data }),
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
      current ? "حفظ التعديل وإرساله لمدير الإنتاج" : "حفظ وإرسال أمر الإنتاج",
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
  it("offers signed reference-only deletion of an unmaterialized legacy master", () => {
    const ui = harness();
    const legacy = product({ id: "legacy-product-8", version: 1 });
    const output = ui.render(ui.load("product-catalog").ProductCard, {
      record: legacy,
      snapshot: snapshot([], [legacy]),
      run: vi.fn(),
      busy: false,
    });
    expect(button(output, "تعديل ملف المنتج")).toBeDefined();
    expect(
      output.some(
        (element) =>
          element.type === "Button" && /حذف/.test(element.props.title),
      ),
    ).toBe(true);
  });
  it("deletes a real master only with a reason, signature and expected command id/version", async () => {
    const ui = harness();
    const master = product();
    const run = vi.fn(async (_command: OpCommand) => ({
      record: product({ status: "deleted" }),
    }));
    const render = () =>
      ui.render(ui.load("product-catalog").ProductCard, {
        record: master,
        snapshot: snapshot([], [master]),
        run,
        busy: false,
      });
    button(render(), "حذف المنتج من الملف").props.onPress();
    button(render(), "تأكيد حذف المنتج").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).not.toHaveBeenCalled();
    expect(texts(render())).toContain("سبب حذف المنتج مطلوب");
    control(render(), "Field", "سبب حذف المنتج").props.onChange("مكرر");
    control(render(), "Signature").props.onChange("signed");
    button(render(), "تأكيد حذف المنتج").props.onPress();
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][0]).toMatchObject({
      action: "product.delete",
      id: master.id,
      version: master.version,
      data: { reason: "مكرر", signature: "signed" },
    });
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
    expect(button(form.render(), "حفظ وإرسال أمر الإنتاج").props.disabled).toBe(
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
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(texts(form.render())).toContain("100%");
    form.change("Field", "النسبة المئوية 1", "100");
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
    button(output, "استلام أمر الإنتاج").props.onPress();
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
      expect(button(ui.render(), "استلام أمر الإنتاج").props.disabled).toBe(
        true,
      );
      button(ui.render(), "استلام أمر الإنتاج").props.onPress();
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
      expect(button(ui.render(), "استلام أمر الإنتاج").props.disabled).toBe(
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
    expect(button(ui.render(), "استلام أمر الإنتاج")).toBeDefined();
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
      ["الصنف", "قطن"],
      ["رقم الخيط", "40"],
      ["اللون", "أبيض"],
      ["الكمية المطلوبة بالجرام", "100"],
    ])
      control(render(), "Field", label).props.onChange(value);
    control(render(), "Signature").props.onChange("signed");
    button(render(), "حفظ طلب الخيوط").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).not.toHaveBeenCalled();
    expect(texts(render())).toContain("استلم الإرسال الحالي");
  });
});
