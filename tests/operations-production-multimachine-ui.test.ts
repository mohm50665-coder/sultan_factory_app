import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import { operationDepartment } from "../shared/operations-engine";
import * as composition from "../shared/operations-order-composition";
import * as receipt from "../shared/operations-order-receipt";
import * as tracking from "../shared/operations-order-tracking";
import * as input from "../shared/operations-order-input";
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
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const now = "2026-12-19T07:00:00.000Z";
const admin: OpActor = {
  id: 2,
  name: "مدير الإنتاج",
  role: "admin",
  isActive: 1,
};
const make = (
  id: string,
  kind: OpRecord["kind"],
  data: Record<string, any>,
  status = "active",
): OpRecord => ({
  id,
  kind,
  data,
  status,
  reference: id,
  version: 3,
  ownerId: 2,
  assigneeId: 2,
  createdAt: now,
  updatedAt: now,
});
const order = (id = "order-1", name = "منتج اختبار") =>
  make(
    id,
    "production_order",
    {
      name,
      size: "M",
      color: "أبيض",
      type: "رياضي",
      pairs: 120,
      sendCount: 1,
      receivedAt: now,
      receivedBy: 2,
      receivedSendCount: 1,
      receivedVersion: 3,
    },
    "sent",
  );
const machine = (name: string) => make(`machine-${name}`, "machine", { name });
const shift = make("shift-1", "shift", { name: "صباحية" });
const running = (data: Record<string, any> = {}, status = "running") =>
  make(
    "batch-1",
    "batch",
    {
      ...order().data,
      orderId: "order-1",
      machineId: "machine-RS2",
      shiftId: shift.id,
      barcode: "UNCHANGED",
      firstPairs: 12,
      secondPairs: 0,
      needles: 0,
      needlesUsed: 0,
      image: "private/operations/2/actual-product.png",
      attachments: [],
      wasteGrams: 6,
      components: [{ name: "قطن ممشط", grams: 10, unitPricePerKg: null }],
      ...data,
    },
    status,
  );
const snapshot = (records: OpRecord[]): OpSnapshot => ({
  revision: 1,
  records,
  events: [],
  movements: [],
  permissions: ["production", "orders"],
  serverTime: now,
  staff: [
    { id: 8, name: "أحمد روسو", role: "user", department: "الروسو" },
    { id: 9, name: "علي روسو", role: "user", department: "الروسو" },
    { id: 10, name: "موظف القلب", role: "user", department: "القلب" },
  ],
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
type Elements = React.ReactElement<any>[];

// Only native controls, transport, and auth are inert. The real components, action hook,
// sorting, receipt, permissions, cost calculations and yarn calculations execute unchanged.
function harness(actor: OpActor = admin) {
  const cache: Record<string, any> = {};
  const hooks = new Map<string, any[]>();
  let active: any[] = [],
    cursor = 0;
  const react = {
    ...React,
    useState: (initial: any) => {
      const states = active,
        index = cursor++;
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
      if (!(index in active)) active[index] = { current: initial };
      return active[index];
    },
    useEffect: () => undefined,
  };
  const controls = Object.fromEntries(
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
      useLocalSearchParams: () => ({}),
      useRouter: () => ({ push: vi.fn() }),
    },
    "../../shared/operations-model": model,
    "../../shared/operations-engine": { operationDepartment },
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-receipt": receipt,
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-input": input,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-machines": machines,
    "../../shared/operations-products": products,
    "../../shared/operations-production-calculations": calculations,
    "../../shared/operations-order-quantity": orderQuantity,
    "../../shared/operations-yarn-custody": custody,
    "../../shared/operations-order-media": orderMedia,
    "../../shared/operations-production-allocation": allocation,
    "../../shared/operations-production-source": productionSource,
    "../../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "../../lib/operations-client": { openOperationsFile: vi.fn() },
    "../operations-ui": { ...controls, printRecords: vi.fn() },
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
    runInNewContext(
      code +
        (name === "batches"
          ? "\nexports.BatchStart=BatchStart; exports.BatchCard=BatchCard; exports.MachineCompletion=MachineCompletion;"
          : ""),
      {
        exports,
        crypto: { randomUUID: () => "multi-machine-ui-key" },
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
          throw new Error(`Unmapped actual UI dependency: ${dependency}`);
        },
      },
    );
    return exports;
  }
  function render(component: any, props: any): Elements {
    const elements: Elements = [];
    const visit = (node: React.ReactNode, path: string) =>
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const element = child as React.ReactElement<any>;
        const childPath = `${path}/${element.key ?? index}`;
        if (typeof element.type === "function") {
          active = hooks.get(childPath) ?? [];
          hooks.set(childPath, active);
          cursor = 0;
          visit((element.type as any)(element.props), `${childPath}/component`);
        } else {
          elements.push(element);
          visit(element.props.children, childPath);
        }
      });
    visit(React.createElement(component, props), "root");
    return elements;
  }
  return { load, render };
}
const control = (
  elements: Elements,
  type: string,
  label?: string,
  index = 0,
) => {
  const found = elements.filter(
    (element) =>
      element.type === type && (!label || element.props.label === label),
  )[index];
  expect(found, `${type}: ${label ?? ""}`).toBeDefined();
  return found!;
};
const button = (elements: Elements, title: string) => {
  const found = elements.find(
    (element) => element.type === "Button" && element.props.title === title,
  );
  expect(found, title).toBeDefined();
  return found!;
};
const checkbox = (elements: Elements, name: string) => {
  const found = elements.find(
    (element) =>
      element.props.accessibilityRole === "checkbox" &&
      element.props.accessibilityLabel === `اختيار الماكينة ${name}`,
  );
  expect(found, name).toBeDefined();
  return found!;
};
const flatten = (value: React.ReactNode): string =>
  React.Children.toArray(value)
    .map((child) =>
      React.isValidElement<any>(child)
        ? flatten((child as React.ReactElement<any>).props.children)
        : String(child),
    )
    .join("");
const text = (elements: Elements) =>
  elements
    .filter((element) => element.type === "Text")
    .map((element) => flatten(element.props.children))
    .join("\n");
const notices = (elements: Elements) =>
  elements
    .filter((element) => element.type === "Notice")
    .map((element) => element.props.text)
    .join("\n");
function startForm(extra: OpRecord[] = [], actor = admin) {
  const ui = harness(actor);
  const run = vi.fn(async (command: OpCommand): Promise<any> => {
    const records = command.data.machineIds.flatMap((machineId: string) =>
      command.data.products.map((product: any) =>
        make(
          `${machineId}:${product.orderId}`,
          "batch",
          {
            ...product,
            machineId,
            shiftId: command.data.shiftId,
            productionAllocationVersion: 1,
            plannedPairs: command.data.machineAllocations.find(
              (row: any) => row.machineId === machineId,
            ).plannedPairs,
          },
          "running",
        ),
      ),
    );
    return { record: records[0], records };
  });
  const props = {
    snapshot: snapshot([
      order(),
      machine("RS10"),
      machine("RB1"),
      machine("RS2"),
      shift,
      ...extra,
    ]),
    initialOrderId: "order-1",
    run,
    busy: false,
  };
  const render = () => ui.render(ui.load("batches").BatchStart, props);
  const change = (
    type: string,
    label: string | undefined,
    value: any,
    index = 0,
  ) => {
    if (type === "Quantity")
      return control(
        render(),
        "Field",
        "زوج",
        label === "النخب الثاني" ? 1 : 0,
      ).props.onChange(String(value));
    return control(render(), type, label, index).props.onChange(value);
  };
  const select = (...names: string[]) =>
    names.forEach((name) => checkbox(render(), name).props.onPress());
  const review = async () => {
    button(render(), "بدء المنتجات المحددة الآن").props.onPress();
    await tick();
  };
  const submit = async () => {
    const title = render().some(
      (element) => element.props.title === "تأكيد بدء المكائن بالحصص المحددة",
    )
      ? "تأكيد بدء المكائن بالحصص المحددة"
      : "بدء المنتجات المحددة الآن";
    button(render(), title).props.onPress();
    await tick();
  };
  const ready = async () => {
    select("RS2", "RS10", "RB1");
    change("Select", "الوردية", shift.id);
    ["RS2", "RS10", "RB1"].forEach((name) =>
      change("Field", `حصة الماكينة ${name} (زوج)`, "40"),
    );
    await review();
    if (render().some((element) => element.type === "Signature"))
      change("Signature", undefined, "signed");
  };
  return { ui, run, props, render, change, select, review, submit, ready };
}
function finishForm(current = running(), extra: OpRecord[] = []) {
  const ui = harness();
  const run = vi.fn(async (command: OpCommand): Promise<any> => {
    const canonical = calculations.calculateProductionYarnUsage(
      command.data.firstPairs,
      command.data.secondPairs,
      command.data.components,
      command.data.wasteGrams,
    );
    const saved = {
      ...current,
      status: command.action === "batch.finish" ? "finished" : "sent",
      version: current.version + 1,
      data: {
        ...current.data,
        ...command.data,
        yarnUsedGrams:
          command.action === "batch.send"
            ? current.data.yarnUsedGrams
            : canonical.yarnUsedGrams,
      },
    };
    const stage = make(
      "stage-rosso",
      "stage",
      {
        stage: "rosso",
        batchId: current.id,
        firstPairs: command.data.firstPairs,
        secondPairs: command.data.secondPairs,
      },
      "pending",
    );
    stage.assigneeId = Number(command.data.receiverId);
    return {
      record: saved,
      records: [saved, stage],
      snapshot: snapshot([saved, stage]),
    };
  });
  const props = {
    record: current,
    snapshot: snapshot([current, order(), ...extra]),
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
    if (type === "Quantity")
      return control(
        render(),
        "Field",
        "زوج",
        label === "النخب الثاني" ? 1 : 0,
      ).props.onChange(String(value));
    return control(render(), type, label, index).props.onChange(value);
  };
  const open = async () => {
    button(render(), "حفظ الكميات وإنهاء التشغيل الآن").props.onPress();
    await tick();
  };
  const confirm = async () => {
    button(render(), "تأكيد إنهاء التشغيل والتحويل إلى الروسو").props.onPress();
    await tick();
  };
  const sign = () => change("Signature", undefined, "signed");
  return { ui, run, props, render, change, open, confirm, sign };
}

