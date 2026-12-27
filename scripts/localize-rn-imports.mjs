#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--check");
const assigned = [
  ...fs
    .readdirSync(path.join(root, "components"))
    .filter((name) => /^operations.*\.tsx$/.test(name))
    .map((name) => `components/${name}`),
  ...fs
    .readdirSync(path.join(root, "components/operations-commercial"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `components/operations-commercial/${name}`),
  ...fs
    .readdirSync(path.join(root, "components/operations-production"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `components/operations-production/${name}`),
  "app/(tabs)/index.tsx",
  "app/operations/[module].tsx",
  "app/login.tsx",
  "app/register.tsx",
  "app/forgot-password.tsx",
  "app/users-management.tsx",
];
// The allowlist intentionally excludes archived custody, warehouse and dashboard screens.
let changed = 0;
for (const relative of assigned) {
  const filename = path.join(root, relative);
  const source = fs.readFileSync(filename, "utf8");
  const ast = ts.createSourceFile(
    filename,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const edits = [];
  for (const declaration of ast.statements) {
    if (
      !ts.isImportDeclaration(declaration) ||
      declaration.moduleSpecifier.text !== "react-native"
    )
      continue;
    const clause = declaration.importClause;
    if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings))
      continue;
    const elements = clause.namedBindings.elements;
    const isDisplay = (element) =>
      ["Text", "TextInput", "Alert"].includes(
        element.propertyName?.text || element.name.text,
      );
    const display = elements.filter(isDisplay);
    if (!display.length) continue;
    const other = elements.filter((element) => !isDisplay(element));
    const named = (items) =>
      items.map((element) => element.getText(ast)).join(", ");
    const defaultName = clause.name?.getText(ast);
    const nativeNames = [defaultName, other.length ? `{ ${named(other)} }` : ""]
      .filter(Boolean)
      .join(", ");
    const typePrefix = clause.isTypeOnly ? "type " : "";
    const replacement = [
      nativeNames
        ? `import ${typePrefix}${nativeNames} from "react-native";`
        : "",
      `import ${typePrefix}{ ${named(display)} } from "@/components/localized-text";`,
    ]
      .filter(Boolean)
      .join("\n");
    edits.push({
      start: declaration.getStart(ast),
      end: declaration.end,
      replacement,
    });
  }
  if (!edits.length) continue;
  changed++;
  let result = source;
  for (const edit of edits.reverse())
    result =
      result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  if (!dryRun) fs.writeFileSync(filename, result);
  console.log(
    `${dryRun ? "Needs migration" : "Localized imports"}: ${relative}`,
  );
}
if (dryRun && changed) process.exitCode = 1;
console.log(
  `${changed} file(s) ${dryRun ? "requiring migration" : "updated"}.`,
);
