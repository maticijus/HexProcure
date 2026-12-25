import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runReadJob } from "./read-job";

const fixture = (...parts: string[]) => new Uint8Array(readFileSync(path.join(__dirname, "__fixtures__", ...parts)));
const run = (...parts: string[]) => runReadJob(fixture(...parts), "import");

describe("runReadJob", () => {
  it("returns the container, attachment name, rule check and draft of a PDF, as data a message can carry", () => {
    const result = run("pdf", "cii-classic.pdf");
    expect(result).toMatchObject({ ok: true, container: "PDF", validation: { syntax: "CII" }, draft: { format: "CII" } });
    expect(result.ok && result.attachmentName).toBeTruthy();
    expect(structuredClone(result)).toEqual(result);
  });

  it("returns an XML refusal as data", () => {
    expect(runReadJob(new Uint8Array(), "import")).toMatchObject({ ok: false, kind: "XML", rule: "EMPTY" });
  });

  it("returns a PDF refusal as data", () => {
    expect(run("pdf", "attacks", "no-attachment.pdf")).toMatchObject({ ok: false, kind: "PDF", rule: expect.any(String) });
  });

  it("returns the stored summary in summary mode, and null for a file that is no e-invoice", () => {
    expect(runReadJob(fixture("pdf", "cii-classic.pdf"), "summary")).toMatchObject({ v: 1, container: "PDF" });
    expect(runReadJob(new Uint8Array([0, 1, 2]), "summary")).toBeNull();
  });
});
