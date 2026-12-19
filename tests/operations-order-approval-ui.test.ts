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
import * as media from "../shared/operations-order-media";
import * as materials from "../shared/operations-materials";
import * as yarnCustody from "../shared/operations-yarn-custody";
import * as cascade from "../shared/operations-order-cascade";
import * as cascadeResponse from "../shared/operations-order-cascade-response";
import * as reportDateInput from "../shared/report-date-input";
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
const at = "2026-12-19T12:00:00.000Z";
const decisionSignature = "data:image/png;base64,c2lnbmVk";
const admin: OpActor = { id: 1, name: "الأدمن", role: "admin", isActive: 1 };
const creator: OpActor = {
  id: 3,
  name: "منشئ الطلب",
  role: "user",
  department: "sales",
  isActive: 1,
};
const producer: OpActor = {
  id: 2,
  name: "مدير الإنتاج المعيّن",
  role: "manager",
  department: "production",
  isActive: 1,
};
const reviewer: OpActor = {
  id: 4,
  name: "مدير التسويق والمبيعات المعيّن",
  role: "manager",
  department: "sales",
  isActive: 1,
};
const product: OpRecord = {
  id: "product-approval",
  reference: "PRODUCT-1",
  kind: "product",
  status: "active",
  version: 2,
  ownerId: 1,
  assigneeId: null,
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
  },
};
function pending(overrides: Partial<OpRecord> = {}): OpRecord {
  return {
    id: "approval-order",
    reference: "PO-APPROVAL",
    kind: "production_order",
    status: "pending_approval",
    ownerId: creator.id,
    assigneeId: reviewer.id,
    version: 3,
    createdAt: at,
    updatedAt: at,
    data: {
      ...product.data,
      productId: product.id,
      productVersion: product.version,
      pairs: 12,
      source: "warehouse",
      orderKind: "product",
      dueAt: "2026-12-22T11:30:00.000Z",
      customer: { name: "عميل الاعتماد", phone: "0500000000" },
      attachments: [
        { key: "private/operations/design.pdf", name: "التصميم.pdf" },
      ],
      approvalWorkflowVersion: 1,
      approvalCycle: 2,
      approvalManagerId: reviewer.id,
      productionAssigneeId: producer.id,
      approvalSubmittedAt: at,
      sendCount: 0,
    },
    ...overrides,
  };
}
function approved(
  current = pending(),
  signature = decisionSignature,
): OpRecord {
  return {
    ...current,
    status: "sent",
    assigneeId: producer.id,
    version: current.version + 1,
    data: {
      ...current.data,
      approvedAt: at,
      approvedBy: reviewer.id,
      approvedByName: reviewer.name,
      approvalSignature: signature,
      approvalNotes: "ملاحظة المراجعة",
      approvedCycle: current.data.approvalCycle,
      approvedVersion: current.version,
      productionAssigneeId: producer.id,
      sentAt: at,
      sendCount: 1,
    },
  };
}
function returned(
  current = pending(),
  signature = decisionSignature,
): OpRecord {
  return {
    ...current,
    status: "approval_returned",
    assigneeId: creator.id,
    version: current.version + 1,
    data: {
      ...current.data,
      approvalReturnReason: "عدّل المقاس",
      approvalReturnNotes: "ملاحظة المراجعة",
      approvalReturnedAt: at,
      approvalReturnedBy: reviewer.id,
      approvalReturnedByName: reviewer.name,
      approvalReturnSignature: signature,
      approvalReturnedCycle: current.data.approvalCycle,
    },
  };
}
function snapshot(
  records: OpRecord[] = [],
  overrides: Partial<OpSnapshot> = {},
): OpSnapshot {
  return {
    revision: 1,
    records,
    movements: [],
    events: [],
    permissions: ["orders", "production"],
    staff: [producer, creator, reviewer],
    orderApprovalManagers: [reviewer],
    productCatalog: [product],
    serverTime: at,
    ...overrides,
  };
}