describe("registered machine helper and multi-machine actual UI", () => {
  it("exports exactly 28 immutable approved names, numeric families, custom stable sort, without mutating input", () => {
    expect(machines.APPROVED_MACHINE_NAMES).toHaveLength(28);
    expect(Object.isFrozen(machines.APPROVED_MACHINE_NAMES)).toBe(true);
    expect(machines.APPROVED_MACHINE_NAMES).toEqual([
      ...[...Array(11)].map((_, i) => `RS${i + 1}`),
      ...[...Array(9)].map((_, i) => `RB${i + 1}`),
      ...[...Array(6)].map((_, i) => `NS${i + 1}`),
      "LT1",
      "LT2",
    ]);
    const rows = [
      machine("خاص10"),
      machine("LT2"),
      machine("NS6"),
      machine("RB9"),
      machine("RS10"),
      machine("RS2"),
      machine("خاص2"),
      machine("خاص2"),
    ];
    const original = [...rows];
    const sorted = machines.sortMachines(rows);
    expect(sorted.map((record) => record.data.name)).toEqual([
      "RS2",
      "RS10",
      "RB9",
      "NS6",
      "LT2",
      "خاص2",
      "خاص2",
      "خاص10",
    ]);
    expect(sorted[5]).toBe(rows[6]);
    expect(sorted[6]).toBe(rows[7]);
    expect(rows).toEqual(original);
  });
  it("renders registered-only horizontal wrapped RTL checkboxes with LTR codes and starts one order on all three machines in one API call", async () => {
    const form = startForm([order("order-2", "منتج ثان")]);
    expect(
      form
        .render()
        .filter((element) => element.props.accessibilityRole === "checkbox")
        .map((element) => element.props.accessibilityLabel),
    ).toEqual([
      "اختيار الماكينة RS2",
      "اختيار الماكينة RS10",
      "اختيار الماكينة RB1",
    ]);
    const grid = form
      .render()
      .find(
        (element) =>
          element.props.accessibilityLabel ===
          "المكائن المسجلة للاختيار المتعدد",
      )!;
    expect(grid.props.style).toMatchObject({
      direction: "rtl",
      flexDirection: "row",
      flexWrap: "wrap",
    });
    expect(
      form
        .render()
        .some(
          (element) =>
            element.type === "Select" && element.props.label === "الماكينة",
        ),
    ).toBe(false);
    expect(
      checkbox(form.render(), "RS2").props.children[1].props.style[1]
        .writingDirection,
    ).toBe("ltr");
    expect(checkbox(form.render(), "RS2").props["aria-checked"]).toBe(false);
    expect(checkbox(form.render(), "RS2").props["aria-disabled"]).toBe(false);
    await form.ready();
    expect(checkbox(form.render(), "RS2").props["aria-checked"]).toBe(true);
    expect(
      form
        .render()
        .some((element) => element.props.title === "إضافة منتج للتشغيل نفسه"),
    ).toBe(false);
    expect(
      form
        .render()
        .filter(
          (element) =>
            element.type === "Select" && element.props.label === "أمر الإنتاج",
        ),
    ).toHaveLength(1);
    form.change("Select", "أمر الإنتاج", "order-2");
    ["RS2", "RS10", "RB1"].forEach((name) =>
      form.change("Field", `حصة الماكينة ${name} (زوج)`, "40"),
    );
    await form.review();
    form.change("Signature", undefined, "signed-last");
    const before = form.render();
    expect(
      before.findIndex((element) => element.type === "Signature"),
    ).toBeGreaterThan(
      before.findIndex((element) => element.type === "Attachments"),
    );
    expect(
      before.findIndex(
        (element) =>
          element.type === "Button" &&
          element.props.title === "تأكيد بدء المكائن بالحصص المحددة",
      ),
    ).toBeGreaterThan(
      before.findIndex((element) => element.type === "Signature"),
    );
    expect(text(before)).toContain("RS2: منتجات مسجلة");
    expect(text(before)).toContain("RS10: منتجات مسجلة");
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.startGroup",
      data: {
        machineIds: ["machine-RS2", "machine-RS10", "machine-RB1"],
        shiftId: shift.id,
        products: [{ orderId: "order-2" }],
        signature: "signed-last",
        attachments: [],
      },
    });
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("pairs");
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
    expect(control(form.render(), "Select", "أمر الإنتاج").props.value).toBe(
      "",
    );
  });
  it("allows one order across three machines without multiplying the requested quantity", async () => {
    const form = startForm();
    await form.ready();
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.products).toEqual([
      { orderId: "order-1" },
    ]);
    expect(text(form.render())).toContain("لا تتضاعف كمية أمر الإنتاج");
  });
  it("validates all selected machine variant caps before signature or API and never silently removes a product", async () => {
    const active = Array.from({ length: 5 }, (_, i) =>
      make(
        `active-${i}`,
        "batch",
        {
          machineId: "machine-RS10",
          shiftId: shift.id,
          startedAt: now,
          name: `منتج ${i}`,
          size: "M",
          color: "أبيض",
          type: "رياضي",
        },
        "sent",
      ),
    );
    const form = startForm(active);
    await form.ready();
    await form.submit();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain(
      "الحد خمسة أنواع منتجات على الماكينة RS10",
    );
    expect(control(form.render(), "Select", "أمر الإنتاج").props.value).toBe(
      "order-1",
    );
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
    const other = startForm();
    expect(
      other
        .render()
        .filter(
          (element) =>
            element.type === "Select" && element.props.label === "أمر الإنتاج",
        ),
    ).toHaveLength(1);
    expect(
      other
        .render()
        .some((element) => element.props.title === "إضافة منتج للتشغيل نفسه"),
    ).toBe(false);
  });
  it.each([undefined, {}, { record: running() }, { records: [running()] }])(
    "retains all fields and signature on incomplete group response %j",
    async (response) => {
      const form = startForm();
      await form.ready();
      form.run.mockImplementation(async () => response);
      await form.submit();
      expect(form.run).toHaveBeenCalledOnce();
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      expect(control(form.render(), "Select", "أمر الإنتاج").props.value).toBe(
        "order-1",
      );
      expect(
        checkbox(form.render(), "RS10").props.accessibilityState.checked,
      ).toBe(true);
      expect(notices(form.render())).toMatch(/غير مكتمل|تعذر تأكيد/);
    },
  );
  it("retains inputs on a thrown group failure and locks rapid double presses through actual useAction", async () => {
    const form = startForm();
    await form.ready();
    let release!: () => void;
    form.run.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new Error("تعذر البدء الذري");
    });
    const press = button(form.render(), "تأكيد بدء المكائن بالحصص المحددة")
      .props.onPress;
    press();
    press();
    expect(form.run).toHaveBeenCalledOnce();
    release();
    await tick();
    expect(notices(form.render())).toContain("تعذر البدء الذري");
    expect(control(form.render(), "Signature").props.value).toBe("signed");
  });
  it("offers raw-only v2 requests only after an acknowledged response and retains legacy received-grams eligibility", async () => {
    const request = (id: string, data: Record<string, any>) =>
      make(
        id,
        "yarn_request",
        { productionOrderId: "order-1", ...data },
        "partial",
      );
    const form = startForm([
      request("raw-received", {
        materialsWorkflowVersion: 2,
        receivedResponseCount: 1,
        receiveSignature: "ack",
        receivedGrams: 0,
        materials: [{ receivedQuantity: 3 }],
      }),
      request("raw-no-ack", {
        materialsWorkflowVersion: 2,
        receivedResponseCount: 1,
        receivedGrams: 10,
      }),
      request("raw-no-round", {
        materialsWorkflowVersion: 2,
        receivedResponseCount: 0,
        receiveSignature: "ack",
        receivedGrams: 10,
      }),
      request("legacy-received", { receivedGrams: 1 }),
      request("legacy-empty", { receivedGrams: 0 }),
      request("other-order", {
        receivedGrams: 10,
        productionOrderId: "order-2",
      }),
    ]);
    expect(
      control(
        form.render(),
        "Select",
        "عهدة خيوط مستلمة مرتبطة",
      ).props.options.map((option: any) => option.value),
    ).toEqual(["", "raw-received", "legacy-received"]);
    await form.ready();
    form.change("Select", "عهدة خيوط مستلمة مرتبطة", "raw-received");
    await form.review();
    form.change("Signature", undefined, "signed");
    await form.submit();
    expect(form.run.mock.calls[0][0].data.products[0]).toEqual({
      orderId: "order-1",
      yarnRequestId: "raw-received",
    });
  });
  it("reviews missing approved names before an explicit sync and never writes on view", async () => {
    const initial = machines.APPROVED_MACHINE_NAMES.filter(
      (name) => !["NS2", "NS3", "NS4", "NS5", "NS6"].includes(name),
    ).map(machine);
    const added = ["NS2", "NS3", "NS4", "NS5", "NS6"].map(machine);
    const ui = harness(),
      props = {
        snapshot: snapshot(initial),
        busy: false,
        run: vi.fn(async (_command: OpCommand) => ({
          record: added[0],
          records: added,
          snapshot: snapshot([...initial, ...added]),
        })),
      };
    const render = () => ui.render(ui.load("batches").MachineCompletion, props);
    render();
    expect(props.run).not.toHaveBeenCalled();
    button(render(), "استكمال قائمة المكائن المعتمدة").props.onPress();
    expect(props.run).not.toHaveBeenCalled();
    expect(notices(render())).toContain(
      "مراجعة قبل الإضافة: NS2، NS3، NS4، NS5، NS6",
    );
    button(render(), "تأكيد استكمال قائمة المكائن المعتمدة").props.onPress();
    await tick();
    expect(props.run).toHaveBeenCalledOnce();
    expect(props.run.mock.calls[0][0]).toMatchObject({
      action: "machine.syncApproved",
      data: {},
    });
  });
  it("keeps machine completion review on a truthy incomplete response and accepts an explicit historical-name skip", async () => {
    const ui = harness(),
      existing = machine("RS1");
    const run = vi.fn(async (_command: OpCommand): Promise<any> => ({}));
    const props = { snapshot: snapshot([existing]), run, busy: false };
    const render = () => ui.render(ui.load("batches").MachineCompletion, props);
    button(render(), "استكمال قائمة المكائن المعتمدة").props.onPress();
    button(render(), "تأكيد استكمال قائمة المكائن المعتمدة").props.onPress();
    await tick();
    expect(notices(render())).toContain("رد استكمال المكائن غير مكتمل");
    button(render(), "تأكيد استكمال قائمة المكائن المعتمدة");
    run.mockImplementation(async () => ({
      record: existing,
      records: [],
      snapshot: snapshot([existing]),
    }));
    button(render(), "تأكيد استكمال قائمة المكائن المعتمدة").props.onPress();
    await tick();
    expect(
      render().some(
        (element) =>
          element.props.title === "تأكيد استكمال قائمة المكائن المعتمدة",
      ),
    ).toBe(false);
  });
  it.each([
    { ...admin, role: "user", department: "الإنتاج" },
    { ...admin, role: "manager", department: "المستودعات" },
    { ...admin, isActive: 0 },
  ])("does not offer sync to an unqualified actor %j", (actor) => {
    const ui = harness(actor),
      run = vi.fn();
    const output = ui.render(ui.load("batches").MachineCompletion, {
      snapshot: snapshot([machine("RS1")]),
      run,
      busy: false,
    });
    expect(output.some((element) => element.type === "Button")).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("actual automatic production consumption and quantity-first display", () => {
  it("uses both grades, actual component weights plus waste, rounds six decimals, and never uses order grams", () => {
    expect(
      calculations.calculateProductionYarnUsage(10, 2, [{ grams: 10 }], 6),
    ).toEqual({
      pairWeightGrams: 10,
      productWeightGrams: 120,
      yarnUsedGrams: 126,
      wastePercent: 4.761905,
    });
    expect(
      calculations.calculateProductionYarnUsage(1, 0, [{ grams: NaN }], 6)
        .wastePercent,
    ).toBeNull();
    expect(
      calculations.calculateProductionYarnUsage(1, 0, [{ grams: 0 }], 0)
        .yarnUsedGrams,
    ).toBeNull();
    expect(
      calculations.calculateProductionYarnUsage(1, 0, [{ grams: 1 }], NaN)
        .wastePercent,
    ).toBeNull();
  });
  it("places first then second grade and damaged needles before lengthy components, updates usage live and has no manual consumption field", () => {
    const form = finishForm(),
      output = form.render();
    expect(
      output
        .filter(
          (element) =>
            element.type === "View" &&
            ["النخب الأول", "النخب الثاني"].includes(
              element.props.accessibilityLabel,
            ),
        )
        .map((element) => element.props.accessibilityLabel),
    ).toEqual(["النخب الأول", "النخب الثاني"]);
    expect(
      output.findIndex(
        (element) => element.props.accessibilityLabel === "النخب الأول",
      ),
    ).toBeLessThan(
      output.findIndex(
        (element) =>
          element.type === "Field" &&
          element.props.label === "وزن المكون بالجرام",
      ),
    );
    control(output, "Field", "إبر تالفة أثناء الإنتاج");
    expect(
      output.some(
        (element) =>
          element.type === "Field" &&
          /الخيوط المستخدمة/.test(element.props.label),
      ),
    ).toBe(false);
    expect(text(output)).toContain(
      "الخيوط المستخدمة بالجرام — محسوبة آليًا: 126",
    );
    expect(text(output)).toContain("4.76%");
    form.change("Quantity", "النخب الثاني", 2);
    expect(text(form.render())).toContain("محسوبة آليًا: 146");
    form.change("Field", "وزن المكون بالجرام", "20");
    expect(text(form.render())).toContain("محسوبة آليًا: 286");
  });
  it.each([
    [0, "#237451", "أقل من الحد 5%"],
    [4.99, "#237451", "أقل من الحد 5%"],
    [5, "#946200", "عند الحد 5%"],
    [5.01, "#AA3434", "يتجاوز الحد 5%"],
  ])(
    "uses explicit threshold text and color for %s percent",
    (percent, color, label) => {
      const waste = (120 * Number(percent)) / (100 - Number(percent));
      const form = finishForm(running({ wasteGrams: waste }));
      const summary = form
        .render()
        .find(
          (element) =>
            element.type === "Text" &&
            flatten(element.props.children).includes("نسبة الهدر:"),
        )!;
      expect(flatten(summary.props.children)).toContain(label);
      expect(summary.props.style[1].color).toBe(color);
    },
  );
  it("keeps a missing denominator unknown and preserves historical consumption without rewriting or recalculation on view", () => {
    const form = finishForm(
      running({ components: [{ name: "قطن ممشط", grams: 0 }], wasteGrams: 0 }),
    );
    expect(text(form.render())).toContain("غير محسوب — لا مقام موجب مكتمل");
    expect(text(form.render())).not.toContain("0.00%");
    expect(form.run).not.toHaveBeenCalled();
    const historical = finishForm(
      running(
        { yarnUsedGrams: 777, wasteGrams: 9, wastePercentage: 1.158301 },
        "sent",
      ),
    );
    expect(text(historical.render())).toContain(
      "الخيوط المستخدمة المسجلة بالجرام: 777",
    );
    expect(text(historical.render())).toContain("كمية الهدر: 9 جم");
    expect(historical.run).not.toHaveBeenCalled();
  });
});

describe("actual finish review, atomic transfer and legacy compatibility", () => {
  it("first click only opens receiver review, receiver is required, signature is last, then sends one atomic command", async () => {
    const form = finishForm();
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(
      control(form.render(), "Select", "موظف الروسو المستلم").props.value,
    ).toBe("");
    await form.confirm();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("اختر موظف الروسو المستلم");
    const options = control(form.render(), "Select", "موظف الروسو المستلم")
      .props.options;
    expect(options.map((option: any) => option.label)).toEqual([
      "اختر موظف الروسو المستلم",
      "أحمد روسو",
      "علي روسو",
    ]);
    form.change("Select", "موظف الروسو المستلم", "8");
    await form.confirm();
    expect(notices(form.render())).toContain("التوقيع مطلوب");
    form.sign();
    const elements = form.render();
    expect(
      elements.findIndex((element) => element.type === "Signature"),
    ).toBeGreaterThan(
      elements.findIndex(
        (element) =>
          element.type === "Select" &&
          element.props.label === "موظف الروسو المستلم",
      ),
    );
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.finishAndSend",
      id: "batch-1",
      version: 3,
      data: {
        receiverId: 8,
        firstPairs: 12,
        secondPairs: 0,
        needles: 0,
        image: "private/operations/2/actual-product.png",
        attachments: [],
        wasteGrams: 6,
        yarnUsedGrams: 126,
        signature: "signed",
      },
    });
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("needlesUsed");
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
  });
  it("locks double confirmation clicks in the actual action hook", async () => {
    const form = finishForm();
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    let release!: () => void;
    form.run.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new Error("تعذر التحويل");
    });
    const press = button(
      form.render(),
      "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
    ).props.onPress;
    press();
    press();
    expect(form.run).toHaveBeenCalledOnce();
    release();
    await tick();
    expect(control(form.render(), "Signature").props.value).toBe("signed");
  });
  it("blocks v3 finish with missing actual weights before review or API", async () => {
    const form = finishForm(
      running({
        components: [{ name: "قطن ممشط", grams: 0, unitPricePerKg: null }],
        wasteGrams: 0,
      }),
    );
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("يلزم وزن موجب");
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
  });
  it.each([
    undefined,
    {},
    { record: running({}, "finished") },
    { record: { ...running({}, "sent"), version: 4 } },
  ])(
    "holds values and signature if atomic response is absent or lacks Rosso stage %j",
    async (response) => {
      const form = finishForm();
      await form.open();
      form.change("Select", "موظف الروسو المستلم", "8");
      form.sign();
      form.run.mockImplementation(async () => response);
      await form.confirm();
      expect(control(form.render(), "Signature").props.value).toBe("signed");
      expect(control(form.render(), "Field", "الهدر بالجرام").props.value).toBe(
        "6",
      );
      expect(
        control(form.render(), "Select", "موظف الروسو المستلم").props.value,
      ).toBe("8");
      expect(notices(form.render())).toMatch(/غير مكتمل|تعذر تأكيد/);
    },
  );
  it("rejects a sent-batch response with a Rosso stage assigned to a different receiver", async () => {
    const form = finishForm();
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    form.run.mockImplementation(async (command) => ({
      record: { ...running({ ...command.data }, "sent"), version: 4 },
      records: [
        {
          ...make(
            "wrong-stage",
            "stage",
            {
              stage: "rosso",
              batchId: "batch-1",
              firstPairs: 12,
              secondPairs: 0,
            },
            "pending",
          ),
          assigneeId: 9,
        },
      ],
    }));
    await form.confirm();
    expect(control(form.render(), "Signature").props.value).toBe("signed");
    expect(notices(form.render())).toContain("لم يؤكد الرد عهدة الروسو");
  });
  it("invalidates confirmation after a field edit and requires a fresh signature after receiver change", async () => {
    const form = finishForm();
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    const stale = button(
      form.render(),
      "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
    );
    form.change("Field", "الهدر بالجرام", "7");
    expect(
      form
        .render()
        .some(
          (element) =>
            element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
        ),
    ).toBe(false);
    expect(notices(form.render())).toContain("ألغيت صلاحية التأكيد السابق");
    expect(form.run).not.toHaveBeenCalled();
    form.change("Field", "الهدر بالجرام", "6");
    expect(
      form
        .render()
        .some(
          (element) =>
            element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
        ),
    ).toBe(false);
    await form.open();
    form.sign();
    form.change("Select", "موظف الروسو المستلم", "9");
    expect(control(form.render(), "Signature").props.value).toBe("");
    await form.confirm();
    expect(form.run).not.toHaveBeenCalled();
    expect(stale).toBeDefined();
  });
  it("blocks invalid quantities without opening review and preserves the draft reason", async () => {
    const form = finishForm();
    form.change("Field", "إبر تالفة أثناء الإنتاج", "-1");
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("أعداد صحيحة غير سالبة");
    expect(
      control(form.render(), "Field", "إبر تالفة أثناء الإنتاج").props.value,
    ).toBe("-1");
  });
  it("requires explicit latest technical version review and invalidates it if the master changes", async () => {
    const master = make("product-1", "product", {
      technicalProfile: { components: [{ name: "قطن ممشط", grams: 11 }] },
    });
    master.version = 8;
    const form = finishForm(
      running({ productId: master.id, technicalProductVersion: 7 }),
      [master],
    );
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("راجع واعتمد أحدث إصدار");
    button(
      form.render(),
      "مراجعة واعتماد أحدث إصدار فني لهذه الدفعة",
    ).props.onPress();
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    master.version = 9;
    expect(
      form
        .render()
        .some(
          (element) =>
            element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
        ),
    ).toBe(false);
    button(
      form.render(),
      "مراجعة واعتماد أحدث إصدار فني لهذه الدفعة",
    ).props.onPress();
    await form.open();
    form.sign();
    await form.confirm();
    expect(form.run.mock.calls[0][0].data.reviewedTechnicalProductVersion).toBe(
      9,
    );
  });
  it("retains explicit legacy finished edit-only batch.finish and separate send without deleting printing or barcode", async () => {
    const form = finishForm(
      running({ yarnUsedGrams: 777, wastePercentage: 1 }, "finished"),
    );
    expect(text(form.render())).toContain("UNCHANGED");
    button(form.render(), "طباعة التفاصيل");
    button(form.render(), "طباعة سجل الإجراءات");
    button(
      form.render(),
      "تعديل الكميات والمكونات قبل الإرسال",
    ).props.onPress();
    form.sign();
    button(form.render(), "حفظ تعديل الكميات والمكونات").props.onPress();
    await tick();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].action).toBe("batch.finish");
    expect(form.run.mock.calls[0][0].data.yarnUsedGrams).toBe(126);
    expect(form.run.mock.calls[0][0].data.yarnUsageCalculation).toBe(
      "production_components",
    );
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("receiverId");
    const legacy = finishForm(running({}, "finished"));
    legacy.change("Select", "موظف الروسو المستلم", "8");
    legacy.sign();
    button(legacy.render(), "إرسال الإنتاج إلى الروسو").props.onPress();
    await tick();
    expect(legacy.run.mock.calls[0][0].action).toBe("batch.send");
  });
});

