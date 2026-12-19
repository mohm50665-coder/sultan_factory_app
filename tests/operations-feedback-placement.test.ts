import { readFileSync } from "node:fs";
import { URL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Inspect the real JSX tree, not source substrings or a copy of validation logic.
// The existing behavioral UI suites keep ownership of action/signature semantics.
const cases = [
  ["operations-production/batches", "MachineCompletion", ["confirm"]],
  ["operations-production/batches", "Directory", ["save"]],
  ["operations-production/batches", "BatchStart", ["reviewStart", "start"]],
  [
    "operations-production/batches",
    "BatchCard",
    ["reviewFinish", "finish", "send"],
  ],
  ["operations-production/materials-request", "YarnForm", ["save", "perform"]],
  ["operations-production/materials-request", "YarnCard", ["confirm"]],
  ["operations-production/product-catalog", "ProductForm", ["save"]],
  ["operations-production/storage", "Storage", ["create", "print", "transfer"]],
  ["operations-production/stages", "StageCard", ["receive", "deliver"]],
  ["operations-production/stages", "StagesPanel", ["printRecords"]],
  [
    "operations-production/yarn",
    "ProductionOrderInboxCard",
    ["decide", "reassign"],
  ],
  [
    "operations-admin-lifecycle",
    "OperationsAdminLifecycle",
    ["reviewAction", "confirmAction"],
  ],
] as const;

function descendants(root: ts.Node): ts.Node[] {
  const nodes: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return nodes;
}

function opening(node: ts.Node) {
  return ts.isJsxElement(node)
    ? node.openingElement
    : ts.isJsxSelfClosingElement(node)
      ? node
      : undefined;
}

describe("action feedback follows the actual interactive JSX", () => {
  it.each(cases)("%s / %s", (file, name, handlers) => {
    const source = ts.createSourceFile(
      `${file}.tsx`,
      readFileSync(
        new URL(`../components/${file}.tsx`, import.meta.url),
        "utf8",
      ),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const component = source.statements.find(
      (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && node.name?.text === name,
    );
    expect(component, `Actual component ${name}`).toBeDefined();
    const nodes = descendants(component!);
    const feedback = nodes.filter(
      (node) =>
        ts.isJsxExpression(node) &&
        node.expression &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "action" &&
        node.expression.name.text === "notices",
    );
    expect(feedback, "Render each action's feedback once").toHaveLength(1);
    const matched = new Set<string>();
    for (const node of nodes) {
      const element = opening(node);
      if (!element) continue;
      if (element.tagName.getText(source) === "Signature") {
        expect(
          node.end,
          "Feedback must follow the signature form",
        ).toBeLessThan(feedback[0].pos);
      }
      if (element.tagName.getText(source) !== "Button") continue;
      const onPress = element.attributes.properties.find(
        (attribute): attribute is ts.JsxAttribute =>
          ts.isJsxAttribute(attribute) &&
          attribute.name.getText(source) === "onPress",
      );
      if (!onPress) continue;
      const references = descendants(onPress).filter(ts.isIdentifier);
      const used = handlers.filter((handler) =>
        references.some((reference) => reference.text === handler),
      );
      if (!used.length) continue;
      used.forEach((handler) => matched.add(handler));
      expect(
        node.end,
        `Feedback must follow the ${used.join(" / ")} action button`,
      ).toBeLessThan(feedback[0].pos);
    }
    expect([...matched].sort(), "All real action handlers covered").toEqual(
      [...handlers].sort(),
    );
  });
});
