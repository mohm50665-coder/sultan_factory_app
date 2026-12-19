import * as stageDeliveryResponse from "../shared/operations-stage-delivery-response";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as model from "../shared/operations-model";
import { operationDepartment } from "../shared/operations-engine";
import * as tracking from "../shared/operations-order-tracking";
import * as input from "../shared/operations-order-input";
import * as composition from "../shared/operations-order-composition";
import * as timeline from "../shared/operations-order-timeline";
import * as media from "../shared/operations-order-media";
import * as productionDetailReport from "../shared/operations-production-detail-report";
import * as allocation from "../shared/operations-production-allocation";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";

const require = createRequire(import.meta.url);
const at = "2026-12-19T12:00:00.000Z";
const original = {
  key: "private/operations/1/original.png",
  name: "الأصل.png",
  mime: "image/png",
};
const actual = {
  key: "private/operations/2/actual.webp",
  name: "التنفيذ.webp",
  mime: "image/webp",
};
const pdf = {
  key: "private/operations/1/design.pdf",
  name: "التصميم.pdf",
  mime: "application/pdf",
};
const make = (
  id: string,
  kind: OpRecord["kind"],
  data: Record<string, any>,
): OpRecord => ({
  id,
  kind,
  data,
  reference: id,
  status: "pending",
  version: 2,
  ownerId: 2,
  assigneeId: 2,
  createdAt: at,
  updatedAt: at,
});
const order = () =>
  make("order-1", "production_order", {
    name: "منتج",
    attachments: [original, pdf],
    customer: { name: "عميل لا يعرض للعامل", phone: "0500000000" },
  });
const batch = () =>
  make("batch-1", "batch", {
    orderId: "order-1",
    productionEntryVersion: 3,
    image: actual,
    orderMediaSnapshot: media.createOrderMediaSnapshot(order()),
  });
const snapshot = (records: OpRecord[]): OpSnapshot => ({
  revision: 1,
  serverTime: at,
  permissions: ["stages"],
  records,
  events: [],
  movements: [],
  staff: [],
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// Execute the actual components, domain media helper and action hook; only native controls,
// authorization context and external file/print boundaries are isolated. Effects include deps/cleanup.
function harness() {
  let actor: any = { id: 2, role: "manager", isActive: 1 };
  const cache: Record<string, any> = {};
  const hooks = new Map<string, any[]>();
  let active: any[] = [],
    cursor = 0;
  let effects: Array<() => void> = [];
  const openFile = vi.fn(
    async (key: string) => `https://files.test/${key.split("/").at(-1)}`,
  );
  const openURL = vi.fn(async (_url: string) => undefined);
  const printHtml = vi.fn(async (_html: string) => undefined);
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
        index = cursor++;
      const previous = list[index];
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
  };
  const deps: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      View: "View",
      Text: "Text",
      Image: "Image",
      Linking: { openURL },
      StyleSheet: { create: (value: any) => value },
    },
    "../../shared/operations-stage-delivery-response": stageDeliveryResponse,
    "@/shared/operations-stage-delivery-response": stageDeliveryResponse,
    "../../shared/operations-model": model,
    "../../shared/operations-engine": { operationDepartment },
    "../../shared/operations-order-tracking": tracking,
    "../../shared/operations-order-input": input,
    "../../shared/operations-order-composition": composition,
    "../../shared/operations-order-timeline": timeline,
    "../../shared/operations-order-media": media,
    "../../shared/operations-production-detail-report": productionDetailReport,
    "../../shared/operations-production-allocation": allocation,
    "../../lib/auth-context": { useAuth: () => ({ user: actor }) },
    "../../lib/operations-client": { openOperationsFile: openFile },
    "../operations-ui": {
      ...Object.fromEntries(
        [
          "Button",
          "Notice",
          "Row",
          "Card",
          "Empty",
          "Field",
          "Quantity",
          "Select",
          "Signature",
        ].map((name) => [name, name]),
      ),
      printHtml,
      printRecords: vi.fn(),
    },
    "./storage": { Storage: "Storage" },
  };
  function load(name: string): any {
    if (cache[name]) return cache[name];
    const module = { exports: {} as any };
    cache[name] = module.exports;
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
      code + (name === "stages" ? "\nexports.StageCard = StageCard;" : ""),
      {
        module,
        exports: module.exports,
        require: (name: string) => {
          if (name in deps) return deps[name];
          if (name === "./common") return load("common");
          throw new Error(`Unexpected UI dependency ${name}`);
        },
      },
    );
    return module.exports;
  }
  function render(name: string, props: any, module = "common") {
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
        if (typeof child.type === "function") {
          visited.add(key);
          active = hooks.get(key) ?? [];
          hooks.set(key, active);
          cursor = 0;
          visit((child.type as any)(child.props), `${key}/component`);
        } else {
          nodes.push(child);
          visit(child.props.children, key);
        }
      });
    effects = [];
    visit(React.createElement(load(module)[name], props), "root");
    for (const [key, values] of hooks)
      if (!visited.has(key)) {
        values.forEach((value) => value?.cleanup?.());
        hooks.delete(key);
      }
    effects.forEach((effect) => effect());
    return nodes;
  }
  const by = (tree: any[], label: string) =>
    tree.find(
      (node) =>
        node.props?.accessibilityLabel === label || node.props?.title === label,
    );
  return {
    render,
    load,
    by,
    openFile,
    openURL,
    printHtml,
    setActor(next: any) {
      actor = next;
    },
    unmount() {
      for (const values of hooks.values())
        values.forEach((value) => value?.cleanup?.());
      hooks.clear();
    },
  };
}
const images = (tree: any[]) => tree.filter((node) => node.type === "Image");
const text = (tree: any[]) =>
  tree
    .filter((node) => typeof node === "string" || typeof node === "number")
    .join(" ");