// Same VM hook runner as operations-product-ui. Only platform/UI/file/auth boundaries
// are inert. Approval, orders, inbox, detail, deletion, helpers and useAction are actual.
const transpiled = new Map<string, string>();
function harness(actor: OpActor = reviewer) {
  const hooks = new Map<string, any[]>();
  const cache: Record<string, any> = {};
  let current: any[] = [],
    cursor = 0;
  const react = {
    ...React,
    useState(initial: any) {
      const list = current,
        index = cursor++;
      if (!(index in list))
        list[index] = typeof initial === "function" ? initial() : initial;
      return [
        list[index],
        (next: any) => {
          list[index] = typeof next === "function" ? next(list[index]) : next;
        },
      ];
    },
    useRef(initial: any) {
      const index = cursor++;
      if (!(index in current)) current[index] = { current: initial };
      return current[index];
    },
    useEffect() {},
  };
  const printHtml = vi.fn(),
    printRecords = vi.fn(),
    push = vi.fn(),
    openFile = vi.fn();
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
      TouchableOpacity: "TouchableOpacity",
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
    "expo-router": { useRouter: () => ({ push }) },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "@react-native-community/datetimepicker": { default: "DateTimePicker" },
    "../../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "../../lib/operations-client": { openOperationsFile: openFile },
    "../../shared/operations-model": model,
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-input": input,
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-quantity": quantity,
    "../../shared/operations-order-receipt": receipt,
    "../../shared/operations-order-approval": approval,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-order-media": media,
    "../../shared/operations-materials": materials,
    "../../shared/operations-yarn-custody": yarnCustody,
    "../../shared/operations-order-cascade": cascade,
    "../../shared/operations-order-cascade-response": cascadeResponse,
    "../../shared/operations-engine": { isRecordVoided, operationDepartment },
    "../shared/report-date-input": reportDateInput,
    "../operations-ui": {
      ...Object.fromEntries(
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
      ),
      palette: {
        primary: "green",
        border: "gray",
        accent: "gold",
        danger: "red",
      },
      printHtml,
      printRecords,
    },
  };
  function load(name: string): any {
    if (cache[name]) return cache[name];
    const exports: Record<string, any> = {};
    cache[name] = exports;
    let code = transpiled.get(name);
    if (!code) {
      code = ts.transpileModule(
        readFileSync(
          new URL(
            `../components/operations-production/${name}.tsx`,
            import.meta.url,
          ),
          "utf8",
        ),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
          },
        },
      ).outputText;
      if (name === "orders")
        code +=
          "\nexports.OrderForm = OrderForm; exports.OrderCard = OrderCard;";
      transpiled.set(name, code);
    }
    runInNewContext(
      code,
      {
        exports,
        Error,
        Date,
        crypto: { randomUUID: () => "approval-ui-key" },
        require: (dependency: string) => {
          if (dependency in deps) return deps[dependency];
          if (
            [
              "./common",
              "./orders",
              "./order-approval",
              "./yarn",
              "./order-details",
              "./materials-request",
              "./order-composition",
              "./order-quantity",
              "./order-deletion",
              "./product-catalog",
              "../date-field",
              "../time-field",
            ].includes(dependency)
          )
            return load(
              dependency.startsWith("../") ? dependency : dependency.slice(2),
            );
          throw new Error(`Unexpected approval UI dependency: ${dependency}`);
        },
      },
      { filename: `${name}.approval-ui.js` },
    );
    return exports;
  }
  function render(Component: any, props: any) {
    const elements: React.ReactElement<any>[] = [];
    const visited = new Set<string>();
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
    for (const key of hooks.keys()) if (!visited.has(key)) hooks.delete(key);
    return elements;
  }
  return {
    load,
    render,
    printHtml,
    printRecords,
    push,
    openFile,
    setActor: (next: OpActor) => {
      actor = next;
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function button(elements: React.ReactElement<any>[], title: string) {
  const found = elements.find(
    (element) => element.type === "Button" && element.props.title === title,
  );
  expect(found, `Button: ${title}`).toBeDefined();
  return found!;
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
        element.props.text ??
        (element.type === "Text" ? flatten(element.props.children) : ""),
    )
    .join("\n");
}
const success = (elements: React.ReactElement<any>[]) =>
  elements.filter(
    (element) => element.type === "Notice" && element.props.tone === "success",
  );
const modals = (elements: React.ReactElement<any>[]) =>
  elements.filter(
    (element) => element.type === "Modal" && element.props.visible,
  );
const decisions = (elements: React.ReactElement<any>[]) =>
  elements.filter(
    (element) =>
      element.type === "Button" &&
      ["اعتماد وإرسال إلى مدير الإنتاج", "رفض وإعادة للمرسل"].includes(
        element.props.title,
      ),
  );
function fixture(
  actor = reviewer,
  record = pending(),
  component = "OrderApprovalDecision",
  module = "order-approval",
) {
  const ui = harness(actor);
  const run = vi.fn(
    async (_command: OpCommand): Promise<any> => ({
      record: approved(record),
      idempotent: false,
    }),
  );
  const onDecided = vi.fn();
  const props = {
    record,
    snapshot: snapshot([record]),
    run,
    busy: false,
    onDecided,
  };
  const render = () => ui.render(ui.load(module)[component], props);
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const press = async (title: string) => {
    button(render(), title).props.onPress();
    await settle();
  };
  return { ...ui, props, run, onDecided, render, change, press };
}
async function signedDecision(ui: ReturnType<typeof fixture>, reject = false) {
  await ui.press(
    reject ? "رفض وإعادة للمرسل" : "اعتماد وإرسال إلى مدير الإنتاج",
  );
  if (reject) ui.change("Field", "سبب رفض أمر الإنتاج", "عدّل المقاس");
  ui.change(
    "Field",
    "ملاحظات مدير التسويق والمبيعات (اختياري)",
    "ملاحظة المراجعة",
  );
  ui.change("Signature", undefined, decisionSignature);
}
function formFixture(panel = false) {
  const ui = harness(creator);
  const run = vi.fn(
    async (_command: OpCommand): Promise<any> => ({
      record: pending(),
      idempotent: false,
    }),
  );
  const onSaved = vi.fn();
  const props = { snapshot: snapshot(), run, busy: false, onSaved };
  const render = () =>
    ui.render(ui.load("orders")[panel ? "OrdersPanel" : "OrderForm"], props);
  const change = (type: string, label: string | undefined, value: any) =>
    control(render(), type, label).props.onChange(value);
  const press = async (title: string) => {
    button(render(), title).props.onPress();
    await settle();
  };
  const fill = () => {
    change("Field", "بحث عن منتج محفوظ", "جوارب");
    change("Select", "المنتج المحفوظ", product.id);
    change("Field", "زوج", "12");
    control(render(), "input").props.onChange({
      currentTarget: { value: "2026-12-22" },
    });
    render()
      .find(
        (element) => element.type === "input" && element.props.type === "time",
      )!
      .props.onChange({ currentTarget: { value: "14:30" } });
    change("Field", "اسم العميل", "عميل الاعتماد");
    change("Field", "رقم الجوال", "0500000000");
    change("Attachments", undefined, pending().data.attachments);
    change("Select", "مدير الإنتاج المستلم بعد التعميد", String(producer.id));
    change("Signature", undefined, "توقيع الإنشاء");
  };
  return { ...ui, props, run, onSaved, render, change, press, fill };
}

describe("actual new-order approval form and recipient confirmation", () => {
  it("orders reviewer before the future production recipient and accepts a pending_approval server reply", async () => {
    const ui = formFixture();
    ui.fill();
    const elements = ui.render();
    expect(
      elements.indexOf(
        control(elements, "Select", "مدير التسويق والمبيعات المعتمِد"),
      ),
    ).toBeLessThan(
      elements.indexOf(
        control(elements, "Select", "مدير الإنتاج المستلم بعد التعميد"),
      ),
    );
    expect(text(elements)).toContain("لا يصل إلى مدير الإنتاج إلا بعد تعميد");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("حفظ وإرسال للتعميد");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.submit",
      data: {
        approvalManagerId: reviewer.id,
        productionAssigneeId: producer.id,
        signature: "توقيع الإنشاء",
      },
    });
    expect(ui.onSaved).toHaveBeenCalledWith(pending());
  });
  it("shows a separate confirmation naming marketing, not a production delivery", async () => {
    const ui = formFixture(true);
    await ui.press("أمر إنتاج جديد");
    ui.fill();
    expect(modals(ui.render())).toHaveLength(0);
    await ui.press("حفظ وإرسال للتعميد");
    expect(modals(ui.render())).toHaveLength(1);
    expect(text(ui.render())).toContain(`المستلم: ${reviewer.name}`);
    expect(text(ui.render())).toContain("لم يُرسل إلى الإنتاج بعد");
    expect(text(ui.render())).not.toContain("إرساله إلى مدير الإنتاج.");
    await ui.press("إغلاق تأكيد الإرسال");
    expect(modals(ui.render())).toHaveLength(0);
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.push).not.toHaveBeenCalled();
  });
  it("uses the trusted directory only, never an admin or generic staff fallback", async () => {
    for (const directory of [undefined, []]) {
      const ui = formFixture();
      ui.props.snapshot = snapshot([], {
        staff: [admin, producer, reviewer],
        orderApprovalManagers: directory,
      });
      ui.fill();
      expect(
        control(ui.render(), "Select", "مدير التسويق والمبيعات المعتمِد").props
          .options,
      ).toHaveLength(1);
      await ui.press("حفظ وإرسال للتعميد");
      expect(ui.run).not.toHaveBeenCalled();
      expect(ui.onSaved).not.toHaveBeenCalled();
      expect(text(ui.render())).toContain(
        "لا يوجد مدير تسويق ومبيعات نشط مخول",
      );
    }
  });
  it("requires an explicit reviewer when several eligible managers exist", async () => {
    const ui = formFixture();
    ui.props.snapshot.orderApprovalManagers = [
      reviewer,
      { ...reviewer, id: 7, name: "مشرف مبيعات ثانٍ", role: "supervisor" },
    ];
    ui.fill();
    await ui.press("حفظ وإرسال للتعميد");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Select", "مدير التسويق والمبيعات المعتمِد", "7");
    expect(control(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, "توقيع جديد");
    ui.run.mockResolvedValueOnce({
      record: pending({
        assigneeId: 7,
        data: { ...pending().data, approvalManagerId: 7 },
      }),
      idempotent: false,
    });
    await ui.press("حفظ وإرسال للتعميد");
    expect(ui.run.mock.calls[0][0].data.approvalManagerId).toBe(7);
  });
  it.each(["sent", "missing", "bad-reviewer", "old-receipt"])(
    "preserves the new form and avoids confirmation on incomplete reply %s",
    async (fault) => {
      const ui = formFixture(true);
      await ui.press("أمر إنتاج جديد");
      ui.fill();
      const saved = pending();
      if (fault === "sent") saved.status = "sent";
      if (fault === "bad-reviewer") saved.assigneeId = producer.id;
      if (fault === "old-receipt")
        Object.assign(saved.data, {
          receivedAt: at,
          receivedBy: producer.id,
          receivedSendCount: saved.data.sendCount,
        });
      ui.run.mockResolvedValueOnce(
        fault === "missing" ? undefined : { record: saved, idempotent: false },
      );
      await ui.press("حفظ وإرسال للتعميد");
      expect(modals(ui.render())).toHaveLength(0);
      expect(control(ui.render(), "Signature").props.value).toBe(
        "توقيع الإنشاء",
      );
      expect(control(ui.render(), "Field", "اسم العميل").props.value).toBe(
        "عميل الاعتماد",
      );
      expect(text(ui.render())).not.toContain("تم حفظ PO-APPROVAL");
    },
  );
});

