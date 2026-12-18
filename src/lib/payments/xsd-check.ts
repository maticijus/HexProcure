import { execFileSync } from "node:child_process";
import path from "node:path";

const SCHEMA = path.join(__dirname, "__fixtures__", "pain.001.001.09.xsd");

/** Test helper: validates a file against the ISO 20022 pain.001.001.09 schema with xmllint. Never skips. */
export function validatePain001(xml: string, binary = "xmllint"): { valid: boolean; exitCode: number } {
  try {
    execFileSync(binary, ["--noout", "--schema", SCHEMA, "-"], { input: xml, stdio: ["pipe", "ignore", "ignore"] });
    return { valid: true, exitCode: 0 };
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { status?: number | null };
    if (err.code === "ENOENT") throw new Error("xmllint is required (package libxml2-utils)");
    return { valid: false, exitCode: err.status ?? 1 };
  }
}
