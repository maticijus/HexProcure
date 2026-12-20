import { describe, it, expect } from "vitest";
import { beginActorContext, clearActorContext, currentTokenAttribution, runWithToken } from "./actor-context";

const bot = { id: "t1", kind: "agent", label: "Bot" };

describe("runWithToken", () => {
  it("shows the token inside, to awaited work too, and nothing after", async () => {
    expect(currentTokenAttribution()).toBeNull();
    const seen = await runWithToken(bot, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentTokenAttribution();
    });
    expect(seen).toEqual(bot);
    expect(currentTokenAttribution()).toBeNull();
  });

  it("lets a person call inside a token call", async () => {
    await runWithToken(bot, async () => {
      await runWithToken(null, async () => expect(currentTokenAttribution()).toBeNull());
      expect(currentTokenAttribution()).toEqual(bot);
    });
  });
});

describe("clearActorContext", () => {
  it("drops the holder opened by beginActorContext", () => {
    beginActorContext().token = bot;
    expect(currentTokenAttribution()).toEqual(bot);
    clearActorContext();
    expect(currentTokenAttribution()).toBeNull();
  });
});