describe("actual original/execution media UI", () => {
  it.each([original.key, original])(
    "automatically opens an authorized string/object reference without an initial click: %j",
    async (value) => {
      const h = harness();
      expect(images(h.render("ProductImage", { value }))).toHaveLength(0);
      expect(h.openFile).toHaveBeenCalledOnce();
      expect(h.openFile).toHaveBeenCalledWith(original.key);
      await tick();
      const image = images(h.render("ProductImage", { value }))[0];
      expect(image.props.source.uri).toBe("https://files.test/original.png");
      expect(image.props.resizeMode).toBe("contain");
      expect(image.props.style).toMatchObject({ width: "100%", height: 210 });
    },
  );
  it("renders legacy raster data only without treating it as a private link", async () => {
    const h = harness(),
      value = "data:image/png;base64,aGVsbG8=";
    h.render("ProductImage", { value });
    await tick();
    expect(
      images(h.render("ProductImage", { value }))[0].props.source.uri,
    ).toBe(value);
    expect(h.openFile).not.toHaveBeenCalled();
  });
  it.each([
    "https://files.test/arbitrary.png",
    "/storage/image.png",
    "private/operations/1/file.pdf",
    "private/operations/1/file.svg",
    "data:image/svg+xml;base64,PHN2Zz4=",
    { key: original.key, mime: "application/pdf" },
  ])(
    "does not open or create an Image for an untrusted/non-raster value %j",
    async (value) => {
      const h = harness();
      h.render("ProductImage", { value });
      await tick();
      expect(images(h.render("ProductImage", { value }))).toHaveLength(0);
      expect(h.openFile).not.toHaveBeenCalled();
    },
  );
  it.each(["key", "record", "actor", "inactive", "logout"])(
    "clears already displayed image in the same render when %s changes",
    async (change) => {
      const h = harness();
      let props = { value: original.key, scopeKey: "record:1" };
      h.render("ProductImage", props);
      await tick();
      expect(images(h.render("ProductImage", props))).toHaveLength(1);
      if (change === "key") props = { ...props, value: actual.key };
      if (change === "record") props = { ...props, scopeKey: "record:2" };
      if (change === "actor") h.setActor({ id: 3, role: "user", isActive: 1 });
      if (change === "inactive")
        h.setActor({ id: 2, role: "manager", isActive: 0 });
      if (change === "logout") h.setActor(null);
      expect(images(h.render("ProductImage", props))).toHaveLength(0);
    },
  );
  it.each(["key", "record", "actor", "unmount"])(
    "ignores an old pending file response after %s changes",
    async (change) => {
      const h = harness();
      let resolve!: (uri: string) => void;
      h.openFile.mockImplementationOnce(
        () =>
          new Promise<string>((done) => {
            resolve = done;
          }),
      );
      let props = { value: original.key, scopeKey: "record:1" };
      h.render("ProductImage", props);
      if (change === "key") props = { ...props, value: actual.key };
      if (change === "record") props = { ...props, scopeKey: "record:2" };
      if (change === "actor") h.setActor({ id: 3, role: "user", isActive: 1 });
      if (change === "unmount") h.unmount();
      else h.render("ProductImage", props);
      resolve("https://files.test/STALE.png");
      await tick();
      expect(
        images(h.render("ProductImage", props)).some((image) =>
          image.props.source.uri.includes("STALE"),
        ),
      ).toBe(false);
    },
  );
  it("offers explicit retry after a download failure and image-load failure without polling", async () => {
    const h = harness(),
      props = { value: original };
    h.openFile.mockRejectedValueOnce(new Error("تعذر التحميل"));
    h.render("ProductImage", props);
    await tick();
    h.by(
      h.render("ProductImage", props),
      "إعادة محاولة تحميل الصورة",
    ).props.onPress();
    await tick();
    images(h.render("ProductImage", props))[0].props.onError();
    expect(images(h.render("ProductImage", props))).toHaveLength(0);
    expect(h.openFile).toHaveBeenCalledTimes(2);
    h.by(
      h.render("ProductImage", props),
      "إعادة محاولة تحميل الصورة",
    ).props.onPress();
    await tick();
    expect(images(h.render("ProductImage", props))).toHaveLength(1);
    expect(h.openFile).toHaveBeenCalledTimes(3);
  });
  it("does not restore the previous account image after logout and login before the new response", async () => {
    const h = harness(),
      props = { value: original };
    h.render("ProductImage", props);
    await tick();
    expect(images(h.render("ProductImage", props))).toHaveLength(1);
    h.setActor(null);
    expect(images(h.render("ProductImage", props))).toHaveLength(0);
    h.openFile.mockImplementationOnce(
      () => new Promise<string>(() => undefined),
    );
    h.setActor({ id: 2, role: "manager", isActive: 1 });
    expect(images(h.render("ProductImage", props))).toHaveLength(0);
    expect(images(h.render("ProductImage", props))).toHaveLength(0);
    h.unmount();
  });
  it("uses the immutable original snapshot instead of a changed order or catalog and exposes no customer/other attachments", async () => {
    const h = harness(),
      saved = batch(),
      changed = order();
    changed.data.attachments = [
      { ...original, key: "private/operations/1/NEW.png" },
    ];
    const props = { record: saved, snapshot: snapshot([saved, changed]) };
    const before = structuredClone(props.snapshot);
    h.render("OrderMediaGallery", props);
    await tick();
    const tree = h.render("OrderMediaGallery", props);
    expect(h.by(tree, "صورة أمر الإنتاج الأصلية").props.source.uri).toBe(
      "https://files.test/original.png",
    );
    expect(h.by(tree, "صورة التنفيذ الفعلية").props.source.uri).toBe(
      "https://files.test/actual.webp",
    );
    expect(text(tree)).not.toContain("عميل لا يعرض");
    expect(text(tree)).not.toContain("0500000000");
    expect(h.openFile).not.toHaveBeenCalledWith("private/operations/1/NEW.png");
    expect(props.snapshot).toEqual(before);
  });
  it("honors authoritative null original and keeps PDF as a separate explicit original attachment", async () => {
    const h = harness(),
      saved = batch();
    saved.data.orderMediaSnapshot.image = null;
    saved.data.orderMediaSnapshot.document = pdf;
    const props = { record: saved, snapshot: snapshot([saved, order()]) };
    h.render("OrderMediaGallery", props);
    await tick();
    const tree = h.render("OrderMediaGallery", props);
    expect(text(tree)).toContain("لا توجد صورة أصلية");
    expect(images(tree)).toHaveLength(1);
    expect(h.openFile).not.toHaveBeenCalledWith(original.key);
    h.by(tree, "فتح المرفق الأصلي (PDF)").props.onPress();
    await tick();
    expect(h.openFile).toHaveBeenCalledWith(pdf.key);
    expect(h.openURL).toHaveBeenCalledWith("https://files.test/design.pdf");
  });
  it("does not open a late PDF after the record or user changes", async () => {
    const h = harness(),
      saved = batch();
    saved.data.orderMediaSnapshot.image = null;
    saved.data.orderMediaSnapshot.document = pdf;
    const props = { record: saved, snapshot: snapshot([saved]) };
    let resolve!: (url: string) => void;
    h.openFile.mockImplementation((key) =>
      key === pdf.key
        ? new Promise<string>((done) => {
            resolve = done;
          })
        : Promise.resolve("https://files.test/actual.webp"),
    );
    h.by(
      h.render("OrderMediaGallery", props),
      "فتح المرفق الأصلي (PDF)",
    ).props.onPress();
    h.setActor({ id: 4, role: "user", isActive: 1 });
    h.render("OrderMediaGallery", props);
    resolve("https://files.test/late.pdf");
    await tick();
    expect(h.openURL).not.toHaveBeenCalled();
  });
  it.each([
    "rosso",
    "qalb",
    "antislip",
    "kawiya",
    "inspection",
    "packing",
    "storage",
  ])(
    "keeps both references in the actual %s stage card with only the stage visible",
    async (stage) => {
      const h = harness(),
        saved = batch();
      const record = make(`stage-${stage}`, "stage", {
        ...saved.data,
        batchId: saved.id,
        stage,
        type: "مانع انزلاق",
        remainingFirstPairs: 12,
        remainingSecondPairs: 0,
      });
      const props = {
        record,
        snapshot: snapshot([record]),
        run: vi.fn(),
        busy: false,
      };
      h.render("StageCard", props, "stages");
      await tick();
      const tree = h.render("StageCard", props, "stages");
      expect(h.by(tree, "صورة أمر الإنتاج الأصلية").type).toBe("Image");
      expect(h.by(tree, "صورة التنفيذ الفعلية").type).toBe("Image");
      expect(props.run).not.toHaveBeenCalled();
      expect(text(tree)).not.toContain("0500000000");
    },
  );
  it("preserves a historical image with an explicit non-confirmation note", async () => {
    const h = harness(),
      saved = batch();
    delete saved.data.productionEntryVersion;
    const props = { record: saved, snapshot: snapshot([saved]) };
    h.render("OrderMediaGallery", props);
    await tick();
    expect(images(h.render("OrderMediaGallery", props))).toHaveLength(2);
    expect(text(h.render("OrderMediaGallery", props))).toContain(
      "لا يثبت هذا المرفق وحده تاريخ تصوير التنفيذ",
    );
  });
  it.each(["batch", "stage"] as const)(
    "prints original and execution headings for %s from each event snapshot, never current originals or internal payloads",
    async (kind) => {
      const h = harness(),
        saved = { ...batch(), kind },
        state = snapshot([saved, order()]);
      state.events = [
        {
          id: "event-1",
          recordId: saved.id,
          action: "batch.finish",
          at,
          actorId: 2,
          actorName: "مدير",
          version: 1,
          snapshot: {
            image: actual.key,
            orderMediaSnapshot: {
              ...saved.data.orderMediaSnapshot,
              image: {
                ...original,
                key: "private/operations/1/historical.png",
              },
            },
            _command: { secret: "NEVER_PRINT" },
            customer: { phone: "NEVER_CUSTOMER" },
          },
        } as any,
      ];
      const props = { record: saved, snapshot: state };
      h.by(
        h.render("RecordPrint", props),
        "طباعة سجل الإجراءات",
      ).props.onPress();
      await tick();
      expect(h.printHtml).toHaveBeenCalledOnce();
      const html = h.printHtml.mock.calls[0][0];
      expect(html).toContain("صورة أمر الإنتاج الأصلية");
      expect(html).toContain("صورة التنفيذ الفعلية");
      expect(html).toContain("https://files.test/historical.png");
      expect(html).not.toContain("https://files.test/original.png");
      expect(html).not.toContain("orderMediaSnapshot");
      expect(html).not.toContain("_command");
      expect(html).not.toContain("NEVER_");
    },
  );
  it("uses an authorized same-order shared actual only for current display and prints each image once", async () => {
    const h = harness(),
      source = batch();
    source.status = "sent";
    source.data = {
      ...source.data,
      firstPairs: 13,
      secondPairs: 2,
      endedAt: at,
      signature: "data:image/png;base64,c2ln",
    };
    const target = make("batch-2", "batch", {
      ...source.data,
      image: undefined,
    });
    target.status = "running";
    const state = snapshot([target, source]);
    const props = { record: target, snapshot: state };
    h.render("OrderMediaGallery", props);
    await tick();
    const tree = h.render("OrderMediaGallery", props);
    expect(h.by(tree, "صورة التنفيذ الفعلية").props.source.uri).toBe(
      "https://files.test/actual.webp",
    );
    expect(text(tree)).toContain("صورة تنفيذ مشتركة من الدفعة");
    h.unmount();
    h.by(h.render("RecordPrint", props), "طباعة التفاصيل").props.onPress();
    await vi.waitFor(() => expect(h.printHtml).toHaveBeenCalledOnce());
    const html = h.printHtml.mock.calls[0][0];
    expect(html.match(/class="product-image"/g)).toHaveLength(2);
    expect(html).toContain("صورة مشتركة من الدفعة batch-1");
    expect(html).not.toContain("batch.finish");
  });
  it("never reuses a raster print cache entry for an execution object with rejected MIME", async () => {
    const h = harness(),
      saved = batch();
    saved.data.image = { ...original, mime: "application/pdf" };
    const props = { record: saved, snapshot: snapshot([saved]) };
    h.by(h.render("RecordPrint", props), "طباعة التفاصيل").props.onPress();
    await tick();
    const html = h.printHtml.mock.calls[0][0];
    expect(html).toContain('alt="صورة أمر الإنتاج الأصلية"');
    expect(html).not.toContain('alt="صورة التنفيذ الفعلية"');
    expect(html).toContain("غير مسجلة في هذه النسخة");
  });
  it.each([
    pdf,
    pdf.key,
    "https://files.test/free.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
  ])("preserves PDF/URL/SVG print guards for %j", async (value) => {
    const h = harness();
    expect(
      await h.load("common").resolveExecutionPrintImage(value),
    ).toBeUndefined();
    expect(h.openFile).not.toHaveBeenCalled();
  });
});