describe("v3 execution fields and finish safeguards in the actual UI", () => {
  const actualImage = {
    key: "private/operations/2/new-actual.webp",
    mime: "image/webp",
    name: "الصورة الفعلية",
  };
  const request = (receivedGrams = 1000) =>
    make("custody-1", "yarn_request", {
      productionOrderId: "order-1",
      receivedGrams,
    });
  const fieldBox = (output: Elements, label: string) => {
    const found = output.find(
      (element) =>
        element.type === "View" && element.props.accessibilityLabel === label,
    );
    expect(found, label).toBeDefined();
    return found!;
  };
  it("renders exact read-only boxed identity and opens full details without writing", () => {
    const current = running({
      colorNumber: "00A7",
      startedAt: now,
      needlesUsed: 37,
    });
    const form = finishForm(current, [machine("RS2"), shift]);
    const output = form.render();
    for (const label of [
      "رقم أمر الإنتاج",
      "تاريخ أمر الإنتاج",
      "رقم الدفعة",
      "المنتج",
      "المقاس",
      "اسم اللون",
      "رقم اللون",
      "كمية أمر الإنتاج",
      "الماكينة",
      "الوردية",
      "بداية التشغيل",
      "نهاية التشغيل",
    ])
      expect(fieldBox(output, label).props.style).toMatchObject({
        borderWidth: 1,
        direction: "rtl",
      });
    expect(flatten(fieldBox(output, "رقم اللون").props.children)).toContain(
      "00A7",
    );
    expect(flatten(fieldBox(output, "نهاية التشغيل").props.children)).toContain(
      "غير مسجل",
    );
    expect(output.some((element) => element.type === "OrderDetails")).toBe(
      false,
    );
    button(output, "فتح التفاصيل الكاملة والتتبع").props.onPress();
    expect(
      form.render().some((element) => element.type === "OrderDetails"),
    ).toBe(true);
    expect(form.run).not.toHaveBeenCalled();
    expect(
      form.render().some(
        (element) =>
          element.type === "Field" &&
          element.props.label === "عدد الإبر المستخدمة في الإنتاج",
      ),
    ).toBe(false);
    expect(
      control(form.render(), "Field", "إبر تالفة أثناء الإنتاج").props.value,
    ).toBe("0");
    expect(current.data.needlesUsed).toBe(37);
  });
  it.each([
    [13, "1.1"],
    [23, "1.11"],
    [24, "2"],
  ])(
    "synchronizes each grade total %s ↔ %s independently in both directions",
    (pairs, dozens) => {
      const form = finishForm();
      form.change("Field", "زوج", String(pairs), 0);
      expect(control(form.render(), "Field", "درزن", 0).props.value).toBe(
        dozens,
      );
      expect(control(form.render(), "Field", "زوج", 1).props.value).toBe("0");
      form.change("Field", "درزن", dozens, 1);
      expect(control(form.render(), "Field", "زوج", 1).props.value).toBe(
        String(pairs),
      );
      form.change("Field", "درزن", dozens, 0);
      expect(control(form.render(), "Field", "زوج", 0).props.value).toBe(
        String(pairs),
      );
      form.change("Field", "زوج", String(pairs), 1);
      expect(control(form.render(), "Field", "درزن", 1).props.value).toBe(
        dozens,
      );
      expect(text(form.render())).toContain(
        `محسوبة آليًا: ${Number(pairs) * 2 * 10 + 6}`,
      );
    },
  );
  it("preserves OrderQuantity's default label and rejects invalid notation before API", async () => {
    const ui = harness();
    const output = ui.render(ui.load("order-quantity").OrderQuantity, {
      value: 13,
      onChange: vi.fn(),
    });
    expect(text(output)).toContain("الكمية بالأزواج");
    expect(control(output, "Field", "درزن").props.value).toBe("1.1");
    const form = finishForm();
    form.change("Field", "درزن", "1.12");
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("أعداد صحيحة غير سالبة");
  });
  it.each([undefined, 37])(
    "finishes with legacy used needles %s without displaying, requiring, defaulting or resending them",
    async (legacyUsed) => {
      const current = running();
      if (legacyUsed === undefined) delete current.data.needlesUsed;
      else current.data.needlesUsed = legacyUsed;
      const form = finishForm(current);
      expect(
        form.render().some(
          (element) =>
            element.type === "Field" &&
            element.props.label === "عدد الإبر المستخدمة في الإنتاج",
        ),
      ).toBe(false);
      form.change("Field", "إبر تالفة أثناء الإنتاج", "4");
      await form.open();
      expect(form.run).not.toHaveBeenCalled();
      form.change("Select", "موظف الروسو المستلم", "8");
      form.sign();
      await form.confirm();
      expect(form.run).toHaveBeenCalledOnce();
      expect(form.run.mock.calls[0][0].data).toMatchObject({
        productionEntryVersion: 3,
        needles: 4,
      });
      expect(form.run.mock.calls[0][0].data).not.toHaveProperty("needlesUsed");
      expect(form.render().some((element) => element.type === "Signature")).toBe(
        false,
      );
      if (legacyUsed !== undefined)
        expect(current.data.needlesUsed).toBe(legacyUsed);
    },
  );
  it.each([
    "",
    "https://example.com/fake.png",
    "private/operations/2/design.pdf",
    "data:image/svg+xml;base64,PHN2Zz4=",
  ])("requires an actual raster image instead of %s", async (image) => {
    const form = finishForm(running({ image, attachments: [] }));
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("صورة المنتج الفعلية مطلوبة");
    form.change("Attachments", undefined, [
      { key: "private/operations/2/file.pdf", mime: "application/pdf" },
      actualImage,
    ]);
    expect(
      control(
        form.render(),
        "Select",
        "صورة المنتج الفعلية من المرفقات الخاصة",
      ).props.options.map((item: any) => item.value),
    ).toEqual(["", actualImage.key]);
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run.mock.calls[0][0].data).toMatchObject({
      productionEntryVersion: 3,
      image: actualImage.key,
      attachments: [expect.anything(), actualImage],
    });
  });
  it("shows the original separately and requires an execution upload instead of selecting the order attachment", async () => {
    const form = finishForm(running({ image: "", attachments: [] }));
    const currentOrder = form.props.snapshot.records.find(
      (item) => item.kind === "production_order",
    )!;
    currentOrder.data.attachments = [
      { key: "private/operations/2/order.pdf", mime: "application/pdf" },
      actualImage,
    ];
    expect(
      control(form.render(), "Select", "صورة المنتج الفعلية من المرفقات الخاصة")
        .props.value,
    ).toBe("");
    expect(text(form.render())).toContain("صورة أمر الإنتاج الأصلية");
    expect(control(form.render(), "Attachments").props.value).toEqual([]);
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("صورة المنتج الفعلية مطلوبة");
    form.change("Attachments", undefined, [actualImage]);
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run.mock.calls[0][0].data.image).toBe(actualImage.key);
  });
  const savedImageSource = (orderId = "order-1") =>
    make(
      "batch-photo-source",
      "batch",
      {
        ...running().data,
        orderId,
        productionEntryVersion: 3,
        image: actualImage.key,
        attachments: [actualImage],
        endedAt: now,
        signature: `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`,
      },
      "sent",
    );
  it("reuses a persisted actual photo of the same order without another attachment or write before confirmation", async () => {
    const source = savedImageSource();
    const current = running({ image: "", attachments: [] });
    const before = JSON.stringify([current, source]);
    const form = finishForm(current, [source]);
    expect(text(form.render())).toContain("لا يلزم إرفاقها لهذه الماكينة");
    expect(control(form.render(), "Attachments").props.value).toEqual([]);
    expect(
      control(form.render(), "Select", "صورة المنتج الفعلية من المرفقات الخاصة")
        .props.options[0].label,
    ).toBe("استخدام الصورة الفعلية المحفوظة للأمر");
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).toMatchObject({
      image: actualImage.key,
      attachments: [],
      firstPairs: 12,
      receiverId: 8,
    });
    expect(JSON.stringify([current, source])).toBe(before);
  });
  it("does not borrow the actual photo from another order", async () => {
    const form = finishForm(
      running({ image: "", attachments: [] }),
      [savedImageSource("another-order")],
    );
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("صورة المنتج الفعلية مطلوبة");
    expect(text(form.render())).not.toContain("لا يلزم إرفاقها لهذه الماكينة");
  });
  it("adopts a newly saved sibling image while preserving this machine's draft", async () => {
    const form = finishForm(running({ image: "", attachments: [] }));
    form.change("Field", "إبر تالفة أثناء الإنتاج", "4");
    await form.open();
    expect(notices(form.render())).toContain("صورة المنتج الفعلية مطلوبة");
    form.props.snapshot.records.push(savedImageSource());
    expect(text(form.render())).toContain("لا يلزم إرفاقها لهذه الماكينة");
    expect(control(form.render(), "Field", "إبر تالفة أثناء الإنتاج").props.value).toBe("4");
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run.mock.calls[0][0].data.image).toBe(actualImage.key);
    expect(form.run.mock.calls[0][0].data.needles).toBe(4);
  });
  it("invalidates signed review when the shared actual photo changes", async () => {
    const source = savedImageSource();
    const form = finishForm(running({ image: "", attachments: [] }), [source]);
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    source.data.image = "private/operations/2/changed-actual.png";
    source.data.attachments = [];
    expect(
      form.render().some(
        (element) => element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
      ),
    ).toBe(false);
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("ألغيت صلاحية التأكيد السابق");
  });
  it.each(["damaged", "image", "attachments"])(
    "invalidates the signature and final confirmation when %s changes",
    async (kind) => {
      const form = finishForm();
      await form.open();
      form.change("Select", "موظف الروسو المستلم", "8");
      form.sign();
      if (kind === "damaged")
        form.change("Field", "إبر تالفة أثناء الإنتاج", "4");
      if (kind === "image")
        form.change("Select", "صورة المنتج الفعلية من المرفقات الخاصة", "");
      if (kind === "attachments")
        form.change("Attachments", undefined, [actualImage]);
      expect(
        form
          .render()
          .some(
            (element) =>
              element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
        ),
      ).toBe(false);
      expect(notices(form.render())).toContain("ألغيت صلاحية التأكيد السابق");
      expect(form.run).not.toHaveBeenCalled();
      if (kind === "damaged") {
        await form.open();
        expect(control(form.render(), "Signature").props.value).toBe("");
        await form.confirm();
        expect(form.run).not.toHaveBeenCalled();
        expect(notices(form.render())).toContain("التوقيع مطلوب");
        form.sign();
        await form.confirm();
        expect(form.run).toHaveBeenCalledOnce();
        expect(form.run.mock.calls[0][0].data.needles).toBe(4);
        expect(form.run.mock.calls[0][0].data).not.toHaveProperty("needlesUsed");
      }
    },
  );
  it("requires each positive requested yarn weight but permits zero legacy extras", async () => {
    const form = finishForm(
      running({
        yarnComposition: [
          { name: "قطن ممشط", percentage: 75 },
          { name: "نايلون", percentage: 25 },
        ],
        components: [
          { name: "قطن ممشط", grams: 10 },
          { name: "نايلون", grams: 0 },
          { name: "إضافة قديمة", grams: 0 },
        ],
      }),
    );
    await form.open();
    expect(notices(form.render())).toContain(
      "أدخل وزنًا موجبًا للخيط المطلوب: نايلون",
    );
    form.change("Field", "وزن المكون بالجرام", "1", 1);
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.components[2].grams).toBe(0);
  });
  it("projects canonical custody across machines excluding raw material quantities and confirms the returned balance", async () => {
    const custodyRecord = request();
    custodyRecord.data.materialsWorkflowVersion = 2;
    custodyRecord.data.receivedResponseCount = 1;
    custodyRecord.data.receiveSignature = "received";
    custodyRecord.data.lines = [{ receivedGrams: 1000 }];
    custodyRecord.data.materials = [{ receivedQuantity: 99999, unit: "حبة" }];
    const previous = {
      ...running(
        { yarnRequestId: custodyRecord.id, firstPairs: 10, wasteGrams: 0 },
        "sent",
      ),
      id: "previous-machine",
      version: 4,
    };
    const form = finishForm(running({ yarnRequestId: custodyRecord.id }), [
      custodyRecord,
      previous,
    ]);
    const read = (label: string) =>
      flatten(fieldBox(form.render(), label).props.children);
    expect(read("الخيوط المستلمة فعليًا (جم)")).toContain("1000");
    expect(read("الخيوط المستهلكة المحفوظة (جم)")).toContain("100");
    expect(read("رصيد العهدة الحالي (جم)")).toContain("900");
    expect(read("المتبقي المتوقع بعد حفظ الدفعة (جم)")).toContain("774");
    expect(notices(form.render())).toContain("لا يثبت الخصم إلا بنجاح");
    expect(form.run).not.toHaveBeenCalled();
    const original = form.run.getMockImplementation()!;
    form.run.mockImplementation(async (command) => {
      const result = await original(command);
      const savedRequest = {
        ...custodyRecord,
        version: 4,
        data: {
          ...custodyRecord.data,
          productionConsumedGrams: 226,
          productionRemainingGrams: 774,
        },
      };
      result.records.push(savedRequest);
      return result;
    });
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
  });
  it("blocks exceeding actual custody, invalidates review on custody version change, and retains a draft after an unconfirmed balance", async () => {
    const custodyRecord = request(125);
    const form = finishForm(running({ yarnRequestId: custodyRecord.id }), [
      custodyRecord,
    ]);
    await form.open();
    expect(notices(form.render())).toContain("يتجاوز رصيد عهدة الخيوط");
    expect(form.run).not.toHaveBeenCalled();
    custodyRecord.data.receivedGrams = 1000;
    custodyRecord.version++;
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    custodyRecord.version++;
    expect(
      form
        .render()
        .some(
          (element) =>
            element.props.title === "تأكيد إنهاء التشغيل والتحويل إلى الروسو",
        ),
    ).toBe(false);
    await form.open();
    form.sign();
    await form.confirm();
    expect(notices(form.render())).toContain("لم يؤكد الرد رصيد عهدة الخيوط");
    expect(control(form.render(), "Signature").props.value).toBe("signed");
    expect(
      control(form.render(), "Field", "إبر تالفة أثناء الإنتاج").props.value,
    ).toBe("0");
  });
  it("accepts a complete v3 response without the removed used-needle field", async () => {
    const form = finishForm(running({ needlesUsed: 37 }));
    const original = form.run.getMockImplementation()!;
    form.run.mockImplementation(async (command) => {
      const result = await original(command);
      delete result.record.data.needlesUsed;
      return result;
    });
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("needlesUsed");
    expect(form.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
    expect(notices(form.render())).not.toContain("رد حفظ الإنتاج غير مكتمل");
  });
  it("shows direct production explicitly and preserves draft when the v3 image is absent from the response", async () => {
    const form = finishForm();
    expect(notices(form.render())).toContain(
      "إنتاج مباشر — لا عهدة مرتبطة للخصم",
    );
    const original = form.run.getMockImplementation()!;
    form.run.mockImplementation(async (command) => {
      const result = await original(command);
      delete result.record.data.image;
      return result;
    });
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(notices(form.render())).toContain("رد حفظ الإنتاج غير مكتمل");
    expect(control(form.render(), "Signature").props.value).toBe("signed");
  });
  it("selects all 28 approved machines plus a custom one and sends a single v3 start", async () => {
    const form = startForm();
    form.props.snapshot.records = [
      order(),
      shift,
      ...machines.APPROVED_MACHINE_NAMES.map(machine),
      machine("خاص29"),
    ];
    form.select(...machines.APPROVED_MACHINE_NAMES, "خاص29");
    form.change("Select", "الوردية", shift.id);
    [...machines.APPROVED_MACHINE_NAMES, "خاص29"].forEach((name, index) =>
      form.change(
        "Field",
        `حصة الماكينة ${name} (زوج)`,
        index === 0 ? "92" : "1",
      ),
    );
    await form.review();
    form.change("Signature", undefined, "signed");
    expect(text(form.render())).toContain("عدد المكائن المختارة: 29");
    expect(form.run).not.toHaveBeenCalled();
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.productionEntryVersion).toBe(3);
    expect(form.run.mock.calls[0][0].data.machineIds).toHaveLength(29);
  });
  it("initializes a unique explicitly linked received custody without writing and keeps multiple choices explicit", () => {
    const unique = startForm([request()]);
    expect(
      control(unique.render(), "Select", "عهدة خيوط مستلمة مرتبطة").props.value,
    ).toBe("custody-1");
    expect(unique.run).not.toHaveBeenCalled();
    const multiple = startForm([request(), { ...request(), id: "custody-2" }]);
    expect(
      control(multiple.render(), "Select", "عهدة خيوط مستلمة مرتبطة").props
        .value,
    ).toBe("");
    expect(multiple.run).not.toHaveBeenCalled();
  });
});

