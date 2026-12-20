import { describe, it, expect } from "vitest";
import { connectTo } from "../fake-api.test-support.js";

async function description(tool: string) {
  const { client } = await connectTo({});
  return (await client.listTools()).tools.find((t) => t.name === tool)?.description ?? "";
}

describe("MCP texts after wave 2", () => {
  it("instructions name resubmit among the things only a person in a signed-in session does", async () => {
    const { client } = await connectTo({});
    const text = client.getInstructions() ?? "";
    expect(text).toMatch(/cannot approve, reject, cancel, withdraw or edit anything, and you cannot resubmit a rejected invoice/);
    expect(text).toMatch(/resubmit.*person in a signed-in session/);
  });

  it("list_invoices says a rejected invoice can be edited and resubmitted in the app, a credit note and a voided one stay final", async () => {
    const d = await description("list_invoices");
    expect(d).toMatch(/REJECTED invoice \(not a credit note\) can be edited and resubmitted in the app by the person who entered it/);
    expect(d).toMatch(/new approval round/);
    expect(d).toMatch(/VOIDED and a REJECTED credit note stay final/);
  });

  it("get_invoice names the open amounts that are 0 once the invoice is PAID", async () => {
    const d = await description("get_invoice");
    expect(d).toMatch(/openMinor, openNetMinor and openGrossMinor are 0 once the invoice is PAID/);
  });
});
