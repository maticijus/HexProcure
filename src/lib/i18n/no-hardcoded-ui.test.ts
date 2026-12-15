import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { en } from "./en";

const ROOTS = ["src/app", "src/components"];
// The brand name that is never translated.
const ALLOWED_FILES = new Set<string>();
const ALLOWED_TEXT = new Set(["HexProcure"]);
// JSX props and object properties whose value is copy shown to the user.
const COPY_NAMES = new Set(["placeholder", "aria-label", "title", "alt", "label", "submitLabel", "hint", "who"]);
// Calls whose argument is copy shown to the user.
const COPY_CALLS = new Set(["confirm", "alert", "setMessage", "setError"]);

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return tsxFiles(full);
    return full.endsWith(".tsx") && !full.endsWith(".test.tsx") ? [full] : [];
  });
}

const hasWords = (s: string, min: number) => new RegExp(`[A-Za-z]{${min}}`).test(s) && !ALLOWED_TEXT.has(s.trim()) && !(s in en);

/** String literals and templates a value can evaluate to (branches of ?:, ??, ||, &&), not call arguments or comparisons. */
function resultStrings(node: ts.Node): (ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression)[] {
  if (ts.isParenthesizedExpression(node)) return resultStrings(node.expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) return [node];
  if (ts.isConditionalExpression(node)) return [...resultStrings(node.whenTrue), ...resultStrings(node.whenFalse)];
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.AmpersandAmpersandToken) {
      return [...resultStrings(node.left), ...resultStrings(node.right)];
    }
  }
  return [];
}

function literalText(n: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression): string {
  if (ts.isTemplateExpression(n)) return [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join(" ");
  return n.text;
}

function hardcoded(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const at = (n: ts.Node) => `${file}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const checkValue = (value: ts.Node, what: string) => {
    for (const s of resultStrings(value)) {
      if (hasWords(literalText(s), 2)) found.push(`${at(s)} ${what} ${s.getText()}`);
    }
  };
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n) && hasWords(n.text, 2)) found.push(`${at(n)} text "${n.text.trim()}"`);
    if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) {
      checkValue(n.expression, "child expression");
    }
    if (ts.isJsxAttribute(n) && COPY_NAMES.has(n.name.getText()) && n.initializer) {
      if (ts.isStringLiteral(n.initializer)) checkValue(n.initializer, n.name.getText());
      else if (ts.isJsxExpression(n.initializer) && n.initializer.expression) checkValue(n.initializer.expression, n.name.getText());
    }
    if (ts.isPropertyAssignment(n) && COPY_NAMES.has(n.name.getText())) checkValue(n.initializer, `property ${n.name.getText()}`);
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && COPY_CALLS.has(n.expression.text)) {
      for (const arg of n.arguments) checkValue(arg, `${n.expression.text}()`);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return found;
}

describe("no hardcoded UI strings", () => {
  it("wraps UI copy in t(): JSX text, text props, child expressions, confirm and setMessage/setError", () => {
    const offenders = ROOTS.flatMap(tsxFiles)
      .filter((f) => !ALLOWED_FILES.has(f))
      .flatMap(hardcoded);
    expect(offenders).toEqual([]);
  });
});