describe("full accounting snapshot versus filtered production work lists", () => {
  it("keeps disabled executed machine usage in custody without making its batch an editable work item", () => {
    const custodyRecord = make("accounting-custody", "yarn_request", {
      productionOrderId: "order-1",
      receivedGrams: 400,
    });
    const current = running({
      yarnRequestId: custodyRecord.id,
      firstPairs: 14,
      wasteGrams: 5,
    });
    const hiddenExecuted = {
      ...running(
        {
          yarnRequestId: custodyRecord.id,
          firstPairs: 12,
          wasteGrams: 10,
          endedAt: now,
          adminDisabled: true,
        },
        "sent",
      ),
      id: "disabled-executed-machine",
      version: 8,
    };
    const form = finishForm(current, [custodyRecord]);
    const props = form.props as typeof form.props & {
      accountingSnapshot?: OpSnapshot;
    };
    props.accountingSnapshot = snapshot([
      ...props.snapshot.records,
      hiddenExecuted,
    ]);
    const boxText = (label: string) =>
      flatten(
        form
          .render()
          .find(
            (element) =>
              element.type === "View" &&
              element.props.accessibilityLabel === label,
          )!.props.children,
      );
    expect(boxText("الخيوط المستهلكة المحفوظة (جم)")).toContain("130");
    expect(boxText("رصيد العهدة الحالي (جم)")).toContain("270");
    expect(boxText("المتبقي المتوقع بعد حفظ الدفعة (جم)")).toContain("125");
    expect(
      props.snapshot.records.some((item) => item.id === hiddenExecuted.id),
    ).toBe(false);
    expect(form.run).not.toHaveBeenCalled();
  });
});

