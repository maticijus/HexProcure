import { describe, expect, it } from "vitest";
import { SMALL_JSON_LIMIT, readSmallJson } from "./small-json";
import { DomainError } from "@/lib/services/p2p";

const req = (body: string) => new Request("http://x/api/v1/x", { method: "POST", body });

describe("readSmallJson", () => {
  it("parses a small body", async () => {
    expect(await readSmallJson(req('{"a":1}'))).toEqual({ a: 1 });
  });

  it("a body over 16 KB is refused before it is parsed", async () => {
    const big = `{"a":"${"x".repeat(SMALL_JSON_LIMIT)}"}`;
    const err = await readSmallJson(req(big)).catch((e) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect(err.code).toBe("VALIDATION");
    expect(err.message).toMatch(/16384/);
    // not valid JSON either: the size check comes first
    const bad = await readSmallJson(req("x".repeat(SMALL_JSON_LIMIT + 1))).catch((e) => e);
    expect(bad.message).toMatch(/16384/);
  });

  it("counts bytes, not characters", async () => {
    const wide = `{"a":"${"é".repeat(SMALL_JSON_LIMIT / 2)}"}`;
    expect((await readSmallJson(req(wide)).catch((e) => e)).code).toBe("VALIDATION");
  });

  it("a body that is not JSON is VALIDATION", async () => {
    expect((await readSmallJson(req("{nope")).catch((e) => e)).code).toBe("VALIDATION");
  });

  it("an empty body is VALIDATION", async () => {
    expect((await readSmallJson(req("")).catch((e) => e)).code).toBe("VALIDATION");
  });
});
