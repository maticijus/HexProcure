import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PDF_FIXTURE_DIR, PDF_FIXTURES, writePdfFixtures } from "./pdf-fixture.test-support";

if (process.env.PDF_FIXTURES_WRITE === "1") writePdfFixtures();

const listFiles = (dir: string, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`],
  );

describe("committed PDF fixtures", () => {
  it.each(Object.keys(PDF_FIXTURES))("%s equals, byte for byte, what the script builds", (path) => {
    const committed = readFileSync(join(PDF_FIXTURE_DIR, path));
    expect(Buffer.from(PDF_FIXTURES[path]()).equals(committed)).toBe(true);
    expect(statSync(join(PDF_FIXTURE_DIR, path)).size).toBeLessThan(200 * 1000);
  });

  it("has no PDF file that the script does not build", () => {
    const onDisk = listFiles(PDF_FIXTURE_DIR).filter((f) => f.endsWith(".pdf"));
    expect(onDisk.sort()).toEqual(Object.keys(PDF_FIXTURES).sort());
  });

  it("says in its README that the script made each file", () => {
    expect(existsSync(join(PDF_FIXTURE_DIR, "README.md"))).toBe(true);
    expect(readFileSync(join(PDF_FIXTURE_DIR, "README.md"), "utf8")).toContain("pdf-fixture.test-support.ts");
  });
});