// This suite expands the existing VM renderer: BatchStart/BatchCard, useAction and
// the imported allocation module all execute their real implementation. Only the
// transport boundary returns acknowledgements, as in the preceding UI suites.
describe("documented machine allocations in the actual React UI", () => {
  const allocatedStart = (previous: OpRecord[] = []) => {
    const form = startForm();
    const currentOrder = order();
    currentOrder.data.pairs = 36;
    form.props.snapshot.records = [
      currentOrder,
      machine("RS1"),
      machine("RS2"),
      shift,
      ...previous,
    ];
    return form;
  };
  const box = (elements: Elements, label: string) => {
    const found = elements.find(
      (element) =>
        element.type === "View" && element.props.accessibilityLabel === label,
    );
    expect(found, label).toBeDefined();
    return flatten(found!.props.children);
  };
  const allocate = (form: ReturnType<typeof allocatedStart>, first = "14", second = "22") => {
    form.select("RS1", "RS2");
    form.change("Select", "الوردية", shift.id);
    form.change("Field", "حصة الماكينة RS1 (زوج)", first);
    form.change("Field", "حصة الماكينة RS2 (زوج)", second);
  };
  const fixedBatch = (data: Record<string, any> = {}, status = "running") =>
    running({ productionAllocationVersion: 1, plannedPairs: 14, ...data }, status);

  it("reviews 14/22 for 36 without any API, requires a signature, then starts exactly those shares once", async () => {
    const form = allocatedStart();
    allocate(form);
    expect(box(form.render(), "المطلوب للمصدر (زوج)")).toContain("36");
    expect(box(form.render(), "إجمالي الموزع (زوج)")).toContain("36");
    expect(box(form.render(), "الفرق: الموزع − المتبقي (زوج)")).toContain("0");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    await form.review();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("RS1: 14 زوج، RS2: 22 زوج");
    const reviewed = form.render();
    expect(reviewed.findIndex((element) => element.type === "Signature")).toBeGreaterThan(
      reviewed.findIndex((element) => element.type === "Attachments"),
    );
    await form.submit();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("التوقيع مطلوب");
    form.change("Signature", undefined, "signed-allocation");
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.startGroup",
      data: {
        machineIds: ["machine-RS1", "machine-RS2"],
        machineAllocations: [
          { machineId: "machine-RS1", plannedPairs: 14 },
          { machineId: "machine-RS2", plannedPairs: 22 },
        ],
        products: [{ orderId: "order-1" }],
        signature: "signed-allocation",
      },
    });
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("pairs");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
  });

  it.each([
    ["14", "21", "35", "-1"],
    ["14", "23", "37", "1"],
    ["14", "", "غير صالح أو غير مكتمل", "غير محسوب"],
    ["0", "36", "غير صالح أو غير مكتمل", "غير محسوب"],
    ["-1", "37", "غير صالح أو غير مكتمل", "غير محسوب"],
    ["14.5", "21.5", "غير صالح أو غير مكتمل", "غير محسوب"],
  ])("blocks invalid shares %s/%s before review, signature or API and preserves input", async (first, second, total, difference) => {
    const form = allocatedStart();
    allocate(form, first, second);
    await form.review();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe(first);
    expect(control(form.render(), "Field", "حصة الماكينة RS2 (زوج)").props.value).toBe(second);
    expect(notices(form.render())).toContain(`إجمالي الموزع ${total}`);
    expect(notices(form.render())).toContain(`الفرق (الموزع − المطلوب) ${difference}`);
  });

  it("uses 13 = 1.1 in both share inputs and rejects dozen remainder 12 before review", async () => {
    const form = allocatedStart();
    allocate(form, "13", "23");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (درزن)").props.value).toBe("1.1");
    expect(control(form.render(), "Field", "حصة الماكينة RS2 (درزن)").props.value).toBe("1.11");
    form.change("Field", "حصة الماكينة RS1 (درزن)", "1.2");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("14");
    form.change("Field", "حصة الماكينة RS2 (درزن)", "1.10");
    expect(control(form.render(), "Field", "حصة الماكينة RS2 (زوج)").props.value).toBe("22");
    await form.review();
    expect(form.run).not.toHaveBeenCalled();
    control(form.render(), "Signature");
    form.change("Field", "حصة الماكينة RS1 (درزن)", "1.12");
    await form.review();
    expect(form.run).not.toHaveBeenCalled();
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (درزن)").props.value).toBe("1.12");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
  });

  it("automatically fills only one machine with the documented remainder, counting a previous reservation once", async () => {
    const previous = { ...fixedBatch({ firstPairs: 14 }, "sent"), id: "previous-allocation" };
    const form = allocatedStart([previous]);
    form.select("RS1");
    form.change("Select", "الوردية", shift.id);
    expect(box(form.render(), "المحجوز / المنفذ (زوج)")).toContain("14");
    expect(box(form.render(), "المتبقي للتوزيع (زوج)")).toContain("22");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("22");
    form.select("RS2");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("");
    expect(control(form.render(), "Field", "حصة الماكينة RS2 (زوج)").props.value).toBe("");
    form.select("RS2");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("22");
    await form.review();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Signature", undefined, "signed-remainder");
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.machineAllocations).toEqual([
      { machineId: "machine-RS1", plannedPairs: 22 },
    ]);
  });

  it("includes hidden disabled reservations from the full accounting snapshot, without mutating the history", () => {
    const form = allocatedStart();
    const previous = { ...fixedBatch({ adminDisabled: true, firstPairs: 14 }, "sent"), id: "hidden-allocation" };
    const before = JSON.stringify(previous);
    const props = form.props as typeof form.props & { accountingSnapshot?: OpSnapshot };
    props.accountingSnapshot = snapshot([...form.props.snapshot.records, previous]);
    form.select("RS1");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("22");
    expect(box(form.render(), "المتبقي للتوزيع (زوج)")).toContain("22");
    expect(JSON.stringify(previous)).toBe(before);
    expect(form.run).not.toHaveBeenCalled();
  });

  it("cannot create duplicate machine shares by repeated selection and the real helper rejects duplicate ids", async () => {
    expect(() => allocation.validateMachineAllocations(
      ["machine-RS1", "machine-RS1"],
      [
        { machineId: "machine-RS1", plannedPairs: 14 },
        { machineId: "machine-RS1", plannedPairs: 22 },
      ],
      36,
    )).toThrow();
    const form = allocatedStart();
    form.select("RS1", "RS1");
    form.change("Select", "الوردية", shift.id);
    await form.review();
    expect(notices(form.render())).toContain("اختر ماكينة واحدة على الأقل");
    expect(form.run).not.toHaveBeenCalled();
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    form.select("RS1");
    await form.review();
    form.change("Signature", undefined, "signed-unique");
    await form.submit();
    expect(form.run.mock.calls[0][0].data.machineIds).toEqual(["machine-RS1"]);
    expect(form.run.mock.calls[0][0].data.machineAllocations).toEqual([
      { machineId: "machine-RS1", plannedPairs: 36 },
    ]);
  });

  it("invalidates review and signature on share edits even if the manager restores the original 14/22 split", async () => {
    const form = allocatedStart();
    allocate(form);
    await form.review();
    form.change("Signature", undefined, "old-signature");
    const staleConfirm = button(form.render(), "تأكيد بدء المكائن بالحصص المحددة").props.onPress;
    form.change("Field", "حصة الماكينة RS1 (زوج)", "13");
    form.change("Field", "حصة الماكينة RS2 (زوج)", "23");
    form.render();
    staleConfirm();
    await tick();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    expect(notices(form.render())).toContain("ألغيت صلاحية المراجعة والتوقيع السابقين");
    form.change("Field", "حصة الماكينة RS1 (زوج)", "14");
    form.change("Field", "حصة الماكينة RS2 (زوج)", "22");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    await form.review();
    expect(control(form.render(), "Signature").props.value).toBe("");
    await form.submit();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Signature", undefined, "new-signature");
    await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data.signature).toBe("new-signature");
  });

  it.each(["order", "machine", "accounting"])("invalidates a signed start when %s changes", async (kind) => {
    const form = allocatedStart();
    allocate(form);
    await form.review();
    form.change("Signature", undefined, "stale");
    const staleConfirm = button(form.render(), "تأكيد بدء المكائن بالحصص المحددة").props.onPress;
    if (kind === "order") form.props.snapshot.records[0].version++;
    if (kind === "machine") form.select("RS2");
    if (kind === "accounting") form.props.snapshot.records.push({ ...fixedBatch(), id: "concurrent-allocation" });
    form.render();
    staleConfirm();
    await tick();
    expect(form.run).not.toHaveBeenCalled();
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
  });

  it("leaves unknown legacy reservations unallocated rather than inventing a remainder or changing old batches", async () => {
    const previous = { ...running(), id: "legacy-running" };
    const before = JSON.stringify(previous);
    const form = allocatedStart([previous]);
    form.select("RS1");
    form.change("Select", "الوردية", shift.id);
    expect(box(form.render(), "المتبقي للتوزيع (زوج)")).toContain("غير محسوب");
    expect(control(form.render(), "Field", "حصة الماكينة RS1 (زوج)").props.value).toBe("");
    form.change("Field", "حصة الماكينة RS1 (زوج)", "36");
    await form.review();
    expect(notices(form.render())).toContain("المتبقي للتوزيع غير محسوب");
    expect(form.run).not.toHaveBeenCalled();
    expect(JSON.stringify(previous)).toBe(before);
  });

  it.each([[11, 2, 13, -1], [13, 2, 15, 1]])("blocks grade totals %s+%s against the fixed 14-share before review or Rosso", async (first, second, actual, difference) => {
    const current = fixedBatch({ firstPairs: first, secondPairs: second });
    const form = finishForm(current);
    expect(box(form.render(), "حصة الماكينة (زوج) — للقراءة فقط")).toContain("14");
    expect(form.render().some((element) => element.type === "Field" && /حصة/.test(element.props.label))).toBe(false);
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain(`المطلوب 14 زوج، الفعلي ${actual}`);
    expect(notices(form.render())).toContain(`الفرق (الفعلي − المطلوب) ${difference}`);
    expect(control(form.render(), "Field", "زوج", 0).props.value).toBe(String(first));
    expect(control(form.render(), "Field", "زوج", 1).props.value).toBe(String(second));
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    expect(current.data.plannedPairs).toBe(14);
  });

  it("sends a correct 12+2 machine independently of an unfinished 22-share sibling, displaying weight and waste before saving", async () => {
    const sibling = { ...fixedBatch({ plannedPairs: 22, machineId: "machine-RS1", firstPairs: 0 }), id: "sibling-running" };
    const form = finishForm(fixedBatch({ firstPairs: 12, secondPairs: 2 }), [sibling]);
    const siblingBefore = JSON.stringify(sibling);
    expect(text(form.render())).toContain("محسوبة آليًا: 146");
    expect(text(form.render())).toContain("4.11%");
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0]).toMatchObject({
      action: "batch.finishAndSend",
      data: { firstPairs: 12, secondPairs: 2, yarnUsedGrams: 146, wasteGrams: 6, receiverId: 8 },
    });
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("plannedPairs");
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("machineAllocations");
    expect(JSON.stringify(sibling)).toBe(siblingBefore);
    expect(sibling.status).toBe("running");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
  });

  it("invalidates finish signature when the server allocation changes, and never sends a share override", async () => {
    const current = fixedBatch({ firstPairs: 12, secondPairs: 2 });
    const form = finishForm(current);
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    const staleConfirm = button(form.render(), "تأكيد إنهاء التشغيل والتحويل إلى الروسو").props.onPress;
    current.data.plannedPairs = 15;
    form.render();
    staleConfirm();
    await tick();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("المطلوب 15 زوج، الفعلي 14");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    form.change("Quantity", "النخب الثاني", 3);
    await form.open();
    expect(control(form.render(), "Signature").props.value).toBe("");
    await form.confirm();
    expect(form.run).not.toHaveBeenCalled();
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("plannedPairs");
  });

  it.each([13, 15])("blocks historical separate Rosso send if a documented 14-share has saved actual %s", async (actual) => {
    const form = finishForm(fixedBatch({ firstPairs: actual, secondPairs: 0 }, "finished"));
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    button(form.render(), "إرسال الإنتاج إلى الروسو").props.onPress();
    await tick();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain(`المطلوب 14 زوج، الفعلي ${actual}`);
    expect(control(form.render(), "Signature").props.value).toBe("signed");
  });

  it.each([undefined, null, 0, 2, "1"])("rejects allocation metadata version %j even when the actual total matches its share", async (version) => {
    const current = fixedBatch({ productionAllocationVersion: version, firstPairs: 12, secondPairs: 2 });
    const before = JSON.stringify(current);
    const form = finishForm(current);
    await form.open();
    expect(form.run).not.toHaveBeenCalled();
    expect(notices(form.render())).toContain("نسخة توزيع حصة الماكينة غير معتمدة");
    expect(form.render().some((element) => element.type === "Signature")).toBe(false);
    expect(control(form.render(), "Field", "زوج", 0).props.value).toBe("12");
    expect(control(form.render(), "Field", "زوج", 1).props.value).toBe("2");
    expect(JSON.stringify(current)).toBe(before);
    const finished = finishForm(fixedBatch({ productionAllocationVersion: version, firstPairs: 12, secondPairs: 2 }, "finished"));
    finished.change("Select", "موظف الروسو المستلم", "8");
    finished.sign();
    button(finished.render(), "إرسال الإنتاج إلى الروسو").props.onPress();
    await tick();
    expect(finished.run).not.toHaveBeenCalled();
    expect(notices(finished.render())).toContain("نسخة توزيع حصة الماكينة غير معتمدة");
  });

  it("does not fabricate a historical missing share or impose a new finish lock on it", async () => {
    const current = running({ firstPairs: 13, secondPairs: 2 });
    const before = JSON.stringify(current);
    const form = finishForm(current);
    expect(box(form.render(), "حصة الماكينة (زوج) — للقراءة فقط")).toContain("غير مسجلة — دفعة تاريخية");
    expect(JSON.stringify(current)).toBe(before);
    expect(form.run).not.toHaveBeenCalled();
    await form.open();
    form.change("Select", "موظف الروسو المستلم", "8");
    form.sign();
    await form.confirm();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).not.toHaveProperty("plannedPairs");
    expect(current.data.plannedPairs).toBeUndefined();
    expect(JSON.stringify(current)).toBe(before);
  });
});


