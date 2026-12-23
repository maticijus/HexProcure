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
