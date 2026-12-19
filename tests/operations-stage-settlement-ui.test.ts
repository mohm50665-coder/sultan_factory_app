import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import * as tracking from "../shared/operations-order-tracking";
import * as input from "../shared/operations-order-input";
import * as composition from "../shared/operations-order-composition";
import * as timeline from "../shared/operations-order-timeline";
import * as media from "../shared/operations-order-media";
import * as cascadeResponse from "../shared/operations-order-cascade-response";
import * as settlement from "../shared/operations-stage-delivery-response";
import { applyCommand, operationDepartment } from "../shared/operations-engine";
import { readApiJson } from "../lib/api-response";
import type {
  OpActor,
  OpCommand,
  OpRecord,
  OpSnapshot,
} from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T07:00:00.000Z";
const savedAt = "2026-12-19T08:00:00.000Z";
const actor: OpActor = {
  id: 1,
  name: "مسؤول المرحلة",
  role: "admin",
  isActive: 1,
};
const sig = "data:image/png;base64,c2ln";
const make = (id: string, kind: OpRecord["kind"], data: any): OpRecord => ({
  id,
  kind,
  data,
  reference: id,
  status: "received",
  version: 2,
  ownerId: 1,
  assigneeId: 1,
  createdAt: at,
  updatedAt: at,
});
function snapshot(stage = "rosso"): OpSnapshot {
  const batch = make("batch-1", "batch", {
    name: "منتج",
    size: "40",
    color: "أبيض",
    type: "رياضي",
    barcode: "B-1",
    firstPairs: 24,
    secondPairs: 6,
  });
  batch.status = "sent";
  const record = make("stage-1", "stage", {
    ...batch.data,
    batchId: batch.id,
    stage,
    remainingFirstPairs: 24,
    remainingSecondPairs: 6,
    deliveredFirstPairs: 0,
    deliveredSecondPairs: 0,
    damagedPairs: 0,
    damagedFirstPairs: 0,
    damagedSecondPairs: 0,
    convertedPairs: 0,
    receivedAt: at,
    receiveSignature: sig,
  });
  return {
    revision: 3,
    serverTime: at,
    permissions: ["stages"],
    records: [record, batch],
    events: [],
    movements: [],
    staff: [
      actor,
      ...[
        "rosso",
        "qalb",
        "antislip",
        "kawiya",
        "inspection",
        "packing",
        "storage",
      ].map((department, index) => ({
        id: index + 2,
        name: `موظف ${department}`,
        role: "user",
        department,
      })),
    ],
  };
}
function resultFor(before: OpSnapshot, command: OpCommand) {
  const result = applyCommand(before, command, actor, new Date(savedAt));
  return {
    ...result,
    snapshot: { ...before, ...result.state, serverTime: savedAt },
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// All project components and hooks execute unchanged, including Quantity, Field, Select,
// Card, Signature, SignaturePad, common.useAction, StagesPanel and useOperations.
// Only React's hook dispatcher and native/external boundaries are isolated.
function harness(initial = snapshot()) {
  let currentActor: OpActor | null = actor;
  const hooks = new Map<string, any[]>();
  const cache: Record<string, any> = {};
  let active: any[] = [],
    cursor = 0,
    sequence = 0;
  let effects: Array<() => void> = [];
  let tree: any[] = [];
  let root: { file: string; name: string; props: any } | null = null;
  let server = structuredClone(initial);
  let client: any;
  const react = {
    ...React,
    useState(initial: any) {
      const list = active,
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
      if (!(index in active)) active[index] = { current: initial };
      return active[index];
    },
    useEffect(effect: () => any, deps?: any[]) {
      const list = active,
        index = cursor++,
        previous = list[index];
      if (
        !previous ||
        !deps ||
        deps.some((value, i) => value !== previous.deps?.[i])
      ) {
        list[index] = { deps, cleanup: previous?.cleanup };
        effects.push(() => {
          list[index].cleanup?.();
          list[index].cleanup = effect();
        });
      }
    },
    useCallback(fn: any, deps?: any[]) {
      return react.useMemo(() => fn, deps);
    },
    useMemo(fn: any, deps?: any[]) {
      const index = cursor++,
        previous = active[index];
      if (
        !previous ||
        !deps ||
        deps.some((value, i) => value !== previous.deps?.[i])
      )
        active[index] = { deps, value: fn() };
      return active[index].value;
    },
  };
  const fetch = vi.fn(async (url: string, options: any) => {
    if (url.includes("operations.snapshot"))
      return Response.json({ result: { data: { json: server } } });
    const command = JSON.parse(options.body).json;
    const result = resultFor(server, command);
    server = result.snapshot;
    return Response.json({ result: { data: { json: result } } });
  });
  const native = Object.fromEntries(
    [
      "View",
      "Text",
      "TextInput",
      "Pressable",
      "ScrollView",
      "Modal",
      "ActivityIndicator",
      "Image",
      "TouchableOpacity",
    ].map((name) => [name, name]),
  );
  const dependencies: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      ...native,
      Platform: { OS: "web" },
      Linking: { openURL: vi.fn() },
      StyleSheet: {
        create: (v: any) => v,
        flatten: (v: any): any =>
          Array.isArray(v)
            ? Object.assign(
                {},
                ...v.map((item) =>
                  dependencies["react-native"].StyleSheet.flatten(item),
                ),
              )
            : v || {},
      },
      PanResponder: { create: (handlers: any) => ({ panHandlers: handlers }) },
      useWindowDimensions: () => ({ width: 1000, height: 800 }),
    },
    "react-native-svg": { __esModule: true, default: "Svg", Path: "Path" },
    "@expo/vector-icons": { MaterialIcons: "MaterialIcons" },
    "expo-document-picker": {
      getDocumentAsync: vi.fn(async () => ({ canceled: true })),
    },
    "expo-image-picker": {},
    "expo-print": { printAsync: vi.fn() },
    "bwip-js": { toSVG: () => "<svg/>" },
    "../../shared/operations-model": model,
    "../../shared/operations-engine": { operationDepartment },
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-input": input,
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-order-media": media,
    "../../shared/operations-stage-delivery-response": settlement,
    "@/shared/operations-stage-delivery-response": settlement,
    "@/shared/operations-order-cascade-response": cascadeResponse,
    "../../lib/auth-context": { useAuth: () => ({ user: currentActor }) },
    "@/constants/oauth": { getApiBaseUrl: () => "https://isolated.invalid" },
    "@/lib/local-session": {
      getLocalSessionId: async () => "isolated-session",
    },
    "@/lib/api-response": { readApiJson },
  };
  function load(file: string): any {
    if (cache[file]) return cache[file];
    const module = { exports: {} as any };
    cache[file] = module.exports;
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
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
        (file.endsWith("/stages.tsx")
          ? "\nexports.StageCard = StageCard;"
          : ""),
      {
        module,
        exports: module.exports,
        console,
        fetch,
        AbortController,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => undefined,
        crypto: { randomUUID: () => `stage-ui-${++sequence}` },
        require: (name: string) => {
          if (name in dependencies) return dependencies[name];
          if (
            ["@/lib/operations-client", "../../lib/operations-client"].includes(
              name,
            )
          )
            return load("lib/operations-client.tsx");
          if (name === "../operations-ui")
            return load("components/operations-ui.tsx");
          if (name === "./signature-pad")
            return load("components/signature-pad.tsx");
          if (["./common", "./storage"].includes(name))
            return load(
              `components/operations-production/${name.slice(2)}.tsx`,
            );
          throw new Error(`Unexpected UI dependency ${name}`);
        },
      },
    );
    return module.exports;
  }
  function Connected() {
    client = load("lib/operations-client.tsx").useOperations();
    return client.snapshot
      ? React.createElement(
          load("components/operations-production/stages.tsx").StagesPanel,
          { snapshot: client.snapshot, run: client.run, busy: client.busy },
        )
      : null;
  }
  const render = (file?: string, name?: string, props?: any) => {
    if (file) root = { file, name: name!, props };
    const nodes: any[] = [],
      visited = new Set<string>();
    const visit = (node: any, path: string) =>
      React.Children.forEach(node, (child, index) => {
        if (child == null || typeof child === "boolean") return;
        if (!React.isValidElement<any>(child)) {
          nodes.push(child);
          return;
        }
        const key = `${path}/${child.key ?? index}`;
        nodes.push(child);
        if (typeof child.type === "function") {
          visited.add(key);
          active = hooks.get(key) ?? [];
          hooks.set(key, active);
          cursor = 0;
          visit((child.type as any)(child.props), `${key}/component`);
        } else if (child.type !== "Modal" || child.props.visible)
          visit(child.props.children, key);
      });
    effects = [];
    visit(
      root?.file === "connected"
        ? React.createElement(Connected)
        : React.createElement(load(root!.file)[root!.name], root!.props),
      "root",
    );
    for (const [key, values] of hooks)
      if (!visited.has(key)) {
        values.forEach((v) => v?.cleanup?.());
        hooks.delete(key);
      }
    effects.forEach((effect) => effect());
    tree = nodes;
    return tree;
  };
  const component = (name: string) =>
    tree.find(
      (node) => typeof node.type === "function" && node.type.name === name,
    );
  const find = (label: string) =>
    tree.find(
      (node) =>
        node.props?.accessibilityLabel === label || node.props?.title === label,
    );
  const press = async (label: string) => {
    const node = find(label);
    expect(node, label).toBeDefined();
    expect(node.props.disabled, label).not.toBe(true);
    await node.props.onPress();
    render();
  };
  const value = (label: string, value: any) => {
    const node = tree.find(
      (node) => node.props?.label === label && typeof node.type === "function",
    );
    expect(node, label).toBeDefined();
    node.props.onChange(value);
    render();
  };
  const text = () =>
    tree
      .filter((node) => typeof node === "string" || typeof node === "number")
      .join(" ")
      .replace(/\s+/g, " ");
  const sign = async () => {
    if (
      !tree.some(
        (node) => node.type === "View" && node.props.onPanResponderGrant,
      )
    )
      await press("رسم التوقيع");
    tree
      .find((node) => node.type === "View" && node.props.onPanResponderGrant)
      .props.onPanResponderGrant({
        nativeEvent: { locationX: 10, locationY: 10 },
      });
    render();
    tree
      .find((node) => node.type === "View" && node.props.onPanResponderMove)
      .props.onPanResponderMove({
        nativeEvent: { locationX: 30, locationY: 20 },
      });
    render();
    const button = tree.find(
      (node) =>
        node.type === "TouchableOpacity" &&
        React.Children.toArray(node.props.children).some(
          (child: any) => child.props?.children === "اعتماد التوقيع",
        ),
    );
    button.props.onPress();
    render();
    expect(component("Signature").props.value).toContain("data:image/svg+xml");
  };
  return {
    load,
    render,
    find,
    press,
    value,
    sign,
    text,
    component,
    fetch,
    getTree: () => tree,
    client: () => client,
    setActor(next: OpActor | null) {
      currentActor = next;
    },
    setServer(next: OpSnapshot) {
      server = next;
    },
  };
}
const stageFile = "components/operations-production/stages.tsx";
const save = "حفظ التسوية وإرسال للمرحلة التالية";
function propsFor(
  state: OpSnapshot,
  run = vi.fn(async (command: OpCommand) => resultFor(state, command)),
) {
  return { snapshot: state, record: state.records[0], run, busy: false };
}