describe("actual assigned marketing review, signed final step and receipts", () => {
  it("opening and choosing either review action does no write; approve exists only at the final step", async () => {
    const ui = fixture();
    expect(decisions(ui.render())).toHaveLength(2);
    expect(ui.run).not.toHaveBeenCalled();
    expect(
      ui
        .render()
        .some(
          (element) => element.props.title === "تأكيد التعميد والإرسال للإنتاج",
        ),
    ).toBe(false);
    await ui.press("اعتماد وإرسال إلى مدير الإنتاج");
    expect(text(ui.render())).toContain("الخطوة الأخيرة");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("إلغاء قرار المراجعة");
    await ui.press("رفض وإعادة للمرسل");
    expect(ui.run).not.toHaveBeenCalled();
    expect(ui.onDecided).not.toHaveBeenCalled();
    expect(success(ui.render())).toHaveLength(0);
  });
  it.each([
    ["unassigned admin", admin],
    ["assigned admin", { ...admin, id: reviewer.id }],
    ["ordinary salesperson", { ...reviewer, role: "user" }],
    ["unassigned manager", { ...reviewer, id: 8 }],
    ["inactive manager", { ...reviewer, isActive: 0 }],
    ["production manager", producer],
  ])("does not expose decisions to %s", (_name, actor) => {
    const ui = fixture(actor as OpActor);
    expect(decisions(ui.render())).toHaveLength(0);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("allows the assigned eligible supervisor, but not a manager absent from the trusted directory", () => {
    const ui = fixture({ ...reviewer, role: "supervisor" });
    expect(decisions(ui.render())).toHaveLength(2);
    ui.props.snapshot.orderApprovalManagers = [];
    expect(decisions(ui.render())).toHaveLength(0);
    expect(ui.run).not.toHaveBeenCalled();
  });
  it.each(["batch", "yarn_request"])(
    "blocks decisions when accounting snapshot contains actual %s effects",
    (kind) => {
      const ui = fixture();
      const effect = {
        ...pending(),
        id: "effect",
        kind,
        status: "sent",
        data: { orderId: pending().id, productionOrderId: pending().id },
      } as OpRecord;
      Object.assign(ui.props, {
        accountingSnapshot: snapshot([pending(), effect]),
      });
      expect(decisions(ui.render())).toHaveLength(0);
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it("requires a signature for approval and both nonblank reason and signature for rejection", async () => {
    const ui = fixture();
    await ui.press("اعتماد وإرسال إلى مدير الإنتاج");
    await ui.press("تأكيد التعميد والإرسال للإنتاج");
    expect(text(ui.render())).toContain("التوقيع مطلوب");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("رفض وإعادة للمرسل");
    ui.change("Field", "سبب رفض أمر الإنتاج", "   ");
    ui.change("Signature", undefined, decisionSignature);
    await ui.press("تأكيد الرفض والإعادة للمرسل");
    expect(text(ui.render())).toContain("سبب الرفض مطلوب");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "سبب رفض أمر الإنتاج", "عدّل المقاس");
    await ui.press("تأكيد الرفض والإعادة للمرسل");
    expect(text(ui.render())).toContain("التوقيع مطلوب");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it.each(["سبب رفض أمر الإنتاج", "ملاحظات مدير التسويق والمبيعات (اختياري)"])(
    "changing %s invalidates the decision signature",
    async (label) => {
      const ui = fixture();
      await signedDecision(ui, true);
      ui.change("Field", label, "تعديل بعد التوقيع");
      expect(control(ui.render(), "Signature").props.value).toBe("");
      await ui.press("تأكيد الرفض والإعادة للمرسل");
      expect(ui.run).not.toHaveBeenCalled();
    },
  );
  it("approves once on final confirmation with id/version, records no receipt and leaves production receipt separate", async () => {
    const ui = fixture();
    await signedDecision(ui);
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تأكيد التعميد والإرسال للإنتاج");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.approve",
      id: pending().id,
      version: pending().version,
      data: { signature: decisionSignature, notes: "ملاحظة المراجعة" },
    });
    expect(ui.onDecided).toHaveBeenCalledWith(approved(), false);
    expect(success(ui.render())).toHaveLength(1);
    expect(
      ui.run.mock.calls.some(([command]) => command.action === "order.receive"),
    ).toBe(false);
    const production = fixture(
      producer,
      approved(),
      "ProductionOrderInboxCard",
      "yarn",
    );
    expect(
      button(production.render(), "تم الاستلام والموافقة").props.disabled,
    ).toBe(false);
    expect(
      production
        .render()
        .some(
          (element) =>
            element.type === "Button" &&
            /بدء التنفيذ/.test(element.props.title) &&
            !element.props.disabled,
        ),
    ).toBe(false);
    expect(production.run).not.toHaveBeenCalled();
  });
  it("rejects only at final confirmation and returns the same reference, reason, notes and signed cycle", async () => {
    const ui = fixture();
    await signedDecision(ui, true);
    ui.run.mockResolvedValueOnce({ record: returned(), idempotent: false });
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تأكيد الرفض والإعادة للمرسل");
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.reject",
      id: pending().id,
      version: pending().version,
      data: {
        reason: "عدّل المقاس",
        notes: "ملاحظة المراجعة",
        signature: decisionSignature,
      },
    });
    expect(ui.onDecided).toHaveBeenCalledWith(returned(), false);
    expect(success(ui.render())).toHaveLength(1);
  });
  it.each([false, true])(
    "locks a pending decision without claiming success; rejection=%s",
    async (reject) => {
      const ui = fixture();
      await signedDecision(ui, reject);
      let finish!: (result: any) => void;
      ui.run.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const title = reject
        ? "تأكيد الرفض والإعادة للمرسل"
        : "تأكيد التعميد والإرسال للإنتاج";
      const confirm = button(ui.render(), title).props.onPress;
      confirm();
      confirm();
      expect(ui.run).toHaveBeenCalledOnce();
      expect(button(ui.render(), title).props.disabled).toBe(true);
      expect(success(ui.render())).toHaveLength(0);
      expect(ui.onDecided).not.toHaveBeenCalled();
      expect(control(ui.render(), "Signature").props.value).toBe(
        decisionSignature,
      );
      finish({ record: reject ? returned() : approved(), idempotent: false });
      await settle();
      expect(ui.onDecided).toHaveBeenCalledOnce();
    },
  );
  it.each([false, true])(
    "ignores late decision success after an account switch, including switching back; rejection=%s",
    async (reject) => {
      const ui = fixture();
      await signedDecision(ui, reject);
      let finish!: (result: any) => void;
      ui.run.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await ui.press(
        reject
          ? "تأكيد الرفض والإعادة للمرسل"
          : "تأكيد التعميد والإرسال للإنتاج",
      );
      ui.setActor(admin);
      expect(decisions(ui.render())).toHaveLength(0);
      ui.setActor(reviewer);
      ui.render();
      finish({ record: reject ? returned() : approved(), idempotent: false });
      await settle();
      expect(ui.onDecided).not.toHaveBeenCalled();
      expect(success(ui.render())).toHaveLength(0);
      expect(control(ui.render(), "Signature").props.value).toBe(
        decisionSignature,
      );
      expect(ui.run).toHaveBeenCalledOnce();
      expect(text(ui.render())).toContain("تغير الحساب");
    },
  );
  it("requires a fresh review and signature after the pending order version changes", async () => {
    const ui = fixture();
    await signedDecision(ui);
    ui.props.record = {
      ...ui.props.record,
      version: ui.props.record.version + 1,
    };
    ui.render();
    await ui.press("تأكيد التعميد والإرسال للإنتاج");
    expect(ui.run).not.toHaveBeenCalled();
    expect(ui.onDecided).not.toHaveBeenCalled();
    expect(text(ui.render())).toContain("تغيرت نسخة الأمر");
    await ui.press("اعتماد وإرسال إلى مدير الإنتاج");
    expect(control(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, decisionSignature);
    ui.run.mockResolvedValueOnce({
      record: approved(ui.props.record),
      idempotent: false,
    });
    await ui.press("تأكيد التعميد والإرسال للإنتاج");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.onDecided).toHaveBeenCalledOnce();
  });
  it.each([
    "network",
    "missing",
    "missing-idempotency",
    "wrong-id",
    "old-version",
    "wrong-cycle",
    "wrong-actor",
    "wrong-signature",
    "received",
  ])(
    "keeps approval inputs and never reports success for %s",
    async (fault) => {
      const ui = fixture();
      await signedDecision(ui);
      const saved = approved();
      if (fault === "wrong-id") saved.id = "other-order";
      if (fault === "old-version") saved.version = pending().version;
      if (fault === "wrong-cycle") saved.data.approvedCycle = 1;
      if (fault === "wrong-actor") saved.data.approvedBy = admin.id;
      if (fault === "wrong-signature") saved.data.approvalSignature = "other";
      if (fault === "received")
        Object.assign(saved.data, {
          receivedAt: at,
          receivedBy: producer.id,
          receiveSignature: "استلام",
        });
      if (fault === "network")
        ui.run.mockRejectedValueOnce(new Error("تعذر الاتصال"));
      else
        ui.run.mockResolvedValueOnce(
          fault === "missing"
            ? undefined
            : {
                record: saved,
                ...(fault === "missing-idempotency"
                  ? {}
                  : { idempotent: false }),
              },
        );
      await ui.press("تأكيد التعميد والإرسال للإنتاج");
      expect(success(ui.render())).toHaveLength(0);
      expect(ui.onDecided).not.toHaveBeenCalled();
      expect(control(ui.render(), "Signature").props.value).toBe(
        decisionSignature,
      );
      expect(
        control(
          ui.render(),
          "Field",
          "ملاحظات مدير التسويق والمبيعات (اختياري)",
        ).props.value,
      ).toBe("ملاحظة المراجعة");
    },
  );
  it.each([
    "missing-time",
    "wrong-owner",
    "wrong-reason",
    "wrong-signature",
    "wrong-cycle",
  ])(
    "keeps rejection inputs on an incomplete or mismatched receipt: %s",
    async (fault) => {
      const ui = fixture();
      await signedDecision(ui, true);
      const saved = returned();
      if (fault === "missing-time") delete saved.data.approvalReturnedAt;
      if (fault === "wrong-owner") saved.assigneeId = producer.id;
      if (fault === "wrong-reason") saved.data.approvalReturnReason = "سبب آخر";
      if (fault === "wrong-signature")
        saved.data.approvalReturnSignature = "آخر";
      if (fault === "wrong-cycle") saved.data.approvalReturnedCycle = 1;
      ui.run.mockResolvedValueOnce({ record: saved, idempotent: false });
      await ui.press("تأكيد الرفض والإعادة للمرسل");
      expect(success(ui.render())).toHaveLength(0);
      expect(ui.onDecided).not.toHaveBeenCalled();
      expect(
        control(ui.render(), "Field", "سبب رفض أمر الإنتاج").props.value,
      ).toBe("عدّل المقاس");
      expect(control(ui.render(), "Signature").props.value).toBe(
        decisionSignature,
      );
    },
  );
  it.each([false, true])(
    "acknowledges an idempotent decision receipt without repeating the operation; rejection=%s",
    async (reject) => {
      const ui = fixture();
      await signedDecision(ui, reject);
      ui.run.mockResolvedValueOnce({
        record: reject ? returned() : approved(),
        idempotent: true,
      });
      await ui.press(
        reject
          ? "تأكيد الرفض والإعادة للمرسل"
          : "تأكيد التعميد والإرسال للإنتاج",
      );
      expect(ui.onDecided).toHaveBeenCalledWith(
        reject ? returned() : approved(),
        true,
      );
      expect(ui.run).toHaveBeenCalledOnce();
      expect(text(ui.render())).toContain("تم تنفيذه مسبقًا");
      expect(text(ui.render())).not.toContain("تم رفض الأمر وإعادته");
    },
  );
});

describe("actual pre-approval inbox, returned processing, filing and legacy", () => {
  it.each([
    pending(),
    returned(),
    pending({
      status: "filed",
      data: {
        ...pending().data,
        filingStage: "approval",
        filingReason: "لن ينفذ",
      },
    }),
  ])(
    "offers no production receipt, execution or materials before approval: $status",
    (current) => {
      for (const actor of [producer, admin, reviewer]) {
        const ui = fixture(actor, current, "ProductionOrderInboxCard", "yarn");
        expect(
          ui
            .render()
            .filter(
              (element) =>
                element.type === "Button" &&
                /تم الاستلام والموافقة|تعديل والإعادة|تأكيد استلام|بدء التنفيذ|طلب المواد/.test(
                  element.props.title,
                ),
            ),
        ).toHaveLength(0);
        expect(ui.run).not.toHaveBeenCalled();
        expect(ui.push).not.toHaveBeenCalled();
      }
    },
  );
  it("restricts returned editing, resending and filing to the creator rather than production or reviewer", () => {
    for (const actor of [producer, reviewer, { ...creator, id: 9 }]) {
      const ui = fixture(actor, returned(), "OrderCard", "orders");
      expect(button(ui.render(), "إعادة إرسال للتعميد").props.disabled).toBe(
        true,
      );
      expect(
        ui
          .render()
          .some((element) => element.props.title === "حفظ الطلب دون تنفيذ"),
      ).toBe(false);
      expect(
        ui
          .render()
          .filter(
            (element) =>
              element.type === "Pressable" &&
              /^تعديل/.test(element.props.accessibilityLabel) &&
              !element.props.disabled,
          ),
      ).toHaveLength(0);
      expect(ui.run).not.toHaveBeenCalled();
    }
    const ui = fixture(creator, returned(), "OrderCard", "orders");
    expect(button(ui.render(), "إعادة إرسال للتعميد").props.disabled).toBe(
      false,
    );
    expect(button(ui.render(), "حفظ الطلب دون تنفيذ")).toBeDefined();
    expect(text(ui.render())).toContain("عدّل المقاس");
    expect(text(ui.render())).toContain("ملاحظة المراجعة");
  });
  it("requires signed resolution before resubmission and verifies a newer approval cycle", async () => {
    const current = returned();
    const ui = fixture(creator, current, "OrderCard", "orders");
    await ui.press("إعادة إرسال للتعميد");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "بيان معالجة الملاحظة", "تم التصحيح");
    ui.change("Signature", undefined, "توقيع المعالجة");
    const saved = pending({
      version: current.version + 1,
      data: {
        ...pending().data,
        approvalCycle: current.data.approvalCycle + 1,
      },
    });
    ui.run.mockResolvedValueOnce({ record: saved, idempotent: false });
    await ui.press("إعادة إرسال للتعميد");
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.send",
      id: current.id,
      version: current.version,
      data: {
        resolutionNotes: "تم التصحيح",
        signature: "توقيع المعالجة",
        approvalManagerId: reviewer.id,
        productionAssigneeId: producer.id,
      },
    });
    expect(modals(ui.render())).toHaveLength(1);
    expect(text(ui.render())).toContain(`المستلم: ${reviewer.name}`);
    expect(text(ui.render())).toContain("لم يُرسل إلى الإنتاج بعد");
  });
  it("files only at the signed final step with reason and renders the resulting record read-only without writes", async () => {
    const current = returned();
    const ui = fixture(creator, current, "OrderCard", "orders");
    await ui.press("حفظ الطلب دون تنفيذ");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "سبب حفظ الطلب دون تنفيذ", "ألغى العميل الطلب");
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Signature", undefined, "توقيع الحفظ");
    const saved = {
      ...current,
      status: "filed",
      assigneeId: null,
      version: current.version + 1,
      data: {
        ...current.data,
        filingStage: "approval",
        filingReason: "ألغى العميل الطلب",
        filingSignature: "توقيع الحفظ",
        filedAt: at,
        filedBy: creator.id,
        filedByName: creator.name,
      },
    };
    ui.run.mockResolvedValueOnce({ record: saved, idempotent: false });
    await ui.press("تأكيد حفظ الطلب دون تنفيذ");
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "order.file",
      data: { reason: "ألغى العميل الطلب", signature: "توقيع الحفظ" },
    });
    const filed = fixture(creator, saved, "OrderCard", "orders");
    expect(text(filed.render())).toContain("ألغى العميل الطلب");
    expect(text(filed.render())).toContain("محفوظ للاطلاع فقط");
    expect(
      filed
        .render()
        .filter(
          (element) =>
            element.type === "Button" &&
            /إرسال|حفظ الطلب|استلام|تنفيذ|طلب المواد|حذف/.test(
              element.props.title,
            ),
        ),
    ).toHaveLength(0);
    expect(
      filed
        .render()
        .filter(
          (element) => element.type === "Signature" || element.type === "Field",
        ),
    ).toHaveLength(0);
    expect(button(filed.render(), "طباعة التفاصيل")).toBeDefined();
    expect(button(filed.render(), "طباعة سجل الإجراءات")).toBeDefined();
    expect(filed.run).not.toHaveBeenCalled();
  });
  it("does not mistake approval of an older cycle for the current modified order", () => {
    const current = pending({
      data: {
        ...pending().data,
        approvedAt: at,
        approvedCycle: 1,
        approvedBy: reviewer.id,
      },
    });
    const ui = fixture(reviewer, current, "OrderApprovalStatus");
    expect(text(ui.render())).toContain("بانتظار التعميد");
    expect(text(ui.render())).not.toContain("تم التعميد من");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("preserves sent legacy orders without introducing an approval marker, new approval or implicit receipt", async () => {
    const data: Record<string, any> = {
      ...pending().data,
      sendCount: 1,
      sentAt: at,
    };
    delete data.approvalWorkflowVersion;
    const legacy = pending({ status: "sent", assigneeId: producer.id, data });
    const ui = fixture(producer, legacy, "OrderCard", "orders");
    expect(decisions(ui.render())).toHaveLength(0);
    expect(text(ui.render())).not.toContain("تعميد مدير التسويق والمبيعات");
    expect(button(ui.render(), "تم الاستلام والموافقة").props.disabled).toBe(
      false,
    );
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تم الاستلام والموافقة");
    expect(ui.run).not.toHaveBeenCalled();
    expect(button(ui.render(), "تأكيد استلام أمر الإنتاج")).toBeDefined();
    const received: OpRecord = {
      ...legacy,
      data: {
        ...data,
        receivedAt: at,
        receivedBy: producer.id,
        receivedSendCount: 1,
      },
    };
    expect(receipt.orderReceiptIsCurrent(received)).toBe(true);
    expect(received.data.approvalWorkflowVersion).toBeUndefined();
  });
});
