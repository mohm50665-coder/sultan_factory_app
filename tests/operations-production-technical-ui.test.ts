import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as operationsModel from "../shared/operations-model";
import { operationDepartment } from "../shared/operations-engine";
import * as composition from "../shared/operations-order-composition";
import * as receipt from "../shared/operations-order-receipt";
import * as tracking from "../shared/operations-order-tracking";
import * as orderInput from "../shared/operations-order-input";
import * as timeline from "../shared/operations-order-timeline";
import * as machines from "../shared/operations-machines";
import * as products from "../shared/operations-products";
import * as calculations from "../shared/operations-production-calculations";
import * as orderQuantity from "../shared/operations-order-quantity";
import * as custody from "../shared/operations-yarn-custody";
import * as orderMedia from "../shared/operations-order-media";
import * as allocation from "../shared/operations-production-allocation";
import * as productionSource from "../shared/operations-production-source";
import type {
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const now = "2026-12-18T06:00:00.000Z";
const record = (overrides: Partial<OpRecord> = {}): OpRecord => ({
  id: "order-1",
  reference: "PO-001",
  kind: "production_order",
  status: "sent",
  ownerId: 1,
  assigneeId: 2,
  version: 3,
  createdAt: now,
  updatedAt: now,
  data: {
    name: "جوارب اختبار",
    size: "M",
    color: "أبيض",
    type: "رياضي",
    pairs: 120,
    sendCount: 1,
    receivedAt: now,
    receivedBy: 2,
    receivedSendCount: 1,
    receivedVersion: 2,
    productId: "product-1",
    productVersion: 1,
    yarnComposition: [
      { name: "قطن ممشط", percentage: 75 },
      { name: "نايلون", percentage: 25 },
    ],
  },
  ...overrides,
});
const batch = (data: Record<string, any> = {}, status = "running"): OpRecord =>
  record({
    id: "batch-1",
    reference: "BT-001",
    kind: "batch",
    status,
    data: {
      ...record().data,
      orderId: "order-1",
      machineId: "machine-1",
      shiftId: "shift-1",
      barcode: "SF2-UNCHANGED",
      firstPairs: 12,
      secondPairs: 0,
      needles: 0,
      needlesUsed: 0,
      image: "private/operations/2/actual-product.png",
      attachments: [],
      wasteGrams: 0,
      ...data,
    },
  });
const snapshot = (
  records: OpRecord[],
  overrides: Partial<OpSnapshot> = {},
): OpSnapshot => ({
  revision: 1,
  records,
  events: [],
  movements: [],
  staff: [],
  permissions: ["production", "orders"],
  serverTime: now,
  ...overrides,
});

// Transpile and execute the actual UI and its action hook with inert native controls.
// No browser, network, filesystem writes, authentication session, or DB is used.
function harness(params: { orderId?: string } = {}) {
  const cache: Record<string, any> = {};
  const hookStates = new Map<string, any[]>();
  let activeStates: any[] = [];
  let cursor = 0;
  const push = vi.fn();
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
      Pressable: "Pressable",
      StyleSheet: { create: (styles: any) => styles },
    },
    "expo-router": {
      useLocalSearchParams: () => params,
      useRouter: () => ({ push }),
    },
    "../../shared/operations-model": operationsModel,
    "../../shared/operations-engine": { operationDepartment },
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-receipt": receipt,
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-input": orderInput,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-machines": machines,
    "../../shared/operations-products": products,
    "../../shared/operations-production-calculations": calculations,
    "../../shared/operations-order-quantity": orderQuantity,
    "../../shared/operations-yarn-custody": custody,
    "../../shared/operations-order-media": orderMedia,
    "../../shared/operations-production-allocation": allocation,
    "../../shared/operations-production-source": productionSource,
    "../../lib/auth-context": {
      useAuth: () => ({ user: { id: 2, role: "admin", isActive: 1 } }),
    },
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
    "../operations-ui": { ...ui, printRecords: vi.fn() },
    "./order-details": { OrderDetails: "OrderDetails" },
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
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const expose =
      name === "batches"
        ? "\nexports.BatchCard = BatchCard; exports.BatchStart = BatchStart;"
        : "";
    runInNewContext(
      code + expose,
      {
        exports,
        crypto: { randomUUID: () => "technical-ui-key" },
        require: (dependency: string) => {
          if (dependency in dependencies) return dependencies[dependency];
          if (
            [
              "./common",
              "./order-quantity",
              "./production-order-fields",
            ].includes(dependency)
          )
            return load(dependency.slice(2));
          throw new Error(
            `Unexpected production technical UI dependency: ${dependency}`,
          );
        },
      },
      { filename: `${name}.technical-ui-test.js` },
    );
    return exports;
  }
  function render(component: any, props: any) {
    const elements: React.ReactElement<any>[] = [];
    function visit(node: React.ReactNode, path: string) {
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const element = child as React.ReactElement<any>;
        const childPath = `${path}/${element.key ?? index}`;
        if (typeof element.type === "function") {
          activeStates = hookStates.get(childPath) ?? [];
          hookStates.set(childPath, activeStates);
          cursor = 0;
          visit((element.type as any)(element.props), `${childPath}/component`);
        } else {
          elements.push(element);
          visit(element.props.children, childPath);
        }
      });
    }
    visit(React.createElement(component, props), "root");
    return elements;
  }
  return { load, render, push };
}
type Elements = React.ReactElement<any>[];
function control(elements: Elements, type: string, label?: string, index = 0) {
  const found = elements.filter(
    (element) =>
      element.type === type && (!label || element.props.label === label),
  )[index];
  expect(
    found,
    `Expected actual ${type}: ${label ?? ""} [${index}]`,
  ).toBeDefined();
  return found!;
}
function button(elements: Elements, title: string) {
  const found = elements.find(
    (element) => element.type === "Button" && element.props.title === title,
  );
  expect(found, `Expected actual Button: ${title}`).toBeDefined();
  return found!;
}
function text(elements: Elements) {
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
function notices(elements: Elements) {
  return elements
    .filter((element) => element.type === "Notice")
    .map((element) => element.props.text)
    .join("\n");
}
const priceLabel = "سعر الكيلو للمكون (ر.س — اختياري)";
const manufacturingLabel = "تكلفة تصنيع الزوج (ر.س — اختياري)";
function batchForm(current: OpRecord, extra: OpRecord[] = [record()]) {
  const ui = harness();
  const run = vi.fn(async (command: OpCommand) => {
    const saved = {
      ...current,
      version: current.version + 1,
      status: command.action === "batch.finishAndSend" ? "sent" : "finished",
      data: { ...current.data, ...command.data },
    };
    return {
      record: saved,
      records: [
        saved,
        record({
          id: "rosso-stage",
          kind: "stage",
          status: "pending",
          assigneeId: 8,
          data: {
            stage: "rosso",
            batchId: current.id,
            firstPairs: command.data.firstPairs,
            secondPairs: command.data.secondPairs,
          },
        }),
      ],
    };
  });
  const props = {
    record: current,
    snapshot: snapshot([current, ...extra], {
      staff: [
        { id: 8, name: "موظف الروسو", role: "user", department: "الروسو" },
      ],
    }),
    run,
    busy: false,
  };
  const render = () => ui.render(ui.load("batches").BatchCard, props);
  const change = (
    type: string,
    label: string | undefined,
    value: any,
    index = 0,
  ) => {
    // Cost tests now use the real review/receiver step before their final signature.
    if (
      type === "Signature" &&
      current.status === "running" &&
      !render().some((element) => element.type === "Signature")
    ) {
      button(render(), "حفظ الكميات وإنهاء التشغيل الآن").props.onPress();
      if (
        render().some(
          (element) =>
            element.type === "Select" &&
            element.props.label === "موظف الروسو المستلم",
        )
      )
        control(render(), "Select", "موظف الروسو المستلم").props.onChange("8");
    }
    if (
      type === "Signature" &&
      !render().some((element) => element.type === "Signature")
    )
      return;
    control(render(), type, label, index).props.onChange(value);
  };
  const save = async (title = "حفظ الكميات وإنهاء التشغيل الآن") => {
    const actualTitle =
      title === "حفظ الكميات وإنهاء التشغيل الآن" &&
      render().some(
        (element) =>
          element.type === "Button" &&
          element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
      )
        ? "تأكيد إنهاء التشغيل والتحويل إلى الروسو"
        : title;
    await new Promise((resolve) => setTimeout(resolve, 0));
    button(render(), actualTitle).props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { ui, run, props, render, change, save };
}

describe("production technical profile actual UI", () => {
  it("keeps all eleven legacy observations without appending an unfinishable sixteenth row", () => {
    const names = [
      "مطاط",
      "إسباندكس",
      "نايلون",
      "قطن",
      "بامبو",
      "إسبان",
      "إضافة1",
      "إضافة2",
      "إضافة3",
      "إضافة4",
      "إضافة5",
    ];
    const observations = names.map((name) => ({
      name,
      grams: 1,
      unitPricePerKg: null,
    }));
    const form = batchForm(
      batch({
        yarnComposition: composition.ORDER_YARN_TYPES.map((name, index) => ({
          name,
          percentage: index === 0 ? 40 : 10,
        })),
        technicalProfile: { components: observations },
      }),
    );
    const fields = form
      .render()
      .filter(
        (element) =>
          element.type === "Field" &&
          element.props.label === "وزن المكون بالجرام",
      );
    expect(fields).toHaveLength(11);
    expect(fields.map((element) => element.props.value)).toEqual(
      names.map(() => "1"),
    );
  });

  it("initializes current batch components before profile or today's product master, without discarding legacy extras", async () => {
    const legacy = [
      "مطاط",
      "إسباندكس",
      "نايلون",
      "قطن",
      "بامبو",
      "إسبان",
      "خيط تاريخي",
      "إضافة ثانية",
    ].map((name, index) => ({
      name,
      grams: index + 1,
      unitPricePerKg: index === 6 ? null : 20 + index,
    }));
    const current = batch({
      components: legacy,
      yarnComposition: [{ name: "نايلون", percentage: 100 }],
      manufacturingCostPerPair: 0,
      technicalProfile: {
        components: [{ name: "قطن ممشط", grams: 999, unitPricePerKg: 999 }],
      },
    });
    const master = record({
      id: "product-1",
      kind: "product",
      status: "active",
      data: {
        technicalProfile: { components: [{ name: "منتج متغير", grams: 800 }] },
      },
    });
    const form = batchForm(current, [record(), master]);
    form.props.snapshot.productCatalog = [master];
    expect(
      form
        .render()
        .filter(
          (element) =>
            element.type === "Field" &&
            element.props.label === "وزن المكون بالجرام",
        )
        .map((element) => element.props.value),
    ).toEqual(legacy.map((row) => String(row.grams)));
    expect(
      control(form.render(), "Field", manufacturingLabel).props.value,
    ).toBe("0");
    expect(text(form.render())).toContain("المكونات محفوظة في هذه الدفعة");
    expect(text(form.render())).not.toContain("منتج متغير");
    button(
      form.render(),
      "مراجعة واعتماد أحدث إصدار فني لهذه الدفعة",
    ).props.onPress();
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.components).toEqual(legacy);
    expect(current.data.components).toEqual(legacy);
    expect(master.data.technicalProfile.components[0].grams).toBe(800);
  });

  it("reuses weights, rates and manufacturing from the batch start snapshot, not the order percentages", () => {
    const form = batchForm(
      batch({
        technicalProductVersion: 7,
        technicalProfile: {
          components: [
            { name: "قطن ممشط", grams: 30, unitPricePerKg: 20 },
            { name: "نايلون", grams: 10, unitPricePerKg: 40 },
          ],
          manufacturingCostPerPair: 0.5,
        },
      }),
    );
    expect(
      control(form.render(), "Field", "وزن المكون بالجرام").props.value,
    ).toBe("30");
    expect(control(form.render(), "Field", priceLabel).props.value).toBe("20");
    expect(
      control(form.render(), "Field", manufacturingLabel).props.value,
    ).toBe("0.5");
    const output = text(form.render());
    expect(output).toContain("أُعيد استخدام الملف الفني المحفوظ");
    expect(output).toContain("إصدار المنتج الفني: 7");
    expect(output).toContain("النسبة المطلوبة: 75%");
    expect(output).toContain("النسبة الفعلية: 75.00%");
    expect(output).toContain("وزن الزوج الآلي: 40.000 جم");
    expect(output).toContain("تكلفة خيوط الزوج: 1.0000 ر.س");
    expect(output).toContain("إجمالي تكلفة الزوج: 1.5000 ر.س");
  });

  it("preserves ambiguous legacy profile names and appends exact missing requested types without remapping their weights", () => {
    const legacy = ["مطاط", "إسباندكس", "نايلون", "قطن", "بامبو", "إسبان"].map(
      (name) => ({ name, grams: 2, unitPricePerKg: 20 }),
    );
    const form = batchForm(
      batch({
        yarnComposition: [
          { name: "اسباندكس 70/40", percentage: 60 },
          { name: "قطن ممشط", percentage: 40 },
        ],
        technicalProfile: { components: legacy },
      }),
    );
    const weights = form
      .render()
      .filter(
        (element) =>
          element.type === "Field" &&
          element.props.label === "وزن المكون بالجرام",
      );
    expect(weights.map((element) => element.props.value)).toEqual([
      "2",
      "2",
      "2",
      "2",
      "2",
      "2",
      "",
      "",
    ]);
    expect(text(form.render())).toContain("إسباندكس");
    expect(text(form.render())).toContain("اسباندكس 70/40");
    expect(control(form.render(), "Field", priceLabel, 6).props.value).toBe("");
  });

  it("uses the exact seven current order types with blank weights and read-only requested percentages", () => {
    const yarnComposition = composition.ORDER_YARN_TYPES.map((name, index) => ({
      name,
      percentage: index === 0 ? 40 : 10,
    }));
    const form = batchForm(
      batch({ yarnComposition, productSnapshot: { yarnComposition } }),
    );
    const output = form.render();
    expect(
      output.filter(
        (element) =>
          element.type === "Field" &&
          element.props.label === "وزن المكون بالجرام",
      ),
    ).toHaveLength(7);
    expect(
      output
        .filter(
          (element) =>
            element.type === "Field" &&
            element.props.label === "وزن المكون بالجرام",
        )
        .every((element) => element.props.value === ""),
    ).toBe(true);
    for (const name of composition.ORDER_YARN_TYPES)
      expect(text(output)).toContain(name);
    expect(text(output)).toContain("وزن الزوج الآلي: غير مسجل");
    expect(text(output)).toContain("تكلفة خيوط الزوج: غير محسوب");
    expect(
      output.some(
        (element) =>
          element.type === "Field" && /النسبة/.test(element.props.label),
      ),
    ).toBe(false);
  });

  it("shows actual percent independently from requested percent and submits optional null costs rather than fake zero", async () => {
    const form = batchForm(batch());
    form.change("Field", "وزن المكون بالجرام", "10", 0);
    form.change("Field", "وزن المكون بالجرام", "30", 1);
    expect(text(form.render())).toContain("النسبة المطلوبة: 75%");
    expect(text(form.render())).toContain("النسبة الفعلية: 25.00%");
    expect(text(form.render())).toContain("تكلفة خيوط الزوج: غير محسوب");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.finishAndSend",
      id: "batch-1",
      version: 3,
      data: {
        components: [
          { name: "قطن ممشط", grams: 10, unitPricePerKg: null },
          { name: "نايلون", grams: 30, unitPricePerKg: null },
        ],
        manufacturingCostPerPair: null,
        yarnUsedGrams: 480,
      },
    });
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty(
      "pairWeightGrams",
    );
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty(
      "yarnCostPerPair",
    );
    expect(notices(form.render())).toContain("نتائج الملف الفني تلقائيًا");
  });

  it("requires prices only for positive-weight rows, leaves total unknown until explicit manufacturing, and accepts explicit zero", async () => {
    const form = batchForm(
      batch({
        yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
        components: [
          { name: "قطن ممشط", grams: 30, unitPricePerKg: 20 },
          { name: "نايلون", grams: 0, unitPricePerKg: null },
        ],
      }),
    );
    expect(text(form.render())).toContain("تكلفة خيوط الزوج: 0.6000 ر.س");
    expect(text(form.render())).toContain("إجمالي تكلفة الزوج: غير محسوب");
    form.change("Field", manufacturingLabel, "0");
    expect(text(form.render())).toContain("إجمالي تكلفة الزوج: 0.6000 ر.س");
    form.change("Field", priceLabel, "0");
    expect(text(form.render())).toContain("تكلفة خيوط الزوج: 0.0000 ر.س");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run.mock.calls[0][0].data.manufacturingCostPerPair).toBe(0);
    expect(form.run.mock.calls[0][0].data.components[0].unitPricePerKg).toBe(0);
  });

  it("keeps explicit manufacturing zero from server costing even when the zero-weight profile is absent", async () => {
    const form = batchForm(
      batch({
        components: [{ name: "قطن ممشط", grams: 0, unitPricePerKg: null }],
        costing: {
          manufacturingCostPerPair: 0,
          yarnCostPerPair: null,
          totalCostPerPair: null,
        },
      }),
    );
    expect(
      control(form.render(), "Field", manufacturingLabel).props.value,
    ).toBe("0");
    expect(text(form.render())).toContain("تكلفة تصنيع الزوج: 0.0000 ر.س");
    expect(text(form.render())).toContain("إجمالي تكلفة الزوج: غير محسوب");
    form.change("Signature", undefined, "signed");
    await form.save();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("يلزم وزن موجب");
  });

  it("does not calculate partially priced positive rows and keeps all-zero weight unregistered", () => {
    const form = batchForm(
      batch({
        components: [
          { name: "قطن ممشط", grams: 10, unitPricePerKg: 20 },
          { name: "نايلون", grams: 10, unitPricePerKg: null },
        ],
        manufacturingCostPerPair: 1,
      }),
    );
    expect(text(form.render())).toContain("تكلفة خيوط الزوج: غير محسوب");
    expect(text(form.render())).toContain("إجمالي تكلفة الزوج: غير محسوب");
    form.change("Field", "وزن المكون بالجرام", "0", 0);
    form.change("Field", "وزن المكون بالجرام", "0", 1);
    expect(text(form.render())).toContain("وزن الزوج الآلي: غير مسجل");
    expect(text(form.render())).toContain("النسبة الفعلية: غير محسوبة");
  });

  it.each([
    [priceLabel, "-1"],
    [priceLabel, "invalid"],
    [manufacturingLabel, "-1"],
    [manufacturingLabel, "invalid"],
  ])(
    "retains signature and blocks an explicitly invalid optional cost %s=%s",
    async (label, value) => {
      const form = batchForm(
        batch({
          components: [
            { name: "قطن ممشط", grams: 10 },
            { name: "نايلون", grams: 1 },
          ],
        }),
      );
      form.change("Field", label, value);
      form.change("Signature", undefined, "signed");
      await form.save();
      expect(form.run).not.toHaveBeenCalled();
      expect(notices(form.render())).toContain("رقمًا غير سالب");
      expect(
        form.render().some((element) => element.type === "Signature"),
      ).toBe(false);
    },
  );

  it("shows saved weights, requested/actual percentages and prices in finished details without editable cost fields", () => {
    const form = batchForm(
      batch(
        {
          components: [
            { name: "قطن ممشط", grams: 10, unitPricePerKg: 30 },
            { name: "نايلون", grams: 30, unitPricePerKg: 20 },
          ],
          manufacturingCostPerPair: 0.5,
        },
        "finished",
      ),
    );
    const output = text(form.render());
    expect(output).toContain("الوزن الفعلي: 10 جم · النسبة الفعلية: 25.00%");
    expect(output).toContain("النسبة المطلوبة: 75%");
    expect(output).toContain("إجمالي تكلفة الزوج: 1.4000 ر.س");
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Field" && element.props.label === priceLabel,
        ),
    ).toBe(false);
    expect(
      button(form.render(), "تعديل الكميات والمكونات قبل الإرسال").props
        .disabled,
    ).toBe(false);
  });
});

