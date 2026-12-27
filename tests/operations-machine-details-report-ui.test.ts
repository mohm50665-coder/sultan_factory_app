import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { URL } from "node:url";
import React from "react";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as reports from "../shared/operations-reports";
import type { OpRecord, OpSnapshot } from "../shared/operations-model";

const require = createRequire(import.meta.url);
function harness(width = 1024) {
  const hookStates = new Map<string, any[]>();
  let active: any[] = [],
    cursor = 0;
  const printHtml = vi.fn(async (_html: string) => undefined);
  const openOperationsFile = vi.fn();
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
    useEffect: () => undefined,
  };
  const dependencies: Record<string, any> = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "react-native": {
      Modal: "Modal",
      Image: "Image",
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      Text: "Text",
      View: "View",
      StyleSheet: { create: (styles: any) => styles },
      useWindowDimensions: () => ({ width }),
    },
    "@/components/localized-text": { Text: "Text", useDisplayLanguage: () => "ar" },
    "../shared/operations-reports": reports,
    "../shared/operations-order-timeline": {},
    "../lib/operations-client": { openOperationsFile },
    "./operations-production/common": { ProductImage: "ProductImage" },
    "./operations-ui": {
      ...Object.fromEntries(
        ["Button", "Card", "Empty", "Field", "Notice", "Row", "Select"].map(
          (name) => [name, name],
        ),
      ),
      palette: {},
      printHtml,
    },
  };
  const exports: any = {};
  const code = ts.transpileModule(
    readFileSync(
      new URL("../components/operations-reports.tsx", import.meta.url),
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
  runInNewContext(code + "\nexports.SectionView = SectionView;", {
    exports,
    require: (path: string) => {
      if (!(path in dependencies))
        throw new Error(`Unisolated report dependency ${path}`);
      return dependencies[path];
    },
  });
  const render = (props: any) => {
    const elements: React.ReactElement<any>[] = [];
    const visit = (node: React.ReactNode, path: string) => {
      React.Children.forEach(node, (child, index) => {
        if (!React.isValidElement<any>(child)) return;
        const next = `${path}/${child.key ?? index}`;
        if (typeof child.type === "function") {
          active = hookStates.get(next) ?? [];
          hookStates.set(next, active);
          cursor = 0;
          visit((child.type as any)(child.props), `${next}/component`);
        } else {
          elements.push(child);
          visit((child as React.ReactElement<any>).props.children, next);
        }
      });
    };
    visit(React.createElement(exports.SectionView, props), "root");
    return elements;
  };
  return { render, printHtml, openOperationsFile };
}
const now = "2026-12-15T08:00:00Z";
const record = (
  kind: OpRecord["kind"],
  id: string,
  data: Record<string, any>,
): OpRecord => ({
  kind,
  id,
  data,
  reference: `REF-${id}`,
  version: 1,
  ownerId: 1,
  assigneeId: null,
  status: "active",
  createdAt: now,
  updatedAt: now,
});
function fixture() {
  const batch = record("batch", "b1", {
    machineId: "m1",
    shiftId: "s1",
    name: "منتج التشغيل",
    size: "M",
    color: "أزرق",
    colorNumber: "001",
    firstPairs: 13,
    secondPairs: 1,
    startedAt: "2026-12-15T05:00:00Z",
    endedAt: now,
    components: [{ name: "قطن ممشط", grams: 2 }],
    yarnUsedGrams: 30,
    wasteGrams: 2,
  });
  const snapshot: OpSnapshot = {
    revision: 1,
    records: [
      record("machine", "m1", { name: "RS1" }),
      record("shift", "s1", { name: "صباحية" }),
      batch,
    ],
    events: [
      {
        id: "finish",
        key: "finish",
        recordId: "b1",
        recordKind: "batch",
        action: "batch.finish",
        at: now,
        actorId: 2,
        actorName: "المدير",
        version: 1,
        snapshot: batch.data,
      },
    ],
    movements: [],
    staff: [],
    permissions: ["reports"],
    serverTime: now,
  };
  const report = reports.buildOperationsReport(
    snapshot,
    "2026-12-15",
    "2026-12-15",
  );
  return {
    report,
    section: report.sections.find((section) => section.id === "machines")!,
    open: vi.fn(),
    busy: false,
  };
}
const content = (elements: React.ReactElement<any>[]) => {
  const text = (node: React.ReactNode): string =>
    React.Children.toArray(node)
      .map((child) =>
        React.isValidElement<any>(child)
          ? text((child as React.ReactElement<any>).props.children)
          : String(child),
      )
      .join("");
  return elements
    .filter((element) => element.type === "Text")
    .map((element) => text(element.props.children))
    .join("\n");
};
const button = (elements: React.ReactElement<any>[], label: string) => {
  const match = elements.find(
    (element) => element.type === "Button" && element.props.title === label,
  );
  expect(match, label).toBeDefined();
  return match!;
};

describe("واجهة تفاصيل تقرير المكائن الفعلية", () => {
  it.each([390, 1024])(
    "يفتح التشغيل والمنتج والخيوط على عرض %s مع النواقص ومصادر الحدث",
    (width) => {
      const ui = harness(width),
        props = fixture();
      let elements = ui.render(props);
      expect(content(elements)).toContain("ملخص كل ماكينة وتفاصيل التشغيل");
      expect(content(elements)).toContain(
        "اتحاد المدة المسجلة داخل الفترة (ساعة)",
      );
      expect(content(elements)).toContain(
        "عدد الإبر المستخدمة في الإنتاج: غير محسوب / غير مسجل",
      );
      expect(content(elements)).not.toContain(
        "استهلاك المكون في المنتج دون الهدر (جم)",
      );
      button(elements, "عرض التشغيلات والمنتجات والخيوط (1)").props.onPress();
      elements = ui.render(props);
      expect(content(elements)).toContain("الدفعة: REF-b1");
      expect(content(elements)).toContain("المسؤول: المدير");
      button(elements, "عرض تفاصيل المنتجات (1)").props.onPress();
      elements = ui.render(props);
      expect(content(elements)).toContain("أول (درزن وباقي): 1 درزن و1 زوج");
      button(elements, "عرض مكونات الخيوط (1)").props.onPress();
      elements = ui.render(props);
      expect(content(elements)).toContain("نوع الخيط: قطن ممشط");
      expect(content(elements)).toContain(
        "استهلاك المكون في المنتج دون الهدر (جم)",
      );
      const source = elements.find(
        (element) =>
          element.type === "Pressable" &&
          element.props.accessibilityLabel === "فتح سجلات المصدر",
      );
      source!.props.onPress();
      expect(props.open.mock.calls[0][0][0]).toMatchObject({
        eventId: "finish",
        date: "2026-12-15",
      });
      expect(ui.openOperationsFile).not.toHaveBeenCalled();
    },
  );
  it("يطبع جميع التفاصيل المغلقة بنفس بيانات الشاشة دون طلب بيانات أو صور", async () => {
    const ui = harness(),
      props = fixture();
    const elements = ui.render(props);
    expect(content(elements)).not.toContain(
      "استهلاك المكون في المنتج دون الهدر (جم)",
    );
    button(elements, "طباعة جميع المكائن المسجلة").props.onPress();
    await Promise.resolve();
    expect(ui.printHtml).toHaveBeenCalledOnce();
    const html = ui.printHtml.mock.calls[0][0];
    expect(html).toContain("استهلاك المكون في المنتج دون الهدر (جم)");
    expect(html).toContain("نوع الخيط");
    expect(html).toContain("REF-b1");
    expect(ui.openOperationsFile).not.toHaveBeenCalled();
  });
});
