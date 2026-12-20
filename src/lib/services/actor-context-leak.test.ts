import { describe, it, expect } from "vitest";
import { beginActorContext, currentTokenAttribution } from "./actor-context";

// Two tests in file order. The first leaves a holder behind the way getActor does
// (enterWith). The second needs the vitest setup to have cleared it.
describe("token store between tests", () => {
  it("opens a holder with a token, as getActor does", () => {
    beginActorContext().token = { id: "leak", kind: "agent", label: "Leak" };
    expect(currentTokenAttribution()).not.toBeNull();
  });

  it("shows no token in the next test, without a runWithToken wrapper", () => {
    expect(currentTokenAttribution()).toBeNull();
  });
});