describe("actual stage settlement UI", () => {
  it.each(["rosso", "qalb", "antislip", "kawiya", "inspection", "packing"])(
    "uses exact grade labels and inspection-only conversion for %s",
    (stage) => {
      const h = harness(),
        props = propsFor(snapshot(stage));
      props.record.data.convertedPairs = 7;
      h.render(stageFile, "StageCard", props);
      for (const label of [
        "تسليم نخب أول",
        "تسليم نخب ثاني",
        "تالف نخب أول",
        "تالف نخب ثاني",
      ])
        expect(h.getTree().some((node) => node.props?.label === label)).toBe(
          true,
        );
      expect(
        h
          .getTree()
          .some((node) => node.props?.label === "تحويل نخب أول إلى نخب ثاني"),
      ).toBe(stage === "inspection");
      expect(h.text().includes("التحويل إلى ثانٍ لا يضاعف الإنتاج")).toBe(
        stage === "inspection",
      );
      expect(h.text()).toContain("7");
      expect(props.record.data.convertedPairs).toBe(7);
    },
  );
  it("sends an empty reason for no damage while retaining the last recorded reason for reading", async () => {
    const h = harness(),
      state = snapshot(),
      props = propsFor(state);
    state.events.push({
      recordId: props.record.id,
      action: "stage.deliver",
      at,
      version: 1,
      snapshot: { damageReason: "سبب محفوظ سابقًا" },
    } as any);
    h.render(stageFile, "StageCard", props);
    expect(h.text()).toContain("آخر سبب تالف محفوظ: سبب محفوظ سابقًا");
    h.value("تالف نخب أول", 1);
    h.value("سبب التالف", "لا يعاد استخدامه");
    h.value("تالف نخب أول", 0);
    h.value("تسليم نخب أول", 3);
    h.value("الموظف المستلم — القلب", "3");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(props.run.mock.calls[0][0].data.damageReason).toBe("");
    expect(state.events[0].snapshot.damageReason).toBe("سبب محفوظ سابقًا");
  });
  it("converts grades only once in inspection and preserves historical conversion", async () => {
    const h = harness(),
      state = snapshot("inspection"),
      props = propsFor(state);
    props.record.data.convertedPairs = 7;
    h.render(stageFile, "StageCard", props);
    h.value("تحويل نخب أول إلى نخب ثاني", 3);
    h.value("تسليم نخب ثاني", 8);
    h.value("الموظف المستلم — التغليف", "7");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(props.run.mock.calls[0][0].data).toMatchObject({
      convertPairs: 3,
      secondPairs: 8,
    });
    const result = resultFor(state, props.run.mock.calls[0][0]);
    expect(result.record!.data).toMatchObject({
      convertedPairs: 10,
      remainingFirstPairs: 21,
      remainingSecondPairs: 1,
    });
    expect(props.record.data.convertedPairs).toBe(7);
  });
  it("shows a distinct idempotent modal without another send when closed", async () => {
    const h = harness(),
      state = snapshot();
    const run = vi.fn(async (command: OpCommand) => ({
      ...resultFor(state, command),
      idempotent: true,
    }));
    const props = propsFor(state, run);
    h.render(stageFile, "StagesPanel", props);
    h.value("تسليم نخب أول", 3);
    h.value("الموظف المستلم — القلب", "3");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(h.text()).toContain("سبق حفظ هذه التسوية");
    await h.press("إغلاق تأكيد الحفظ");
    expect(run).toHaveBeenCalledOnce();
  });
  it("requires a fresh trimmed reason for rosso damage, keeps failed inputs/signature, and does not reuse an old reason", async () => {
    const h = harness(),
      state = snapshot(),
      props = propsFor(state);
    props.record.data.damageReason = "سبب تاريخي";
    h.render(stageFile, "StageCard", props);
    expect(h.text()).toContain("آخر سبب تالف محفوظ: سبب تاريخي");
    expect(h.getTree().some((node) => node.props?.label === "سبب التالف")).toBe(
      false,
    );
    h.value("تالف نخب أول", 2);
    h.value("تسليم نخب أول", 3);
    h.value("الموظف المستلم — القلب", "3");
    expect(
      h.getTree().find((node) => node.props?.label === "سبب التالف").props
        .multiline,
    ).toBe(true);
    expect(
      h.getTree().find((node) => node.props?.label === "سبب التالف").props
        .value,
    ).toBe("");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(props.run).not.toHaveBeenCalled();
    expect(h.text()).toContain("سبب التالف مطلوب");
    expect(h.component("Signature").props.value).not.toBe("");
    h.value("سبب التالف", "  تمزق أثناء العمل  ");
    expect(h.component("Signature").props.value).toBe("");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(props.run).toHaveBeenCalledOnce();
    expect(props.run.mock.calls[0][0].data).toMatchObject({
      firstPairs: 3,
      damagedFirstPairs: 2,
      damageReason: "تمزق أثناء العمل",
      convertPairs: 0,
      receiverId: 3,
    });
  });
  it.each([
    "تسليم نخب أول",
    "تسليم نخب ثاني",
    "تالف نخب أول",
    "تالف نخب ثاني",
    "سبب التالف",
    "الموظف المستلم — القلب",
  ])("invalidates signature when %s changes", async (label) => {
    const h = harness(),
      props = propsFor(snapshot());
    h.render(stageFile, "StageCard", props);
    h.value("تالف نخب أول", 1);
    await h.sign();
    h.value(
      label,
      label === "سبب التالف"
        ? "سبب جديد"
        : label.startsWith("الموظف")
          ? "3"
          : 2,
    );
    expect(h.component("Signature").props.value).toBe("");
    await h.press(save);
    await tick();
    h.render();
    expect(props.run).not.toHaveBeenCalled();
  });
  it("calculates real Quantity dozens/pairs once and signs only after the receiver", async () => {
    const h = harness(),
      state = snapshot(),
      props = propsFor(state);
    h.render(stageFile, "StageCard", props);
    const quantity = h
      .getTree()
      .find((node) => node.props?.label === "تسليم نخب أول");
    expect(quantity.props.value).toBe(0);
    const dozens = h
      .getTree()
      .filter(
        (node) =>
          typeof node.type === "function" &&
          node.type.name === "Field" &&
          node.props.label === "درزن",
      )[0];
    dozens.props.onChange("1");
    h.render();
    h.getTree()
      .filter(
        (node) =>
          typeof node.type === "function" &&
          node.type.name === "Field" &&
          node.props.label === "زوج",
      )[0]
      .props.onChange("3");
    h.render();
    await h.press("الموظف المستلم — القلب");
    await h.press("موظف qalb");
    await h.sign();
    await h.press(save);
    await tick();
    h.render();
    expect(props.run.mock.calls[0][0].data).toMatchObject({
      firstPairs: 15,
      secondPairs: 0,
      convertPairs: 0,
      damageReason: "",
    });
    const nodes = h.getTree();
    expect(nodes.indexOf(h.component("Signature"))).toBeGreaterThan(
      nodes.indexOf(h.component("Select")),
    );
  });
  it.each([
    "network",
    "missing",
    "wrong quantities",
    "wrong signature",
    "wrong reason",
    "wrong recipient",
    "wrong source",
    "wrong version",
    "wrong status",
    "no child",
  ])(
    "never announces success and preserves input/signature on %s",
    async (failure) => {
      const h = harness(),
        state = snapshot();
      const run = vi.fn(async (command: OpCommand) => {
        if (failure === "network") throw new Error("فشل الاتصال");
        if (failure === "missing") return { idempotent: false };
        const result: any = resultFor(state, command);
        if (failure === "wrong quantities")
          result.record.data.remainingFirstPairs++;
        if (failure === "wrong signature")
          result.record.data.deliverySignature = sig;
        if (failure === "wrong reason")
          result.record.data.damageReason = "سبب آخر";
        if (failure === "wrong version") result.record.version++;
        if (failure === "wrong status") result.record.status = "delivered";
        if (failure === "wrong recipient")
          result.state.records.find(
            (row: OpRecord) => row.data.sourceId === "stage-1",
          ).assigneeId = 8;
        if (failure === "wrong source")
          result.state.records.find(
            (row: OpRecord) => row.data.sourceId === "stage-1",
          ).data.sourceId = "another";
        if (failure === "no child") {
          result.state.records = result.state.records.filter(
            (row: OpRecord) => !row.data.sourceId,
          );
          result.snapshot.records = result.state.records;
        }
        return result;
      });
      const props = propsFor(state, run);
      h.render(stageFile, "StageCard", props);
      h.value("تسليم نخب أول", 5);
      h.value("تالف نخب ثاني", 1);
      h.value("سبب التالف", "عيب");
      h.value("الموظف المستلم — القلب", "3");
      await h.sign();
      const signature = h.component("Signature").props.value;
      await h.press(save);
      await tick();
      h.render();
      expect(h.text()).not.toContain("تم تنفيذ الإجراء");
      expect(h.text()).not.toContain("أُنجزت العهدة");
      expect(
        h
          .getTree()
          .some(
            (node) =>
              node.type === "Modal" &&
              node.props.visible &&
              h.text().includes("تم الحفظ"),
          ),
      ).toBe(false);
      expect(
        h.getTree().find((node) => node.props?.label === "تسليم نخب أول").props
          .value,
      ).toBe(5);
      expect(
        h.getTree().find((node) => node.props?.label === "سبب التالف").props
          .value,
      ).toBe("عيب");
      expect(h.component("Signature").props.value).toBe(signature);
    },
  );
  it("shows no success while pending, locks double submit and supports same-key idempotent retry", async () => {
    const h = harness(),
      state = snapshot();
    let finish!: (result: any) => void;
    const run = vi.fn(
      (command: OpCommand): Promise<any> =>
        run.mock.calls.length === 1
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : Promise.resolve({ ...resultFor(state, command), idempotent: true }),
    );
    const props = propsFor(state, run);
    h.render(stageFile, "StageCard", props);
    h.value("تسليم نخب أول", 5);
    h.value("الموظف المستلم — القلب", "3");
    await h.sign();
    const button = h.find(save);
    button.props.onPress();
    button.props.onPress();
    h.render();
    expect(run).toHaveBeenCalledOnce();
    expect(h.find(save).props.disabled).toBe(true);
    expect(h.text()).not.toContain("تم الحفظ");
    finish({});
    await tick();
    h.render();
    expect(h.component("Signature").props.value).not.toBe("");
    await h.press(save);
    await tick();
    h.render();
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0].key).toBe(run.mock.calls[0][0].key);
    expect(h.text()).toContain("تم تنفيذه مسبقًا");
  });
  it.each([false, true])(
    "keeps a %s completion modal after version refresh/card disappearance and closes read-only",
    async (complete) => {
      const h = harness(),
        state = snapshot(),
        props = propsFor(state);
      h.render(stageFile, "StagesPanel", props);
      h.value("تسليم نخب أول", complete ? 24 : 5);
      h.value("تسليم نخب ثاني", complete ? 6 : 0);
      h.value("الموظف المستلم — القلب", "3");
      await h.sign();
      await h.press(save);
      await tick();
      h.render();
      expect(h.text()).toContain("تم الحفظ");
      expect(h.text()).toContain("مرجع العهدة: stage-1");
      expect(h.text()).toContain("المستلم المعيّن: موظف qalb");
      expect(h.text().includes("تم الحفظ — أُنجزت العهدة")).toBe(complete);
      const result = resultFor(state, props.run.mock.calls[0][0]);
      h.render(stageFile, "StagesPanel", {
        ...props,
        snapshot: result.snapshot,
      });
      expect(h.text()).toContain("وقت الحفظ:");
      h.render(stageFile, "StagesPanel", {
        ...props,
        snapshot: { ...result.snapshot, records: [] },
      });
      expect(h.text()).toContain("مرجع العهدة: stage-1");
      await h.press(complete ? "عرض العهدة المنجزة" : "إغلاق تأكيد الحفظ");
      expect(props.run).toHaveBeenCalledOnce();
      expect(h.text()).not.toContain("مرجع العهدة:");
      if (complete)
        expect(
          h.getTree().find((node) => node.props?.label === "الحالة").props
            .value,
        ).toBe("delivered");
    },
  );
  it.each(["logout", "switch", "inactive"])(
    "removes modal immediately on account %s and does not restore it on return",
    async (change) => {
      const h = harness(),
        props = propsFor(snapshot());
      h.render(stageFile, "StagesPanel", props);
      h.value("تسليم نخب أول", 2);
      h.value("الموظف المستلم — القلب", "3");
      await h.sign();
      await h.press(save);
      await tick();
      h.render();
      expect(h.text()).toContain("مرجع العهدة:");
      h.setActor(
        change === "logout"
          ? null
          : {
              ...actor,
              ...(change === "switch" ? { id: 9 } : { isActive: 0 }),
            },
      );
      h.render();
      expect(h.text()).not.toContain("مرجع العهدة:");
      h.setActor(actor);
      h.render();
      expect(h.text()).not.toContain("مرجع العهدة:");
    },
  );
  it("ignores late confirmation after actor switch", async () => {
    const h = harness(),
      state = snapshot();
    let finish!: (result: any) => void;
    const run = vi.fn(
      (_command: OpCommand) =>
        new Promise<any>((resolve) => {
          finish = resolve;
        }),
    );
    const props = propsFor(state, run);
    h.render(stageFile, "StagesPanel", props);
    h.value("تسليم نخب أول", 2);
    h.value("الموظف المستلم — القلب", "3");
    await h.sign();
    h.find(save).props.onPress();
    h.setActor({ ...actor, id: 9 });
    h.render();
    finish(resultFor(state, run.mock.calls[0][0]));
    await tick();
    h.render();
    expect(h.text()).not.toContain("مرجع العهدة:");
    h.setActor(actor);
    h.render();
    expect(h.text()).not.toContain("مرجع العهدة:");
  });
  it.each([
    "partial",
    "missing signature",
    "missing time",
    "delivered",
    "stored",
  ])("marks only demonstrably completed custody green: %s", (caseName) => {
    const h = harness(),
      state = snapshot(),
      props = propsFor(state);
    props.record.status =
      caseName === "stored"
        ? "stored"
        : caseName === "partial"
          ? "partial"
          : "delivered";
    Object.assign(props.record.data, {
      remainingFirstPairs: caseName === "partial" ? 1 : 0,
      remainingSecondPairs: 0,
      deliveredAt: caseName === "missing time" ? undefined : savedAt,
      deliverySignature: caseName === "missing signature" ? undefined : sig,
      transferredAt: savedAt,
      transferSignature: sig,
    });
    h.render(stageFile, "StageCard", props);
    const green = ["delivered", "stored"].includes(caseName);
    expect(h.component("Card").props.tone === "success").toBe(green);
    expect(h.text().includes("تم الحفظ — أُنجزت العهدة")).toBe(green);
    if (green)
      expect(
        h
          .getTree()
          .some(
            (node) =>
              node.type === "View" &&
              JSON.stringify(node.props.style).includes("#EFF8F1"),
          ),
      ).toBe(true);
  });
  it("rejects corrupt command response in useOperations BEFORE snapshot update and retries without a duplicate", async () => {
    const h = harness(),
      state = snapshot();
    h.render("connected", "");
    await tick();
    h.render();
    const originalSnapshot = h.client().snapshot;
    h.value("تسليم نخب أول", 5);
    h.value("الموظف المستلم — القلب", "3");
    await h.sign();
    h.fetch.mockImplementationOnce(async (_url, options) => {
      const command = JSON.parse(options.body).json;
      const good = resultFor(state, command);
      const corrupt = structuredClone(good);
      corrupt.record!.data.remainingFirstPairs = 0;
      return Response.json({ result: { data: { json: corrupt } } });
    });
    await h.press(save);
    await tick();
    h.render();
    expect(h.client().snapshot).toBe(originalSnapshot);
    expect(h.client().message).toBe("");
    expect(h.text()).not.toContain("مرجع العهدة:");
    expect(h.component("Signature").props.value).not.toBe("");
    await h.press(save);
    await tick();
    h.render();
    expect(h.client().snapshot.revision).toBe(state.revision + 1);
    expect(h.text()).toContain("مرجع العهدة:");
    const commands = h.fetch.mock.calls
      .filter(([url]) => !url.includes("operations.snapshot"))
      .map(([, options]) => JSON.parse(options.body).json);
    expect(commands).toHaveLength(2);
    expect(commands[1].key).toBe(commands[0].key);
    expect(
      h
        .client()
        .snapshot.records.filter(
          (row: OpRecord) => row.data.sourceId === "stage-1",
        ),
    ).toHaveLength(1);
  });
});
