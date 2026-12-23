// Every page and layout resolves the request's locale itself: a client navigation renders a page
// without its layouts, so a page that skips the call renders in the instance locale.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = "src/app";

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return /^(page|layout)\.tsx$/.test(name) ? [full] : [];
  });
}

// A client page runs no server component code: it takes the locale from LocaleProvider in the root layout.
// The list is exact, so a new client page fails here until someone adds it on purpose.
const CLIENT_PAGES = [
  "src/app/(app)/attachments/page.tsx",
  "src/app/(app)/recurring/page.tsx",
  "src/app/(app)/requisitions/new/page.tsx",
  "src/app/(app)/sourcing/new/page.tsx",
];

function isClientFile(file: string): boolean {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const first = src.statements[0];
  return !!first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === "use client";
}

/** Exported functions that render text (the default export and generateMetadata) without the helper call. */
function unresolved(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const rendering = src.statements.filter(ts.isFunctionDeclaration).filter(
    (f) => f.name?.text === "generateMetadata" || f.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
  );
  if (rendering.length === 0) return [`${file}: no exported function found`];
  return rendering
    .filter((f) => !/^\{\s*await resolveLocale\(\);/.test(f.body?.getText() ?? ""))
    .map((f) => `${file}: ${f.name?.text} does not start with await resolveLocale()`);
}

describe("pages and layouts", () => {
  it("resolve the request's locale before anything else", () => {
    const files = routeFiles(APP);
    expect(files.length).toBeGreaterThan(30);
    expect(files).toContain("src/app/layout.tsx");
    expect(files.filter((f) => !CLIENT_PAGES.includes(f)).flatMap(unresolved)).toEqual([]);
  });

  it("exempt exactly the listed client pages", () => {
    expect(routeFiles(APP).filter(isClientFile).sort()).toEqual(CLIENT_PAGES);
  });
});

// These read the request's locale, so a call that runs when the module loads keeps the instance locale for good.
const LOCALE_CALLS = new Set(["t", "enumLabel", "formatMoney", "formatDate", "formatDateValue", "currencySymbol", "currentLang", "currentLocaleName"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => path.join(dir, name))
    .filter((file) => !file.startsWith("src/lib/i18n/"));
}

/** Locale-dependent calls outside a function body. A function passed inline to a call, as in LIST.map(...), counts as run on load. */
function callsOnLoad(file: string, text: string): string[] {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) && !ts.isCallExpression(node.parent)) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && LOCALE_CALLS.has(node.expression.text)) {
      found.push(`${file}:${src.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

describe("module constants", () => {
  it("hold no text or format of a locale", () => {
    const files = sourceFiles("src");
    expect(files.length).toBeGreaterThan(200);
    expect(files.flatMap((file) => callsOnLoad(file, readFileSync(file, "utf8")))).toEqual([]);
  });

  it("are told apart from functions", () => {
    const text = [
      'const A = { label: t("x") };',
      'const B = LIST.map((v) => enumLabel("role", v));',
      'const c = () => t("x");',
      "function d(tag = currentLang()) { return LIST.map((v) => formatMoney(v, tag)); }",
    ].join("\n");
    expect(callsOnLoad("sample.tsx", text)).toEqual(['sample.tsx:1 t("x")', 'sample.tsx:2 enumLabel("role", v)']);
  });
});
