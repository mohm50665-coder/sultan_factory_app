import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { URL } from "node:url";
import { runInNewContext } from "node:vm";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as products from "../shared/operations-products";
import * as commercialResponse from "../shared/operations-commercial-response";
import * as input from "../shared/operations-order-input";
import * as composition from "../shared/operations-order-composition";
import * as approval from "../shared/operations-order-approval";
import * as commercialReports from "../shared/operations-commercial-reports";
import {
  applyCommand,
  visibleState,
  stockBalance,
} from "../shared/operations-engine";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
  OpState,
  OpMovement,
} from "../shared/operations-model";
const require = createRequire(import.meta.url);
const at = "2026-12-19T12:00:00.000Z";
const seller: OpActor = {
  id: 3,
  name: "البائع",
  role: "user",
  department: "sales",
  isActive: 1,
};
const warehouse: OpActor = {
  id: 4,
  name: "المستودع",
  role: "user",
  department: "warehouse",
  isActive: 1,
};
const admin: OpActor = { ...warehouse, role: "admin" };
const signed = `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M1 1 L20 20"/></svg>')}`;
const variant = {
  name: "جوارب رياضية",
  size: "M",
  color: "أبيض",
  colorNumber: "001-A",
  barcode: "SC-01",
  grade: "first" as const,
  pairs: 13,
};
function record(
  id = "return-1",
  status = "sent",
  data: Record<string, any> = {},
): OpRecord {
  return {
    id,
    kind: "return",
    reference: id.toUpperCase(),
    ownerId: seller.id,
    assigneeId: null,
    status,
    version: 2,
    createdAt: at,
    updatedAt: at,
    data: {
      ...variant,
      customer: { name: "عميل", phone: "0500000000" },
      reason: "منتج معاد",
      sentAt: at,
      signature: signed,
      ...data,
    },
  };
}
function snapshot(
  records: OpRecord[] = [],
  extra: Partial<OpSnapshot> = {},
): OpSnapshot {
  return {
    revision: 1,
    records,
    movements: [],
    events: [],
    permissions: ["sales", "warehouse", "returns", "reports"],
    staff: [seller, warehouse],
    productCatalog: [],
    serverTime: at,
    ...extra,
  };
}
const codeCache = new Map<string, string>();
/** Render the actual commercial component tree; only RN widgets/file/auth boundaries are inert. */
function harness(actor: OpActor = seller) {
  const hooks = new Map<string, any[]>();
  const cache: Record<string, any> = {};
  let current: any[] = [],
    cursor = 0,
    effects: (() => void)[] = [];
  let session: string | null = null;
  const report = vi.fn();
  const print = vi.fn(
    async (
      _title: string,
      _rows: Record<string, any>[],
      _from?: string,
      _to?: string,
    ) => undefined,
  );
  const openFile = vi.fn(async () => "https://private.example/authorized");
  const same = (a: any[] | undefined, b: any[] | undefined) =>
    !!a &&
    !!b &&
    a.length === b.length &&
    a.every((value, index) => Object.is(value, b[index]));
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
    useMemo(work: () => any, deps: any[]) {
      const index = cursor++;
      if (!current[index] || !same(current[index].deps, deps))
        current[index] = { deps, value: work() };
      return current[index].value;
    },
    useEffect(work: () => any, deps?: any[]) {
      const list = current,
        index = cursor++;
      if (!list[index] || !same(list[index].deps, deps)) {
        const previous = list[index];
        list[index] = { deps, effect: true };
        effects.push(() => {
          previous?.cleanup?.();
          list[index].cleanup = work();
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
        ].map((name) => [name, name]),
      ),
      Linking: { openURL: vi.fn() },
      StyleSheet: { create: (value: any) => value },
    },
    "@/lib/auth-context": {
      useAuth: () => ({ user: actor, isLoading: false }),
    },
    "@/lib/local-session": { getLocalSessionId: async () => session },
    "@/lib/operations-client": { openOperationsFile: openFile },
    "@/shared/operations-model": model,
    "@/shared/operations-products": products,
    "@/shared/operations-commercial-response": commercialResponse,
    "@/shared/operations-order-input": input,
    "@/shared/operations-order-approval": approval,
    "@/shared/operations-order-composition": composition,
    "../operations-production/order-composition": {
      OrderComposition: "OrderComposition",
    },
    "@/shared/operations-commercial-reports": commercialReports,
    "@/shared/operations-engine": {
      operationDepartment: (person: OpActor) => person.department || "",
    },
    "@/shared/operations-reports": {
      operationsBusinessDate: (value: string) => value?.slice(0, 10) || "",
    },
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
          "Quantity",
        ].map((name) => [name, name]),
      ),
      printRecords: print,
    },
    "../date-field": { DateField: "DateField" },
    "../time-field": { TimeField: "TimeField" },
    "./warehouse-stock": {
      WarehouseStockPanel: () => React.createElement("WarehouseStockPanel"),
      CustomerImportPanel: () => React.createElement("CustomerImportPanel"),
    },
    "./commercial-reports": {
      CommercialReportsPanel: (props: any) => {
        report(props);
        return React.createElement("CommercialReportsPanel");
      },
    },
  };
  function load(name: string): any {
    if (cache[name]) return cache[name];
    let code = codeCache.get(name);
    if (!code) {
      code = ts.transpileModule(
        readFileSync(
          new URL(
            `../components/operations-commercial/${name}.tsx`,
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
      codeCache.set(name, code);
    }
    const exports: Record<string, any> = {};
    cache[name] = exports;
    runInNewContext(code, {
      exports,
      Error,
      Date,
      require: (dependency: string) => {
        if (dependency in deps) return deps[dependency];
        if (dependency.startsWith("./")) return load(dependency.slice(2));
        throw new Error(`Unexpected dependency ${dependency}`);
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
    report,
    print,
    openFile,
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
        element.props.label === label ||
        element.props.title === label),
  );
  expect(matches[index], `${type} ${label || ""}`).toBeDefined();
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
  records = [record()],
  actor = warehouse,
  warehouseOnly = true,
  extra: Partial<OpSnapshot> = {},
) {
  const ui = harness(actor);
  let state: OpState = snapshot(records, extra);
  const props: {
    snapshot: OpSnapshot;
    accountingSnapshot?: OpSnapshot;
    run: ReturnType<typeof vi.fn>;
    busy: boolean;
    warehouseOnly: boolean;
  } = {
    snapshot: snapshot(records, extra),
    busy: false,
    warehouseOnly,
    run: vi.fn(async (command: OpCommand) => {
      const result = applyCommand(state, command, actor, new Date(at));
      state = result.state;
      const safe = snapshot(visibleState(state, actor).records, {
        ...visibleState(state, actor),
      });
      return {
        ...result,
        state: {
          revision: safe.revision,
          records: safe.records,
          events: safe.events,
          movements: safe.movements,
        },
        snapshot: safe,
      };
    }),
  };
  const render = () => ui.render(ui.load("returns").ReturnsPanel, props);
  const change = (
    type: string,
    label: string | undefined,
    value: any,
    index = 0,
  ) => find(render(), type, label, index).props.onChange(value);
  const press = async (title: string) => {
    await find(render(), "Button", title).props.onPress();
    await settle();
  };
  const receive = async () => {
    await press("استلام فعلي وإصدار فاتورة المرتجع");
    change("Field", "رقم فاتورة المرتجع", "R-2026-1");
    change("Field", "تاريخ فاتورة المرتجع", "2026-12-19");
    change("Field", "قيمة المرتجع الفعلية (ريال)", "125");
    change("Signature", undefined, signed);
  };
  return {
    ...ui,
    props,
    run: props.run,
    render,
    change,
    press,
    receive,
    get state() {
      return state;
    },
  };
}

describe("actual ReturnsPanel warehouse workspace and shared inventory", () => {
  it("shows sent requests and history without seller drafts/create/edit/send even for admin", () => {
    const ui = fixture(
      [
        record(),
        record("PRIVATE-DRAFT", "draft"),
        record("REJECTED", "rejected"),
      ],
      admin,
    );
    const before = structuredClone(ui.props.snapshot);
    expect(text(ui.render())).toContain("RETURN-1");
    expect(text(ui.render())).toContain("REJECTED");
    expect(text(ui.render())).toContain("001-A");
    expect(text(ui.render())).not.toContain("PRIVATE-DRAFT");
    expect(
      ui
        .render()
        .filter((element) => element.type === "Button")
        .some((element) =>
          /طلب مرتجع جديد|تعديل المرتجع|إرسال للمستودع/.test(
            element.props.title,
          ),
        ),
    ).toBe(false);
    expect(
      find(ui.render(), "Select", "الحالة").props.options.some(
        (option: any) => option.value === "draft",
      ),
    ).toBe(false);
    expect(ui.run).not.toHaveBeenCalled();
    expect(ui.props.snapshot).toEqual(before);
  });
  it("denies seller warehouse mode but retains the independent entrance", () => {
    const denied = fixture([record()], seller);
    expect(text(denied.render())).toContain("لا تملك صلاحية");
    const standalone = fixture([record()], seller, false);
    expect(find(standalone.render(), "Button", "طلب مرتجع جديد")).toBeDefined();
  });
  it("requires final confirmation and changes the same real stock ledger once only", async () => {
    const ui = fixture();
    expect(stockBalance(ui.state, variant)).toBe(0);
    await ui.receive();
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0]).toMatchObject({
      action: "return.receive",
      id: "return-1",
      version: 2,
      data: {
        invoiceNumber: "R-2026-1",
        invoiceDate: "2026-12-19",
        amount: 125,
        signature: signed,
      },
    });
    expect(ui.state.movements).toHaveLength(1);
    expect(ui.state.movements[0]).toMatchObject({
      type: "return",
      pairs: 13,
      colorNumber: "001-A",
      recordId: "return-1",
    });
    expect(stockBalance(ui.state, variant)).toBe(13);
    expect(text(ui.render())).not.toContain("تعذر تأكيد");
    expect(ui.render().some((element) => element.type === "Modal")).toBe(true);
    ui.props.snapshot = snapshot(ui.state.records, { ...ui.state });
    expect(text(ui.render())).toContain("الرصيد الحالي للمتغير: 1 درزن و1 زوج");
    expect(text(ui.render())).toContain("حركة مرتجع فعلية");
    expect(
      ui
        .render()
        .some(
          (element) =>
            element.props.title === "استلام فعلي وإصدار فاتورة المرتجع",
        ),
    ).toBe(false);
    await ui.press("إغلاق تأكيد الحفظ والإرسال");
    ui.render();
    expect(ui.state.movements).toHaveLength(1);
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("rejects only with a reason and leaves stock unchanged", async () => {
    const ui = fixture();
    await ui.press("رفض مسبب");
    ui.change("Signature", undefined, signed);
    await ui.press("تأكيد رفض المرتجع");
    expect(ui.run).not.toHaveBeenCalled();
    ui.change("Field", "سبب الرفض (للرفض فقط)", "غير مطابق");
    expect(find(ui.render(), "Signature").props.value).toBe("");
    ui.change("Signature", undefined, signed);
    await ui.press("تأكيد رفض المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.state.movements).toHaveLength(0);
    expect(ui.state.records[0].status).toBe("rejected");
    expect(text(ui.render())).not.toContain("تعذر تأكيد");
    expect(ui.render().some((element) => element.type === "Modal")).toBe(true);
  });
  it.each([
    "رقم فاتورة المرتجع",
    "تاريخ فاتورة المرتجع",
    "قيمة المرتجع الفعلية (ريال)",
  ])("invalidates receipt signature on %s changes", async (label) => {
    const ui = fixture();
    await ui.receive();
    ui.change("Field", label, label.includes("تاريخ") ? "2026-12-18" : "126");
    expect(find(ui.render(), "Signature").props.value).toBe("");
    expect(
      find(ui.render(), "Button", "تأكيد استلام المرتجع").props.disabled,
    ).toBe(true);
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("invalidates signatures on decision, record version and identity changes", async () => {
    const ui = fixture();
    await ui.receive();
    await ui.press("رفض مسبب");
    expect(find(ui.render(), "Signature").props.value).toBe("");
    await ui.receive();
    ui.props.snapshot = snapshot([{ ...record(), version: 3 }]);
    expect(find(ui.render(), "Signature").props.value).toBe("");
    expect(
      find(ui.render(), "Button", "تأكيد استلام المرتجع").props.disabled,
    ).toBe(true);
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run).not.toHaveBeenCalled();
    await ui.press("استلام فعلي وإصدار فاتورة المرتجع");
    ui.change("Signature", undefined, signed);
    ui.setActor(admin);
    ui.render();
    ui.setActor(warehouse);
    expect(ui.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
  });
  it("clears signed UI on session change and ignores late previous-account receipts", async () => {
    const ui = fixture();
    await ui.receive();
    ui.setSession("new-session");
    ui.setActor({ ...warehouse });
    ui.render();
    await settle();
    expect(ui.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
    await ui.receive();
    let finish!: (value: any) => void;
    ui.run.mockImplementationOnce(
      (_command: OpCommand) =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = ui.press("تأكيد استلام المرتجع");
    await settle();
    ui.setActor(admin);
    ui.render();
    ui.setActor(warehouse);
    ui.render();
    finish({});
    await pending;
    expect(ui.render().some((element) => element.type === "Modal")).toBe(false);
    expect(ui.render().some((element) => element.type === "Signature")).toBe(
      false,
    );
  });
  it.each([
    "   ",
    "not-a-signature",
    "https://signature.example/a.png",
    "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E",
  ])("does not send invalid signature %s", async (value) => {
    const ui = fixture();
    await ui.receive();
    ui.change("Signature", undefined, value);
    expect(
      find(ui.render(), "Button", "تأكيد استلام المرتجع").props.disabled,
    ).toBe(true);
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it.each([undefined, {}, { record: record() }])(
    "retains all receipt fields and signature after incomplete reply %j",
    async (result) => {
      const ui = fixture();
      await ui.receive();
      ui.run.mockResolvedValueOnce(result);
      await ui.press("تأكيد استلام المرتجع");
      expect(find(ui.render(), "Signature").props.value).toBe(signed);
      expect(find(ui.render(), "Field", "رقم فاتورة المرتجع").props.value).toBe(
        "R-2026-1",
      );
      expect(
        find(ui.render(), "Field", "تاريخ فاتورة المرتجع").props.value,
      ).toBe("2026-12-19");
      expect(
        find(ui.render(), "Field", "قيمة المرتجع الفعلية (ريال)").props.value,
      ).toBe("125");
      expect(ui.render().some((element) => element.type === "Modal")).toBe(
        false,
      );
      expect(text(ui.render())).toContain("تعذر تأكيد");
      expect(ui.state.movements).toHaveLength(0);
    },
  );
  it("retains fields on backend rejection and rejects forged success without a real movement", async () => {
    const ui = fixture();
    await ui.receive();
    ui.run.mockRejectedValueOnce(new Error("فاتورة المرتجع مستخدمة"));
    await ui.press("تأكيد استلام المرتجع");
    expect(text(ui.render())).toContain("فاتورة المرتجع مستخدمة");
    expect(find(ui.render(), "Signature").props.value).toBe(signed);
    ui.run.mockImplementationOnce(async (command: OpCommand) => {
      const result = applyCommand(ui.state, command, warehouse, new Date(at));
      const safe = snapshot(visibleState(result.state, warehouse).records, {
        ...visibleState(result.state, warehouse),
      });
      return {
        ...result,
        state: { ...result.state, movements: [] },
        snapshot: { ...safe, movements: [] },
      };
    });
    await ui.press("تأكيد استلام المرتجع");
    expect(text(ui.render())).toContain("تعذر تأكيد");
    expect(ui.render().some((element) => element.type === "Modal")).toBe(false);
    expect(find(ui.render(), "Signature").props.value).toBe(signed);
  });
  it("blocks duplicate clicks while awaiting one command", async () => {
    const ui = fixture();
    await ui.receive();
    let finish!: (value: any) => void;
    ui.run.mockImplementationOnce(
      (_command: OpCommand) =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = ui.press("تأكيد استلام المرتجع");
    await settle();
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    finish({});
    await first;
    expect(ui.state.movements).toHaveLength(0);
  });
});

describe("actual independent return editor signature and immutable saved identity", () => {
  const editor = () =>
    fixture(
      [record("draft-1", "draft", { colorNumber: undefined })],
      seller,
      false,
    );
  it.each([
    ["Field", "اسم العميل", "عميل آخر"],
    ["Field", "هاتف العميل", "0551111111"],
    ["Field", "اسم المنتج (إدخال حر)", "صنف آخر"],
    ["Field", "المقاس", "S"],
    ["Field", "اللون", "أسود"],
    ["Field", "رقم اللون (اختياري)", "002-A"],
    ["Field", "الباركود", "NEW"],
    ["Select", "النخب", "second"],
    ["Quantity", "كمية المرتجع بالأزواج", 14],
    ["Field", "سبب المرتجع", "سبب آخر"],
    ["Select", "ربط الفاتورة الأصلية (اختياري)", "different"],
  ])("invalidates editor signature on %s %s", async (type, label, value) => {
    const ui = editor();
    await ui.press("تعديل المرتجع");
    ui.change("Signature", undefined, signed);
    ui.change(type as string, label as string, value);
    expect(find(ui.render(), "Signature").props.value).toBe("");
    await ui.press("حفظ طلب المرتجع");
    expect(ui.run).not.toHaveBeenCalled();
  });
  it("saves and sends a request without inventing inventory", async () => {
    const ui = editor();
    await ui.press("تعديل المرتجع");
    ui.change("Quantity", "كمية المرتجع بالأزواج", 14);
    ui.change("Signature", undefined, signed);
    await ui.press("حفظ طلب المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.state.movements).toHaveLength(0);
    expect(text(ui.render())).not.toContain("تعذر تأكيد");
    expect(ui.render().some((element) => element.type === "Modal")).toBe(true);
    ui.props.snapshot = snapshot(ui.state.records, { ...ui.state });
    await ui.press("إغلاق تأكيد الحفظ والإرسال");
    await ui.press("إرسال للمستودع");
    ui.change("Signature", undefined, signed);
    await ui.press("إرسال للمستودع");
    expect(ui.run).toHaveBeenCalledTimes(2);
    expect(ui.state.movements).toHaveLength(0);
    expect(ui.state.records[0].status).toBe("sent");
  });
  it("preserves a saved optional color number including leading zeros when editing a return", async () => {
    const ui = fixture([record("draft-color", "draft")], seller, false);
    await ui.press("تعديل المرتجع");
    expect(find(ui.render(), "Field", "رقم اللون (اختياري)").props.value).toBe("001-A");
    ui.change("Quantity", "كمية المرتجع بالأزواج", 14);
    ui.change("Signature", undefined, signed);
    await ui.press("حفظ طلب المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(ui.run.mock.calls[0][0].data.colorNumber).toBe("001-A");
    expect(ui.state.records[0].data.colorNumber).toBe("001-A");
    expect(ui.state.movements).toHaveLength(0);
  });
  it("keeps edited data after failed save and blocks a stale version", async () => {
    const ui = editor();
    await ui.press("تعديل المرتجع");
    ui.change("Quantity", "كمية المرتجع بالأزواج", 14);
    ui.change("Signature", undefined, signed);
    ui.run.mockResolvedValueOnce({});
    await ui.press("حفظ طلب المرتجع");
    expect(find(ui.render(), "Signature").props.value).toBe(signed);
    expect(find(ui.render(), "Quantity").props.value).toBe(14);
    ui.props.snapshot = snapshot([
      { ...ui.props.snapshot.records[0], version: 3 },
    ]);
    expect(find(ui.render(), "Signature").props.value).toBe("");
    await ui.press("حفظ طلب المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
  });
  it("retains the optional color number and signature when the save response is incomplete", async () => {
    const ui = fixture([record("draft-1", "draft")], seller, false);
    await ui.press("تعديل المرتجع");
    expect(find(ui.render(), "Field", "رقم اللون (اختياري)").props.value).toBe("001-A");
    ui.change("Signature", undefined, signed);
    ui.run.mockResolvedValueOnce({});
    await ui.press("حفظ طلب المرتجع");
    expect(ui.run).toHaveBeenCalledOnce();
    expect(find(ui.render(), "Field", "رقم اللون (اختياري)").props.value).toBe("001-A");
    expect(find(ui.render(), "Signature").props.value).toBe(signed);
    expect(ui.state.movements).toHaveLength(0);
  });
});

describe("correction-aware return summary, balances and printing", () => {
  it("includes disabled historical originals, correction movements and financial deltas without writes", async () => {
    const returned = record("received-old", "received", {
      invoiceNumber: "RET-OLD",
      invoiceDate: "2026-12-19",
      amount: 125,
      receivedAt: at,
      receiveSignature: signed,
      adminLifecycle: { state: "disabled" },
    });
    const invoice: OpRecord = {
      ...record("INV-1", "issued", {
        invoiceNumber: "INV-1",
        invoiceDate: "2026-12-19",
        amount: 300,
      }),
      kind: "invoice",
    };
    const correction: OpRecord = {
      ...record("CORR-1", "applied", {
        originalId: returned.id,
        targetId: returned.id,
        originalSnapshot: returned,
        effect: "void",
        correctedAt: at,
        reason: "إلغاء المرتجع",
        financialEffects: [
          { account: "returns", originalRecordId: returned.id, amount: -125 },
        ],
      }),
      kind: "correction",
    };
    const movement: OpMovement = {
      ...variant,
      id: "movement-return",
      key: "receive#movement-1",
      at,
      recordId: returned.id,
      batchId: null,
      actorId: warehouse.id,
      type: "return",
    };
    const reversal: OpMovement = {
      ...movement,
      id: "movement-reversal",
      key: "correct#movement-2",
      recordId: correction.id,
      type: "correction_out",
      correctionId: correction.id,
      originalMovementId: movement.id,
    };
    const ui = fixture([], warehouse, true);
    ui.props.accountingSnapshot = snapshot([returned, invoice, correction], {
      movements: [movement, reversal],
    });
    expect(text(ui.render())).toContain(
      "المرتجع المستلم بعد التصحيحات: ٠ ريال",
    );
    expect(text(ui.render())).toContain("صافي المبيعات: ٣٠٠ ريال");
    expect(text(ui.render())).toContain("الرصيد الحالي للمتغير: 0 درزن و0 زوج");
    expect(text(ui.render())).toContain("movement-reversal");
    expect(text(ui.render())).toContain("001-A");
    await ui.press("طباعة تقرير المرتجعات والحركات والأرصدة");
    expect(ui.print).toHaveBeenCalledOnce();
    expect(ui.run).not.toHaveBeenCalled();
    const rows = ui.print.mock.calls[0][1] as unknown as Record<string, any>[];
    expect(rows.some((row) => row["رقم اللون"] === "001-A")).toBe(true);
    expect(rows.some((row) => row["الأثر (زوج)"] === -13)).toBe(true);
    expect(rows.at(-1)).toMatchObject({
      "المرتجعات (ريال)": 0,
      "صافي المبيعات (ريال)": 300,
    });
  });
  it("prints requested dates only and does not invent absent color numbers", async () => {
    const ui = fixture([
      record("OLD", "received", {
        colorNumber: undefined,
        invoiceDate: "2026-12-18",
        invoiceNumber: "OLD-1",
        amount: 100,
      }),
      record("NEW", "sent", { colorNumber: undefined }),
    ]);
    expect(text(ui.render())).not.toContain("رقم اللون:");
    ui.change("Field", "طباعة من (اختياري)", "2026-12-19");
    ui.change("Field", "إلى (اختياري)", "2026-12-19");
    await ui.press("طباعة تقرير المرتجعات والحركات والأرصدة");
    const rows = ui.print.mock.calls[0][1] as unknown as Record<string, any>[];
    expect(
      rows
        .filter((row) => row.النوع === "طلب / فاتورة مرتجع")
        .map((row) => row.المرجع),
    ).toEqual(["NEW"]);
    expect(ui.run).not.toHaveBeenCalled();
  });
});

describe("return receipt provenance and safe retry", () => {
  it("retries the same signed payload with its original key and accepts a genuine idempotent receipt once", async () => {
    const ui = fixture();
    await ui.receive();
    const actual = ui.run.getMockImplementation()!;
    let receipt: any;
    ui.run.mockImplementationOnce(async (command: OpCommand) => {
      receipt = await actual(command);
      return {};
    });
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.state.movements).toHaveLength(1);
    expect(ui.render().some((element) => element.type === "Modal")).toBe(false);
    ui.run.mockImplementationOnce(async () => ({
      ...receipt,
      idempotent: true,
    }));
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.run.mock.calls[0][0].key).toBe(ui.run.mock.calls[1][0].key);
    expect(ui.state.movements).toHaveLength(1);
    expect(ui.render().some((element) => element.type === "Modal")).toBe(true);
    expect(text(ui.render())).toContain("تم تنفيذه مسبقًا دون تكرار");
  });
  it.each([
    "wrong-record",
    "wrong-quantity",
    "wrong-product",
    "wrong-actor",
    "wrong-invoice",
    "duplicate-movement",
    "missing-event",
  ])("does not confirm %s", async (fault) => {
    const ui = fixture();
    await ui.receive();
    ui.run.mockImplementationOnce(async (command: OpCommand) => {
      const result = applyCommand(ui.state, command, warehouse, new Date(at));
      const safe = snapshot(result.state.records, { ...result.state });
      const reply = { ...result, snapshot: safe };
      if (fault === "wrong-record")
        reply.record = { ...reply.record!, id: "another-return" };
      if (fault === "wrong-quantity") {
        reply.state.movements[0].pairs = 14;
        reply.snapshot.movements[0].pairs = 14;
      }
      if (fault === "wrong-product") {
        reply.state.movements[0].colorNumber = "WRONG";
        reply.snapshot.movements[0].colorNumber = "WRONG";
      }
      if (fault === "wrong-actor") {
        reply.state.events[0].actorId = 99;
        reply.snapshot.events[0].actorId = 99;
      }
      if (fault === "wrong-invoice") reply.record!.data.invoiceNumber = "OTHER";
      if (fault === "duplicate-movement")
        reply.state.movements.push({
          ...reply.state.movements[0],
          id: "duplicate",
        });
      if (fault === "missing-event") {
        reply.state.events = [];
        reply.snapshot.events = [];
      }
      return reply;
    });
    await ui.press("تأكيد استلام المرتجع");
    expect(ui.render().some((element) => element.type === "Modal")).toBe(false);
    expect(find(ui.render(), "Signature").props.value).toBe(signed);
    expect(text(ui.render())).toContain("تعذر تأكيد");
  });
});

describe("pending return version guard", () => {
  it("does not confirm an older receipt after a different record version arrives while awaiting", async () => {
    const ui = fixture();
    await ui.receive();
    let finish!: () => void;
    ui.run.mockImplementationOnce(
      (command: OpCommand) =>
        new Promise((resolve) => {
          finish = () => {
            const result = applyCommand(
              ui.state,
              command,
              warehouse,
              new Date(at),
            );
            resolve({
              ...result,
              snapshot: snapshot(result.state.records, { ...result.state }),
            });
          };
        }),
    );
    const pending = ui.press("تأكيد استلام المرتجع");
    await settle();
    ui.props.snapshot = snapshot([
      {
        ...record(),
        version: 4,
        data: { ...record().data, reason: "نسخة أحدث" },
      },
    ]);
    ui.render();
    finish();
    await pending;
    expect(ui.render().some((element) => element.type === "Modal")).toBe(false);
    expect(text(ui.render())).toContain("تغيرت نسخة المرتجع");
  });
});