describe("monthly goal line selection in the actual production UI", () => {
  const signed = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
  function monthlyPlan() {
    const lines = [24, 12].map((pairs, index) => {
      const basics = { name: `صنف الهدف ${index + 1}`, size: "M", color: index ? "أسود" : "أبيض", colorNumber: `00${index + 1}`, type: "رياضي", yarnComposition: [{ name: "قطن ممشط", percentage: 100 }] };
      return { id: `line-${index + 1}`, kind: "regular", pairs, ...basics, productId: `product-goal-${index + 1}`, productVersion: 1,
        productSnapshot: { ...basics, id: `product-goal-${index + 1}`, reference: `P-${index + 1}`, version: 1 } };
    });
    return make("monthly-plan", "goal", { goalWorkflowVersion: 2, goalType: "production", name: "هدف متعدد الأصناف", target: 36, lines,
      preparerId: 20, signatureActorId: 20, preparerSignature: signed, preparedAt: now,
      preparedContentVersion: 1, generalManagerId: 21, generalManagerSignatureActorId: 21, generalManagerSignature: signed, generalApprovedAt: now,
      executorId: admin.id, assigneeId: admin.id, contentVersion: 1, generalApprovedContentVersion: 1,
      receiptContentVersion: 1, receiptActorId: admin.id, receiptSignature: signed, receivedAt: now, finalSavedAt: now }, "received");
  }
  function formWithPlan(plan = monthlyPlan(), extra: OpRecord[] = []) {
    plan.ownerId = 20;
    const form = startForm([plan, ...extra]);
    button(form.render(), "خطة إنتاج معتمدة").props.onPress();
    return { ...form, plan };
  }
  const planSelect = (elements: Elements) => control(elements, "Select", "خطة الإنتاج المعتمدة — اختر البند");
  it("offers distinct explicit line identities and never multiplies the whole goal target per product", () => {
    const form = formWithPlan();
    const options = planSelect(form.render()).props.options.filter((option: any) => option.value);
    expect(options.map((option: any) => option.value)).toEqual(["monthly-plan::line-1", "monthly-plan::line-2"]);
    form.change("Select", "خطة الإنتاج المعتمدة — اختر البند", "monthly-plan::line-2");
    form.select("RS2");
    expect(control(form.render(), "Field", "حصة الماكينة RS2 (زوج)").props.value).toBe("12");
    expect(text(form.render())).toContain("صنف الهدف 2");
    expect(form.plan.data.target).toBe(36);
    expect(form.plan.id).toBe("monthly-plan");
  });
  it.each(["pending_general_approval", "pending_executor_receipt"])("does not offer goal lines before final receipt: %s", status => {
    const plan = monthlyPlan(); plan.status = status;
    const form = formWithPlan(plan);
    expect(planSelect(form.render()).props.options.filter((option: any) => option.value)).toEqual([]);
    expect(form.run).not.toHaveBeenCalled();
  });
  it("keeps the second line independent of the first line reservation and sends the real plan plus explicit line", async () => {
    const previous = make("first-line-running", "batch", { sourceKind: "plan", planId: "monthly-plan", planLineId: "line-1", productionAllocationVersion: 1, plannedPairs: 24 }, "running");
    const form = formWithPlan(monthlyPlan(), [previous]);
    form.run.mockImplementation(async (command: OpCommand) => {
      const records = command.data.machineIds.map((machineId: string) => make(`created-${machineId}`, "batch", {
        ...command.data.products[0], sourceKind: "plan", machineId, shiftId: command.data.shiftId,
        productionAllocationVersion: 1, plannedPairs: command.data.machineAllocations.find((row: any) => row.machineId === machineId).plannedPairs,
      }, "running"));
      return { record: records[0], records };
    });
    form.change("Select", "خطة الإنتاج المعتمدة — اختر البند", "monthly-plan::line-2");
    form.select("RS2"); form.change("Select", "الوردية", shift.id);
    await form.review(); form.change("Signature", undefined, "signed"); await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(form.run.mock.calls[0][0].data).toMatchObject({ sourceKind: "plan", products: [{ planId: "monthly-plan", planLineId: "line-2" }], machineAllocations: [{ machineId: "machine-RS2", plannedPairs: 12 }] });
    expect(form.run.mock.calls[0][0].data.products[0]).not.toHaveProperty("orderId");
    expect(planSelect(form.render()).props.value).toBe("");
    expect(previous.data.plannedPairs).toBe(24);
  });
  it("preserves signed input instead of reporting success for another returned plan line", async () => {
    const form = formWithPlan();
    form.run.mockImplementation(async (command: OpCommand) => {
      const record = make("wrong-line-batch", "batch", { sourceKind: "plan", planId: "monthly-plan", planLineId: "line-1", machineId: "machine-RS2", shiftId: shift.id, productionAllocationVersion: 1, plannedPairs: 12 }, "running");
      return { record, records: [record] };
    });
    form.change("Select", "خطة الإنتاج المعتمدة — اختر البند", "monthly-plan::line-2");
    form.select("RS2"); form.change("Select", "الوردية", shift.id);
    await form.review(); form.change("Signature", undefined, "signed"); await form.submit();
    expect(form.run).toHaveBeenCalledOnce();
    expect(notices(form.render())).toContain("رد البدء الجماعي غير مكتمل");
    expect(planSelect(form.render()).props.value).toBe("monthly-plan::line-2");
    expect(control(form.render(), "Signature").props.value).toBe("signed");
  });
});