describe("production batch start receipt and order identity actual UI", () => {
  function startForm(records: OpRecord[], initialOrderId = "order-1") {
    const ui = harness({ orderId: initialOrderId });
    const run = vi.fn(async (command: OpCommand) => ({
      records: command.data.machineIds.map((machineId: string) =>
        batch({
          machineId,
          shiftId: command.data.shiftId,
          orderId: command.data.products[0].orderId,
          productionAllocationVersion: 1,
          plannedPairs: command.data.machineAllocations.find(
            (row: any) => row.machineId === machineId,
          ).plannedPairs,
        }),
      ),
    }));
    const directory = [
      record({
        id: "machine-1",
        kind: "machine",
        status: "active",
        data: { name: "M1" },
      }),
      record({
        id: "shift-1",
        kind: "shift",
        status: "active",
        data: { name: "صباحية" },
      }),
    ];
    const props = {
      snapshot: snapshot([...records, ...directory]),
      initialOrderId,
      run,
      busy: false,
    };
    const render = () => ui.render(ui.load("batches").BatchStart, props);
    const change = (type: string, label: string | undefined, value: any) => {
      control(render(), type, label).props.onChange(value);
    };
    return { ui, run, props, render, change };
  }
  it("offers only the current received dispatch while accepting version changes caused by stock progress", () => {
    const valid = record();
    const stale = record({
      id: "stale",
      data: { ...valid.data, sendCount: 2, receivedSendCount: 1 },
    });
    const missing = record({
      id: "missing",
      data: { ...valid.data, receivedAt: undefined },
    });
    const noReceiver = record({
      id: "no-receiver",
      data: { ...valid.data, receivedBy: undefined },
    });
    const draft = record({ id: "draft", status: "draft" });
    const form = startForm([valid, stale, missing, noReceiver, draft]);
    const options = control(form.render(), "Select", "أمر الإنتاج").props
      .options;
    expect(options.map((option: any) => option.value)).toEqual(["", "order-1"]);
    expect(
      button(form.render(), "بدء المنتجات المحددة الآن").props.disabled,
    ).toBe(false);
  });
  it("explains an unreceived initial order even with no eligible choices, offers receipt navigation and cannot free-create", async () => {
    const unreceived = record({ data: { ...record().data, receivedAt: null } });
    const form = startForm([unreceived]);
    expect(notices(form.render())).toContain("PO-001 لم يُستلم لإرساله الحالي");
    expect(notices(form.render())).toContain("استلم الأمر أولًا، أو اختر خطة إنتاج معتمدة مستقلة");
    expect(
      button(form.render(), "بدء المنتجات المحددة الآن").props.disabled,
    ).toBe(true);
    button(form.render(), "فتح أوامر الإنتاج للاستلام").props.onPress();
    expect(form.ui.push).toHaveBeenCalledWith("/operations/orders");
    form
      .render()
      .find(
        (element) => element.props.accessibilityLabel === "اختيار الماكينة M1",
      )!
      .props.onPress();
    form.change("Select", "الوردية", "shift-1");
    button(form.render(), "بدء المنتجات المحددة الآن").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("اختر مصدر إنتاج مخولًا: أمرًا معتمدًا ومستلمًا أو خطة إنتاج معتمدة مكتملة للنسخة الحالية");
  });
  it("starts from selected order identity, keeps optional yarn and delegates product/profile snapshots to the server", async () => {
    const order = record({
      data: { ...record().data, productSnapshot: { name: "لقطة قديمة" } },
    });
    const form = startForm([order]);
    form
      .render()
      .find(
        (element) => element.props.accessibilityLabel === "اختيار الماكينة M1",
      )!
      .props.onPress();
    form.change("Select", "الوردية", "shift-1");
    button(form.render(), "بدء المنتجات المحددة الآن").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(form.run).not.toHaveBeenCalled();
    form.change("Signature", undefined, "signed");
    button(form.render(), "تأكيد بدء المكائن بالحصص المحددة").props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.startGroup",
      data: {
        products: [{ orderId: order.id }],
        machineIds: ["machine-1"],
        shiftId: "shift-1",
      },
    });
    expect(form.run.mock.calls[0][0].data.yarnRequestId).toBeUndefined();
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty(
      "productSnapshot",
    );
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty(
      "technicalProfile",
    );
  });
  it("selects one received order without adding or freely defining another product and preserves attachments", () => {
    const form = startForm([record()]);
    expect(
      form
        .render()
        .filter(
          (element) =>
            element.type === "Select" && element.props.label === "أمر الإنتاج",
        ),
    ).toHaveLength(1);
    expect(
      form
        .render()
        .some((element) => element.props.title === "إضافة منتج للتشغيل نفسه"),
    ).toBe(false);
    expect(
      form.render().some((element) => element.type === "Attachments"),
    ).toBe(true);
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Field" &&
            ["اسم المنتج", "المقاس", "اسم اللون"].includes(element.props.label),
        ),
    ).toBe(false);
  });
});
