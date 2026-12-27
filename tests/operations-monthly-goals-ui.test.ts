import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as goals from "../shared/operations-goals";
import * as engine from "../shared/operations-engine";
import * as reports from "../shared/operations-reports";
import * as source from "../shared/operations-production-source";
import * as products from "../shared/operations-products";
import * as response from "../shared/operations-commercial-response";
import * as goalResponse from "../shared/operations-goal-response";
import * as quantity from "../shared/operations-order-quantity";
import * as approval from "../shared/operations-order-approval";
import * as reportDates from "../shared/report-date-input";
import type {
  OpActor,
  OpCommand,
  OpData,
  OpRecord,
  OpSnapshot,
  OpState,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "..");
const at = "2026-12-19T12:00:00.000Z";
const signature = "data:image/png;base64,c2lnbmVk";
const preparer: OpActor = {
  id: 1,
  name: "مُعد الخطة",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const gm: OpActor = {
  id: 2,
  name: "المدير العام المعيّن",
  role: "manager",
  department: "management",
  position: "المدير العام",
  isActive: 1,
};
const producer: OpActor = {
  id: 3,
  name: "مدير الإنتاج المعيّن",
  role: "manager",
  department: "production",
  position: "مدير إنتاج",
  phone: "0500000003",
  isActive: 1,
};
const seller: OpActor = {
  id: 4,
  name: "المندوب المعيّن",
  role: "user",
  department: "sales",
  phone: "0500000004",
  position: "مندوب",
  isActive: 1,
};
const unassigned: OpActor = { ...producer, id: 5, name: "مدير غير معيّن" };
const admin: OpActor = {
  id: 6,
  name: "أدمن غير معيّن",
  role: "admin",
  isActive: 1,
};
const staff = [preparer, gm, producer, seller, unassigned, admin];
const product: OpRecord = {
  id: "p-1",
  reference: "P-1",
  kind: "product",
  status: "active",
  version: 2,
  ownerId: 1,
  assigneeId: null,
  createdAt: at,
  updatedAt: at,
  data: {
    name: "جوارب رياضية",
    type: "رياضي",
    size: "M",
    color: "أبيض",
    colorNumber: "0012",
    yarnComposition: [{ name: "قطن ممشط", percentage: 100 }],
  },
};
function snapshot(
  records: OpRecord[] = [],
  extra: Partial<OpSnapshot> = {},
): OpSnapshot {
  return {
    revision: 0,
    records: [product, ...records.filter((row) => row.id !== product.id)],
    movements: [],
    events: [],
    staff,
    productCatalog: [product],
    permissions: ["planning"],
    serverTime: at,
    ...extra,
  };
}
function saveData(type = "production"): OpData {
  return {
    goalWorkflowVersion: 2,
    goalType: type,
    name: "هدف ديسمبر",
    preparerId: preparer.id,
    generalManagerId: gm.id,
    assigneeId:
      type === "sales" || type === "collection" ? seller.id : producer.id,
    executionContact: { phone: "0500000003", position: "مسؤول" },
    startAt: "2026-12-01T08:00:00+03:00",
    endAt: "2026-12-31T20:30:00+03:00",
    signature,
    ...(type === "production"
      ? {
          lines: [
            {
              id: "line-1",
              kind: "regular",
              ...product.data,
              productId: product.id,
              productVersion: product.version,
              pairs: 13,
            },
          ],
          target: 13,
        }
      : type === "custom"
        ? {
            lines: [
              {
                id: "line-1",
                kind: "custom",
                name: "خاص",
                type: "رياضي",
                size: "مقاسات مختلفة",
                color: "ألوان مختلفة",
                colorNumber: "",
                pairs: 13,
              },
            ],
            target: 13,
          }
        : type === "sales"
          ? {
              targetPairs: 13,
              cashSalesAmount: 100,
              creditSalesAmount: 200,
              targetSalesAmount: 300,
              target: 300,
            }
          : {
              cashCollectionAmount: 100,
              transferCollectionAmount: 200,
              targetCollectionAmount: 300,
              target: 300,
            }),
  };
}
function seed(
  type = "production",
  steps: { action: string; actor: OpActor; data?: OpData }[] = [],
) {
  let state: OpState = { ...model.EMPTY_OP_STATE(), records: [product] };
  let record: OpRecord;
  const execute = (action: string, actor: OpActor, data: OpData) => {
    const result = engine.applyCommand(
      state,
      {
        key: `seed-${state.revision}`,
        action,
        data,
        ...(record! ? { id: record!.id, version: record!.version } : {}),
      },
      actor,
      new Date(at),
      { staff, productCatalog: [product] },
    );
    state = result.state;
    record = result.record!;
  };
  execute("goal.save", preparer, saveData(type));
  for (const step of steps)
    execute(step.action, step.actor, { signature, ...step.data });
  return { state, record: record! };
}

const codeCache = new Map<string, string>();
/** Actual React functions + hook lifecycles + real goal domain/engine/reports. Only native widgets/auth are inert. */
function harness(initialActor = preparer) {
  let actor = initialActor,
    current: any[] = [],
    cursor = 0,
    effects: (() => void)[] = [],
    session: string | null = null;
  const hooks = new Map<string, any[]>(),
    modules: Record<string, any> = {};
  const same = (a?: any[], b?: any[]) =>
    !!a &&
    !!b &&
    a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index]));
  const react = {
    ...React,
    useState(initial: any) {
      const list = current,
        i = cursor++;
      if (!(i in list))
        list[i] = typeof initial === "function" ? initial() : initial;
      return [
        list[i],
        (next: any) => {
          list[i] = typeof next === "function" ? next(list[i]) : next;
        },
      ];
    },
    useRef(initial: any) {
      const i = cursor++;
      if (!(i in current)) current[i] = { current: initial };
      return current[i];
    },
    useMemo(work: () => any, deps: any[]) {
      const i = cursor++;
      if (!current[i] || !same(current[i].deps, deps))
        current[i] = { deps, value: work() };
      return current[i].value;
    },
    useEffect(work: () => any, deps?: any[]) {
      const list = current,
        i = cursor++;
      if (!list[i] || !same(list[i].deps, deps)) {
        const previous = list[i];
        list[i] = { deps, effect: true };
        effects.push(() => {
          previous?.cleanup?.();
          list[i].cleanup = work();
        });
      }
    },
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      ...Object.fromEntries(
        [
          "Text",
          "View",
          "Modal",
          "ScrollView",
          "Pressable",
          "Image",
          "TextInput",
          "TouchableOpacity",
        ].map((name) => [name, name]),
      ),
      Platform: { OS: "web" },
      Linking: { openURL: vi.fn() },
      StyleSheet: {
        create: (value: any) => value,
        flatten: (value: any) =>
          Array.isArray(value)
            ? Object.assign({}, ...value.filter(Boolean))
            : value,
      },
    },
    "@/components/localized-text": {
      Text: "Text",
      TextInput: "TextInput",
      useDisplayLanguage: () => "ar",
    },
    "@/lib/auth-context": {
      useAuth: () => ({ user: actor, isLoading: false }),
    },
    "@/lib/local-session": { getLocalSessionId: async () => session },
    "@/lib/operations-client": { openOperationsFile: vi.fn() },
    "@/shared/operations-model": model,
    "@/shared/operations-goals": goals,
    "@/shared/operations-engine": engine,
    "@/shared/operations-reports": reports,
    "@/shared/operations-production-source": source,
    "@/shared/operations-order-approval": approval,
    "@/shared/operations-commercial-response": response,
    "../../shared/operations-order-quantity": quantity,
    "../shared/report-date-input": reportDates,
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "@react-native-community/datetimepicker": { default: "DateTimePicker" },
  };
  function load(name: string): any {
    const filename = resolve(
      root,
      name.endsWith(".tsx")
        ? name
        : `components/operations-commercial/${name}.tsx`,
    );
    if (modules[filename]) return modules[filename];
    let code = codeCache.get(filename);
    if (!code) {
      code = ts.transpileModule(readFileSync(filename, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText;
      codeCache.set(filename, code);
    }
    const exports: Record<string, any> = {};
    modules[filename] = exports;
    runInNewContext(code, {
      exports,
      Error,
      Date,
      structuredClone,
      require: (dependency: string) => {
        if (dependency in deps) return deps[dependency];
        if (dependency === "../operations-ui")
          return {
            ...Object.fromEntries(
              [
                "Button",
                "Card",
                "Empty",
                "Field",
                "Notice",
                "Row",
                "Select",
                "Signature",
                "Quantity",
              ].map((name) => [name, name]),
            ),
            printRecords: vi.fn(),
          };
        if (
          filename.endsWith("order-quantity.tsx") &&
          dependency === "./common"
        )
          return { styles: { title: {}, muted: {} } };
        if (dependency.startsWith("."))
          return load(resolve(filename, "..", `${dependency}.tsx`));
        throw new Error(`Unexpected dependency ${dependency} in ${filename}`);
      },
    });
    return exports;
  }
  function render(Component: any, props: any) {
    const elements: React.ReactElement<any>[] = [],
      visited = new Set<string>();
    effects = [];
    const visit = (node: any, path: string) =>
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const key = `${path}/${child.key ?? index}`;
        if (typeof child.type === "function") {
          visited.add(key);
          current = hooks.get(key) ?? [];
          hooks.set(key, current);
          cursor = 0;
          visit((child.type as any)(child.props), `${key}/component`);
        } else {
          elements.push(child);
          visit(child.props.children, key);
        }
      });
    visit(React.createElement(Component, props), "root");
    for (const key of hooks.keys())
      if (!visited.has(key)) {
        for (const hook of hooks.get(key)!) if (hook?.effect) hook.cleanup?.();
        hooks.delete(key);
      }
    effects.forEach((effect) => effect());
    return elements;
  }
  return {
    load,
    render,
    actor: () => actor,
    setActor: (value: OpActor) => {
      actor = value;
    },
    setSession: (value: string | null) => {
      session = value;
    },
  };
}
function find(
  elements: React.ReactElement<any>[],
  type: string,
  label?: string,
  index = 0,
) {
  const matches = elements.filter(
    (element) =>
      element.type === type &&
      (!label ||
        [
          element.props.label,
          element.props.title,
          element.props["aria-label"],
        ].includes(label)),
  );
  expect(matches[index], `${type}: ${label || ""}`).toBeDefined();
  return matches[index]!;
}
function text(elements: React.ReactElement<any>[]) {
  const flatten = (node: any): string =>
    React.Children.toArray(node)
      .map((child) =>
        React.isValidElement<any>(child)
          ? flatten((child as React.ReactElement<any>).props.children)
          : String(child),
      )
      .join("");
  return elements
    .map(
      (element) =>
        element.props.text ||
        (element.type === "Text" ? flatten(element.props.children) : ""),
    )
    .join("\n");
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function fixture(
  module = "goal-form",
  component = "MonthlyGoalForm",
  properties: Record<string, any> = {},
  actor = preparer,
) {
  const ui = harness(actor),
    close = vi.fn();
  const props: Record<string, any> = {
    snapshot: snapshot(),
    goalType: "production",
    busy: false,
    onClose: close,
    ...properties,
  };
  const run = vi.fn(async (command: OpCommand): Promise<any> => {
    const before = props.snapshot as OpSnapshot;
    const result = engine.applyCommand(
      before,
      command,
      ui.actor(),
      new Date(at),
      { staff: before.staff, productCatalog: before.productCatalog },
    );
    const authoritative = { ...before, ...result.state, serverTime: at };
    const full = { ...result, snapshot: authoritative };
    goalResponse.validateMonthlyGoalResponse(
      full,
      command,
      before,
      ui.actor().id,
    );
    props.snapshot = authoritative;
    if (props.record) props.record = result.record;
    return full;
  });
  props.run = run;
  const render = () => ui.render(ui.load(module)[component], props);
  const change = (
    type: string,
    label: string | undefined,
    value: any,
    index = 0,
  ) => find(render(), type, label, index).props.onChange(value);
  const input = (label: string, value: string) =>
    find(render(), "input", label).props.onChange({ currentTarget: { value } });
  const press = async (title: string) => {
    const button = find(render(), "Button", title);
    expect(button.props.disabled).not.toBe(true);
    await button.props.onPress();
    await settle();
  };
  return { ...ui, props, render, run, close, change, input, press };
}
async function fill(ui: ReturnType<typeof fixture>, type = "production") {
  ui.render();
  await settle();
  ui.change("Field", "اسم الهدف الشهري", "هدف ديسمبر");
  ui.change("Select", "المدير العام المعيّن للاعتماد", String(gm.id));
  ui.change(
    "Select",
    "مسؤول التنفيذ / المستلم المعيّن",
    String(["sales", "collection"].includes(type) ? seller.id : producer.id),
  );
  ui.input("تاريخ بداية الهدف", "2026-12-01");
  ui.input("وقت بداية الهدف", "08:00");
  ui.input("تاريخ نهاية الهدف", "2026-12-31");
  ui.input("وقت نهاية الهدف", "20:30");
  if (type === "production")
    ui.change("Select", "المنتج المحفوظ للبند", product.id);
  if (type === "custom") {
    ui.change("Field", "اسم صنف التصنيع الخاص", "جوارب خاصة");
    ui.change("Select", "نوع صنف التصنيع الخاص", "رياضي");
  }
  if (type !== "collection") ui.change("Field", "درزن", "1.1");
  if (type === "sales") {
    ui.change("Field", "هدف المبيعات النقدية (ريال)", "100.25");
    ui.change("Field", "هدف المبيعات الآجلة (ريال)", "200.50");
  }
  if (type === "collection") {
    ui.change("Field", "هدف التحصيل النقدي (ريال)", "100.25");
    ui.change("Field", "هدف التحصيل بالتحويل (ريال)", "200.50");
  }
}
async function reviewSign(ui: ReturnType<typeof fixture>) {
  await ui.press("مراجعة الهدف قبل التوقيع");
  ui.change("Signature", undefined, signature);
}
const sendTitle = "توقيع وحفظ وإرسال الهدف للمدير العام";
const approveStep = { action: "goal.approve", actor: gm };

describe("actual monthly goal editor, electronic time and pair-safe quantities", () => {
  it("uses blank electronic date/time pickers, explicit real accounts, no manager/product preselection, and signs only after review", async () => {
    const ui = fixture();
    expect(find(ui.render(), "input", "تاريخ بداية الهدف").props.value).toBe(
      "",
    );
    expect(find(ui.render(), "input", "وقت بداية الهدف").props.type).toBe(
      "time",
    );
    expect(ui.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
    expect(
      find(ui.render(), "Select", "مُعدّ الخطة — الحساب الحالي").props.options,
    ).toEqual([{ label: preparer.name, value: "1" }]);
    expect(
      find(
        ui.render(),
        "Select",
        "المدير العام المعيّن للاعتماد",
      ).props.options.map((p: any) => p.value),
    ).toEqual(["", "2", "6"]);
    expect(
      find(ui.render(), "Select", "المنتج المحفوظ للبند").props.value,
    ).toBe("");
    await fill(ui);
    await reviewSign(ui);
    const rendered = ui.render();
    expect(
      rendered.findIndex((element) => element.type === "Signature"),
    ).toBeGreaterThan(
      rendered.findIndex(
        (element) => element.props["aria-label"] === "وقت نهاية الهدف",
      ),
    );
    expect(text(rendered)).toContain("0012");
    expect(text(rendered)).toContain("13 زوج");
    await ui.press(sendTitle);
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "goal.save",
      data: {
        preparerId: 1,
        generalManagerId: 2,
        assigneeId: 3,
        target: 13,
        startAt: "2026-12-01T08:00:00+03:00",
        endAt: "2026-12-31T20:30:00+03:00",
        lines: [{ pairs: 13, colorNumber: "0012" }],
      },
    });
    expect(text(ui.render())).toContain("تم الإرسال المؤكد");
    expect(
      ui.props.snapshot.records.find((row: OpRecord) => row.kind === "goal")
        .data.preparedAt,
    ).toBe(at);
    expect(ui.props.snapshot.movements).toEqual([]);
  });
  it("supports multiple saved and generic custom lines without artificial catalog/composition", async () => {
    const ui = fixture();
    await fill(ui);
    await ui.press("إضافة صنف للهدف");
    ui.change("Select", "طبيعة بند الهدف", "custom", 1);
    ui.change("Field", "اسم صنف التصنيع الخاص", "صنف خاص");
    ui.change("Select", "نوع صنف التصنيع الخاص", "شتوي");
    ui.change("Field", "درزن", "1.11", 1);
    expect(text(ui.render())).toContain("36 زوج إجمالًا");
    await reviewSign(ui);
    await ui.press(sendTitle);
    const data = ui.run.mock.calls[0][0].data;
    expect(data.lines).toHaveLength(2);
    expect(data.target).toBe(36);
    expect(data.lines[1]).toMatchObject({
      kind: "custom",
      name: "صنف خاص",
      type: "شتوي",
      size: "مقاسات مختلفة",
      color: "ألوان مختلفة",
      colorNumber: "",
      pairs: 23,
    });
    expect(data.lines[1].productId).toBeUndefined();
    expect(data.lines[1].yarnComposition).toBeUndefined();
  });
  it("custom-only goals accept multiple free lines without a catalog", async () => {
    const ui = fixture("goal-form", "MonthlyGoalForm", {
      goalType: "custom",
      snapshot: snapshot([], { productCatalog: [] }),
    });
    await fill(ui, "custom");
    expect(
      ui
        .render()
        .some((element) => element.props.label === "المنتج المحفوظ للبند"),
    ).toBe(false);
    expect(text(ui.render())).toContain("بدون رقم");
    await reviewSign(ui);
    await ui.press(sendTitle);
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it.each(["sales", "collection"])(
    "has independent %s financial targets and never requires a product",
    async (type) => {
      const ui = fixture("goal-form", "MonthlyGoalForm", { goalType: type });
      await fill(ui, type);
      await reviewSign(ui);
      await ui.press(sendTitle);
      const data = ui.run.mock.calls[0][0].data;
      expect(data.target).toBe(300.75);
      expect(data.lines).toBeUndefined();
      if (type === "sales")
        expect(data).toMatchObject({
          targetPairs: 13,
          cashSalesAmount: 100.25,
          creditSalesAmount: 200.5,
          targetSalesAmount: 300.75,
        });
      else
        expect(data).toMatchObject({
          cashCollectionAmount: 100.25,
          transferCollectionAmount: 200.5,
          targetCollectionAmount: 300.75,
        });
    },
  );
  it("rejects invalid dozens, missing time, reversed/equal periods, missing products and removes stale signatures after changes", async () => {
    const ui = fixture();
    await fill(ui);
    ui.change("Field", "درزن", "1.12");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(ui.run).not.toHaveBeenCalled();
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.change("Field", "درزن", "1.1");
    ui.input("وقت نهاية الهدف", "");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(text(ui.render())).toContain("اختر تاريخ ووقت");
    ui.input("وقت نهاية الهدف", "20:30");
    await reviewSign(ui);
    ui.change("Field", "اسم الهدف الشهري", "تعديل الاسم");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await reviewSign(ui);
    ui.props.snapshot.productCatalog = [{ ...product, version: 3 }];
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(text(ui.render())).toContain("إصداره");
  });
  it.each([undefined, true, {}, { record: product, idempotent: false }])(
    "retains reviewed fields and signature when response is not confirmed: %j",
    async (result) => {
      const ui = fixture();
      await fill(ui);
      await reviewSign(ui);
      ui.run.mockResolvedValueOnce(result);
      await ui.press(sendTitle);
      expect(find(ui.render(), "Signature").props.value).toBe(signature);
      expect(find(ui.render(), "Field", "اسم الهدف الشهري").props.value).toBe(
        "هدف ديسمبر",
      );
      expect(ui.close).not.toHaveBeenCalled();
      expect(text(ui.render())).toContain("تعذر تأكيد");
      expect(text(ui.render())).not.toContain("تم الإرسال المؤكد");
    },
  );
  it("keeps server failures and requires explicit missing contact details without writing users", async () => {
    const missing = { ...producer, phone: null, position: null };
    const ui = fixture("goal-form", "MonthlyGoalForm", {
      snapshot: snapshot([], {
        staff: staff.map((person) =>
          person.id === producer.id ? missing : person,
        ),
      }),
    });
    await fill(ui);
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(text(ui.render())).toContain("جوال ومنصب");
    ui.change("Field", "جوال مسؤول التنفيذ — غير مسجل بالحساب", "0500000999");
    ui.change("Field", "منصب مسؤول التنفيذ — غير مسجل بالحساب", "إنتاج");
    await reviewSign(ui);
    ui.run.mockRejectedValueOnce(new Error("فشل معزول"));
    await ui.press(sendTitle);
    expect(find(ui.render(), "Signature").props.value).toBe(signature);
    expect(text(ui.render())).toContain("فشل معزول");
    expect(ui.run.mock.calls[0][0].data.executionContact).toEqual({
      phone: "0500000999",
      position: "إنتاج",
    });
    expect(missing.phone).toBeNull();
  });
});

describe("monthly goal returned processing and stale editors", () => {
  it("edits a returned goal at the same reference and requires treatment before a fresh signed resubmission", async () => {
    const seeded = seed("production", [
      approveStep,
      {
        action: "goal.return",
        actor: producer,
        data: { notes: "راجع الكمية" },
      },
    ]);
    const ui = fixture("goal-form", "MonthlyGoalForm", {
      record: seeded.record,
      snapshot: snapshot(seeded.state.records, seeded.state),
    });
    ui.render();
    await settle();
    expect(find(ui.render(), "input", "وقت بداية الهدف").props.value).toBe(
      "08:00",
    );
    expect(find(ui.render(), "input", "وقت نهاية الهدف").props.value).toBe(
      "20:30",
    );
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(text(ui.render())).toContain("بيان معالجة");
    ui.change("Field", "درزن", "2");
    ui.change(
      "Field",
      "بيان المعالجة / سبب التعديل",
      "خُفض نطاق التنفيذ إلى الصنف المراجع",
    );
    await reviewSign(ui);
    ui.run.mockRejectedValueOnce(new Error("رفض نسخة معزول"));
    await ui.press("توقيع وإعادة إرسال الهدف للمدير العام");
    expect(find(ui.render(), "Signature").props.value).toBe(signature);
    expect(
      find(ui.render(), "Field", "بيان المعالجة / سبب التعديل").props.value,
    ).toContain("الصنف المراجع");
    await ui.press("توقيع وإعادة إرسال الهدف للمدير العام");
    expect(ui.props.record.reference).toBe(seeded.record.reference);
    expect(ui.props.record.status).toBe("pending_general_approval");
    expect(ui.props.record.data.target).toBe(24);
    expect(ui.props.record.data.generalApprovedContentVersion).toBeNull();
    expect(ui.props.record.data.receiptContentVersion).toBeNull();
    expect(
      ui.props.snapshot.events.filter(
        (event: model.OpEvent) => event.action === "goal.return",
      ),
    ).toHaveLength(1);
    expect(ui.props.record.data.contentVersion).toBe(
      seeded.record.data.contentVersion + 1,
    );
  });
  it("does not sign for a changed actor, record version, or current product version", async () => {
    const ui = fixture();
    await fill(ui);
    await reviewSign(ui);
    ui.setActor(admin);
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.setActor(preparer);
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    const seeded = seed();
    const edit = fixture("goal-form", "MonthlyGoalForm", {
      record: seeded.record,
      snapshot: snapshot(seeded.state.records, seeded.state),
    });
    edit.render();
    await settle();
    edit.change("Field", "بيان المعالجة / سبب التعديل", "مراجعة النسخة");
    await reviewSign(edit);
    edit.props.snapshot = {
      ...edit.props.snapshot,
      records: edit.props.snapshot.records.map((row: OpRecord) =>
        row.id === seeded.record.id
          ? { ...row, version: row.version + 1 }
          : row,
      ),
    };
    expect(edit.render().some((e) => e.type === "Signature")).toBe(false);
    await edit.press("مراجعة الهدف قبل التوقيع");
    expect(text(edit.render())).toContain("تغيرت نسخة الهدف");
    expect(edit.run).not.toHaveBeenCalled();
  });
  it("excludes ordinary production workers, the preparer and inactive accounts from execution choices", async () => {
    const extra = [
      { ...producer, id: 20, role: "user", name: "عامل إنتاج" },
      { ...producer, id: 21, isActive: 0, name: "مدير معطل" },
    ];
    const ui = fixture("goal-form", "MonthlyGoalForm", {
      snapshot: snapshot([], { staff: [...staff, ...extra] }),
    });
    const options = find(
      ui.render(),
      "Select",
      "مسؤول التنفيذ / المستلم المعيّن",
    ).props.options;
    expect(options.map((o: any) => o.value)).not.toContain("20");
    expect(options.map((o: any) => o.value)).not.toContain("21");
    expect(options.map((o: any) => o.value)).not.toContain(String(preparer.id));
    expect(options.map((o: any) => o.value)).toContain(String(producer.id));
    await fill(ui);
    ui.change("Select", "المدير العام المعيّن للاعتماد", String(unassigned.id));
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(text(ui.render())).toContain("المدير العام المخوّل");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("validates equal and reversed periods before exposing signature", async () => {
    const ui = fixture();
    await fill(ui);
    ui.input("تاريخ نهاية الهدف", "2026-12-01");
    ui.input("وقت نهاية الهدف", "08:00");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.input("وقت نهاية الهدف", "07:59");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("rejects negative or missing financial inputs but accepts explicit zero for a non-targeted category", async () => {
    const ui = fixture("goal-form", "MonthlyGoalForm", { goalType: "sales" });
    await fill(ui, "sales");
    ui.change("Field", "هدف المبيعات النقدية (ريال)", "-1");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.change("Field", "هدف المبيعات النقدية (ريال)", "");
    await ui.press("مراجعة الهدف قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.change("Field", "هدف المبيعات النقدية (ريال)", "0");
    await reviewSign(ui);
    await ui.press(sendTitle);
    expect(ui.run.mock.calls[0][0].data.targetSalesAmount).toBe(200.5);
  });
});

describe("shared executor eligibility contract in actual financial form", () => {
  it.each(["sales", "collection"])(
    "allows any eligible active staff member for %s without treating an arbitrary manager as GM",
    async (type) => {
      const ui = fixture("goal-form", "MonthlyGoalForm", { goalType: type });
      await fill(ui, type);
      const options = find(
        ui.render(),
        "Select",
        "مسؤول التنفيذ / المستلم المعيّن",
      ).props.options;
      expect(options.map((option: any) => option.value)).toContain(
        String(producer.id),
      );
      expect(options.map((option: any) => option.value)).not.toContain(
        String(gm.id),
      );
      ui.change(
        "Select",
        "مسؤول التنفيذ / المستلم المعيّن",
        String(producer.id),
      );
      await reviewSign(ui);
      await ui.press(sendTitle);
      expect(ui.run.mock.calls[0][0].data.assigneeId).toBe(producer.id);
      expect(
        ui.props.snapshot.records.find(
          (record: OpRecord) => record.kind === "goal",
        ).data.executionContact.phone,
      ).toBe(producer.phone);
    },
  );
});

describe("actual signed goal decisions and assigned actor boundaries", () => {
  function decisionFixture(
    actor: OpActor,
    steps: { action: string; actor: OpActor; data?: OpData }[] = [],
  ) {
    const seeded = seed("production", steps);
    return fixture(
      "goal-signing",
      "GoalManagerSigning",
      {
        record: seeded.record,
        snapshot: snapshot(seeded.state.records, seeded.state),
      },
      actor,
    );
  }
  it("keeps confirmed success visible in goal details when the accepted reply updates the record version", async () => {
    const seeded = seed();
    const ui = fixture("goal-details", "MonthlyGoalDetails", {
      record: seeded.record, snapshot: snapshot(seeded.state.records, seeded.state), onEdit: vi.fn(),
    }, gm);
    ui.render(); await settle();
    await ui.press("اعتماد المدير العام وإرسال للمستلم");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.version).toBe(seeded.record.version + 1);
    expect(ui.props.record.status).toBe("pending_executor_receipt");
    expect(text(ui.render())).toContain(`تم الإرسال — ${seeded.record.reference}`);
    expect(find(ui.render(), "Modal").props.visible).toBe(true);
  });
  it("only explicitly assigned GM/admin sees approval; no arbitrary manager or unassigned admin takeover", async () => {
    for (const actor of [producer, preparer, unassigned, admin]) {
      const ui = decisionFixture(actor);
      expect(
        ui
          .render()
          .some((e) => e.props.title === "اعتماد المدير العام وإرسال للمستلم"),
      ).toBe(false);
    }
    const ui = decisionFixture(gm);
    ui.render();
    await settle();
    await ui.press("اعتماد المدير العام وإرسال للمستلم");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "goal.approve",
      id: ui.props.record.id,
    });
    expect(ui.props.record.status).toBe("pending_executor_receipt");
  });
  it("executor return requires notes before signature and keeps both on command failure", async () => {
    const ui = decisionFixture(producer, [approveStep]);
    ui.render();
    await settle();
    await ui.press("إعادة الهدف للمُعدّ للمعالجة");
    await ui.press("مراجعة القرار قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    expect(text(ui.render())).toContain("إلزامية");
    ui.change("Field", "ملاحظات القرار — إلزامية", "تعديل المستهدف");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    ui.run.mockResolvedValueOnce({});
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(find(ui.render(), "Signature").props.value).toBe(signature);
    expect(
      find(ui.render(), "Field", "ملاحظات القرار — إلزامية").props.value,
    ).toBe("تعديل المستهدف");
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.status).toBe("returned_to_preparer");
    expect(ui.props.record.data.returnNotes).toBe("تعديل المستهدف");
  });
  it("supports marketing dispute then assigned GM resolution without implying final receipt", async () => {
    const returned = [
      approveStep,
      {
        action: "goal.return",
        actor: producer,
        data: { notes: "غير قابل للتنفيذ" },
      },
    ];
    const ui = decisionFixture(preparer, returned);
    ui.render();
    await settle();
    await ui.press("اعتراض مدير التسويق ورفعه للمدير العام");
    ui.change("Field", "ملاحظات القرار — إلزامية", "مبررات الخطة");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.status).toBe("pending_general_resolution");
    ui.setActor(gm);
    ui.render();
    await settle();
    await ui.press("حسم خلاف الهدف — المدير العام");
    ui.change("Field", "ملاحظات القرار — إلزامية", "قرار التنفيذ");
    await ui.press("مراجعة القرار قبل التوقيع");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.change("Select", "قرار المدير العام في الخلاف", "execute");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.status).toBe("pending_executor_receipt");
    expect(ui.props.record.data.finalSavedAt).toBeNull();
  });
  it("GM revise resolution returns to preparer and changing decision invalidates the prior signature", async () => {
    const ui = decisionFixture(gm, [
      approveStep,
      { action: "goal.return", actor: producer, data: { notes: "راجع الخطة" } },
      {
        action: "goal.dispute",
        actor: preparer,
        data: { notes: "اعتراض مسبب" },
      },
    ]);
    ui.render();
    await settle();
    await ui.press("حسم خلاف الهدف — المدير العام");
    ui.change("Field", "ملاحظات القرار — إلزامية", "تعديل الخطة أولًا");
    ui.change("Select", "قرار المدير العام في الخلاف", "execute");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    ui.change("Select", "قرار المدير العام في الخلاف", "revise");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.status).toBe("returned_to_preparer");
    expect(ui.props.record.data.pendingActorId).toBe(preparer.id);
    expect(ui.props.record.data.finalSavedAt).toBeNull();
  });
  it("final receive is independent and can only be signed by assigned executor", async () => {
    const denied = decisionFixture(unassigned, [approveStep]);
    expect(
      denied
        .render()
        .some((e) => e.props.title === "تم الاستلام والموافقة — الحفظ النهائي"),
    ).toBe(false);
    const ui = decisionFixture(producer, [approveStep]);
    ui.render();
    await settle();
    await ui.press("تم الاستلام والموافقة — الحفظ النهائي");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    await ui.press("توقيع وتأكيد قرار الهدف");
    expect(ui.props.record.status).toBe("received");
    expect(ui.props.record.data.finalSavedAt).toBe(at);
  });
  it("invalidates signed decisions on notes, account and record version changes", async () => {
    const ui = decisionFixture(gm);
    ui.render();
    await settle();
    await ui.press("اعتماد المدير العام وإرسال للمستلم");
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    ui.change("Field", "ملاحظات القرار — اختيارية", "رأي جديد");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    ui.props.record = {
      ...ui.props.record,
      version: ui.props.record.version + 1,
    };
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    await ui.press("مراجعة القرار قبل التوقيع");
    ui.change("Signature", undefined, signature);
    ui.setActor(admin);
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    ui.setActor(gm);
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
  });
});

describe("actual monthly goals workspace, progress and preserved historical path", () => {
  it("uses horizontal compact RTL tabs and does not auto-create/approve/receive a goal", async () => {
    const ui = fixture("planning", "PlanningPanel");
    const elements = ui.render();
    expect(find(elements, "ScrollView").props.horizontal).toBe(true);
    expect(ui.run).not.toHaveBeenCalled();
    expect(elements.some((e) => e.props.title === "أهداف الإنتاج")).toBe(true);
    expect(elements.some((e) => e.props.title === "أهداف المبيعات")).toBe(true);
    await ui.press("إعداد هدف شهري");
    expect(
      ui
        .render()
        .some((e) => e.props.accessibilityLabel === "نموذج الهدف الشهري"),
    ).toBe(true);
  });
  it("shows assigned current action, server timeline, GM view, production response and all metrics", async () => {
    const seeded = seed("production", [
      approveStep,
      {
        action: "goal.return",
        actor: producer,
        data: { notes: "سبب الإنتاج" },
      },
    ]);
    const ui = fixture("goal-details", "MonthlyGoalDetails", {
      record: seeded.record,
      snapshot: snapshot(seeded.state.records, seeded.state),
      onEdit: vi.fn(),
    });
    expect(text(ui.render())).toContain("مُعد الخطة");
    expect(text(ui.render())).toContain("سبب الإنتاج");
    expect(text(ui.render())).toContain("الزيادة:");
    await ui.press("عرض السجل الزمني والتوقيعات (3)");
    expect(text(ui.render())).toContain("اعتماد المدير العام");
    expect(
      ui.render().filter((e) => e.type === "Image").length,
    ).toBeGreaterThan(2);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("only exposes legacy edit explicitly in its own tab without silently converting or creating v2", async () => {
    const legacy: OpRecord = {
      ...product,
      kind: "goal",
      id: "old-goal",
      reference: "G-OLD",
      ownerId: preparer.id,
      data: {
        goalType: "sales",
        name: "هدف قديم",
        size: "M",
        color: "أبيض",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
        assigneeId: seller.id,
        target: 200,
      },
    };
    const ui = fixture("planning", "PlanningPanel", {
      snapshot: snapshot([legacy]),
    });
    expect(text(ui.render())).not.toContain("هدف قديم");
    await ui.press("الأهداف السابقة (1)");
    expect(text(ui.render())).toContain("هدف قديم");
    expect(ui.render().some((e) => e.type === "Signature")).toBe(false);
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تعديل الهدف");
    expect(find(ui.render(), "Field", "اسم المنتج / الهدف").props.value).toBe(
      "هدف قديم",
    );
    expect(
      ui.props.snapshot.records.find((row: OpRecord) => row.id === "old-goal")
        .data.goalWorkflowVersion,
    ).toBeUndefined();
  });
  it("assigned read-only sales executor cannot open a new editor and account switch discards prior form", async () => {
    const ui = fixture("planning", "PlanningPanel");
    ui.render();
    await settle();
    await ui.press("إعداد هدف شهري");
    ui.change("Field", "اسم الهدف الشهري", "مسودة خاصة");
    ui.setActor(seller);
    ui.render();
    await settle();
    expect(ui.render().some((e) => e.props.title === "إعداد هدف شهري")).toBe(
      false,
    );
    expect(ui.render().some((e) => e.props.label === "اسم الهدف الشهري")).toBe(
      false,
    );
  });
});
