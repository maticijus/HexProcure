import { describe, expect, it } from "vitest";
import { buildPain001, Pain001Error, type Pain001Input } from "./pain001";

function iban(bban: string, country = "DE"): string {
  const n = (bban + country + "00").replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const d of n) r = (r * 10 + Number(d)) % 97;
  return country + String(98 - r).padStart(2, "0") + bban;
}
const DEBTOR_IBAN = iban("000000000000000001");
const CREDITOR_IBAN = iban("000000000000000002");

const pay = (over: Partial<Pain001Input["payments"][number]> = {}) => ({
  endToEndId: "E2E1",
  amountMinor: 12345,
  creditorName: "Beta Supplies",
  creditorIban: CREDITOR_IBAN,
  remittance: "Invoice 1",
  ...over,
});
const input = (over: Partial<Pain001Input> = {}): Pain001Input => ({
  messageId: "MSG1",
  createdAt: "2026-12-18T10:00:00Z",
  executionDate: "2026-12-21",
  debtor: { name: "Acme Buyer", iban: DEBTOR_IBAN },
  payments: [pay()],
  ...over,
});
const rule = (i: Pain001Input) => {
  try {
    buildPain001(i);
  } catch (e) {
    expect(e).toBeInstanceOf(Pain001Error);
    return (e as Pain001Error).rule;
  }
  return null;
};
const tag = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}[ >][^<]*`, "g"))].map((m) => m[0]);

describe("buildPain001", () => {
  it("NbOfTxs and CtrlSum match the payments in the group header and in the payment block", () => {
    const xml = buildPain001(input({ payments: [pay(), pay({ endToEndId: "E2E2", amountMinor: 5 })] }));
    expect(tag(xml, "NbOfTxs")).toEqual(["<NbOfTxs>2", "<NbOfTxs>2"]);
    expect(tag(xml, "CtrlSum")).toEqual(["<CtrlSum>123.50", "<CtrlSum>123.50"]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">')).toBe(true);
  });

  it("amounts are written from minor units without a float", () => {
    const t = (n: number) => tag(buildPain001(input({ payments: [pay({ amountMinor: n })] })), "InstdAmt")[0];
    expect(t(1)).toBe('<InstdAmt Ccy="EUR">0.01');
    expect(t(100)).toBe('<InstdAmt Ccy="EUR">1.00');
    expect(t(123456789)).toBe('<InstdAmt Ccy="EUR">1234567.89');
    expect(t(99_999_999_999)).toBe('<InstdAmt Ccy="EUR">999999999.99');
  });

  it("an amount below 0.01 or above 999999999.99 is refused", () => {
    for (const n of [0, -1, 100_000_000_000, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(rule(input({ payments: [pay({ amountMinor: n })] }))).toBe("AMOUNT_OUT_OF_RANGE");
    }
  });

  it("the only currency written is EUR", () => {
    const xml = buildPain001(input());
    expect([...xml.matchAll(/Ccy="([^"]*)"/g)].map((m) => m[1])).toEqual(["EUR"]);
  });

  it("service level SEPA, charge bearer SLEV, payment method TRF and debtor agent NOTPROVIDED are written", () => {
    const xml = buildPain001(input());
    expect(xml).toContain("<PmtMtd>TRF</PmtMtd>");
    expect(xml.split("<PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>")).toHaveLength(2);
    expect(xml.split("<SvcLvl>")).toHaveLength(2);
    expect(xml).toContain("<ChrgBr>SLEV</ChrgBr>");
    expect(xml).toContain("<DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>");
  });

  it("names are cut at 70 characters and remittance text at 140", () => {
    const xml = buildPain001(input({ debtor: { name: "D".repeat(100), iban: DEBTOR_IBAN }, payments: [pay({ creditorName: "C".repeat(100), remittance: "R".repeat(300) })] }));
    expect(xml).toContain(`<Nm>${"D".repeat(70)}</Nm>`);
    expect(xml).toContain(`<Cdtr><Nm>${"C".repeat(70)}</Nm></Cdtr>`);
    expect(xml.split(`<Ustrd>${"R".repeat(140)}</Ustrd>`)).toHaveLength(2);
    expect(xml.split("<Ustrd>")).toHaveLength(2);
  });

  it("identifiers are 1 to 35 letters and digits", () => {
    expect(rule(input({ messageId: "M".repeat(35) }))).toBeNull();
    for (const bad of ["", "M".repeat(36), "a-b", "a b", "a/b"]) {
      expect(rule(input({ messageId: bad }))).toBe("ID_INVALID");
      expect(rule(input({ payments: [pay({ endToEndId: bad })] }))).toBe("ID_INVALID");
    }
  });

  it("a duplicate EndToEndId is refused", () => {
    expect(rule(input({ payments: [pay(), pay()] }))).toBe("DUPLICATE_END_TO_END_ID");
  });

  it("markup in a supplier name cannot add an element", () => {
    const xml = buildPain001(input({ payments: [pay({ creditorName: "Evil</Nm><Injected>x</Injected><Nm>&amp; \"q\"", remittance: "<![CDATA[ x ]]>" })] }));
    expect(xml).not.toContain("Injected>x</Injected");
    expect(xml.match(/</g)!.length).toBe(xml.match(/>/g)!.length);
    expect([...xml.matchAll(/<(\/?)([A-Za-z]+)/g)].every((m) => /^[A-Z][A-Za-z]*$/.test(m[2]))).toBe(true);
    expect(xml).not.toContain("<![");
    expect(xml).not.toContain("&amp;");
  });

  it("control characters never reach the file", () => {
    const xml = buildPain001(input({ payments: [pay({ creditorName: "A\u0000B\u0007C\u001fD\u007fE\u0085F\u2028G", remittance: "x\ny\rz\tw" })] }));
    expect(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(xml)).toBe(false);
  });

  it("a name above U+00FF is transliterated or replaced, never written raw", () => {
    const xml = buildPain001(input({ payments: [pay({ creditorName: "Łódź \u20AC 日本 \u{1F600} Ångström" })] }));
    expect(/[^\x20-\x7e]/.test(xml)).toBe(false);
    expect(xml).toContain("<Cdtr><Nm>Lodz Angstrom</Nm></Cdtr>");
  });

  it("every character of the file body is in the allowed set or part of a tag", () => {
    const xml = buildPain001(input({ payments: [pay({ creditorName: "Mü&ller <b> 'x' +1", remittance: "Rg. 12/3 (EU): a-b, c?" })] }));
    const body = xml.replace(/<[^>]*>/g, "");
    expect(/^[a-zA-Z0-9/\-?:().,'+ ]*$/.test(body)).toBe(true);
  });

  it("a name with no allowed character left is refused", () => {
    expect(rule(input({ payments: [pay({ creditorName: "日本\u{1F600}" })] }))).toBe("NAME_EMPTY");
    expect(rule(input({ payments: [pay({ creditorName: "   " })] }))).toBe("NAME_EMPTY");
    expect(rule(input({ debtor: { name: "", iban: DEBTOR_IBAN } }))).toBe("NAME_EMPTY");
  });

  it("an IBAN that does not fit the schema pattern is refused", () => {
    for (const bad of ["", "de89000000000000000001", "DE8", "DE89 0000", "D1890000", "DE89" + "0".repeat(31), "DE89-0000"]) {
      expect(rule(input({ payments: [pay({ creditorIban: bad })] }))).toBe("IBAN_SHAPE");
      expect(rule(input({ debtor: { name: "X", iban: bad } }))).toBe("IBAN_SHAPE");
    }
  });

  it("an empty payment list and a list above 500 are refused", () => {
    expect(rule(input({ payments: [] }))).toBe("NO_PAYMENTS");
    const many = (n: number) => Array.from({ length: n }, (_, i) => pay({ endToEndId: `E${i}` }));
    expect(rule(input({ payments: many(501) }))).toBe("TOO_MANY_PAYMENTS");
    expect(rule(input({ payments: many(500) }))).toBeNull();
  });

  it("refuses bad dates", () => {
    for (const d of ["2026-13-01", "2026-02-30", "26-12-21", "2026-12-21T00:00:00Z", ""]) expect(rule(input({ executionDate: d }))).toBe("DATE_INVALID");
    for (const d of ["2026-12-18T10:00:00", "2026-12-18 10:00:00Z", "2026-12-18T10:00:00.000Z", ""]) expect(rule(input({ createdAt: d }))).toBe("DATE_INVALID");
  });

  it("accounts are written as Id/IBAN and no Othr account id appears", () => {
    const xml = buildPain001(input());
    expect(xml).toContain(`<DbtrAcct><Id><IBAN>${DEBTOR_IBAN}</IBAN></Id></DbtrAcct>`);
    expect(xml).toContain(`<CdtrAcct><Id><IBAN>${CREDITOR_IBAN}</IBAN></Id></CdtrAcct>`);
    expect(xml.split("<Othr>")).toHaveLength(2); // only the debtor agent NOTPROVIDED
    expect(xml).not.toMatch(/<(DbtrAcct|CdtrAcct)><Id><Othr>/);
  });

  it("the same input gives the same bytes", () => {
    expect(buildPain001(input())).toBe(buildPain001(input()));
  });

  it("an error never contains a piece of the input", () => {
    const secret = "ZQSECRETQZ";
    const cases: Pain001Input[] = [
      input({ messageId: secret + "-" }),
      input({ executionDate: secret }),
      input({ createdAt: secret }),
      input({ debtor: { name: "日本", iban: secret } }),
      input({ payments: [pay({ creditorIban: secret })] }),
      input({ payments: [pay({ endToEndId: secret + " x" })] }),
      input({ payments: [pay({ creditorName: "Name" + secret, remittance: secret, amountMinor: 0 })] }),
      input({ payments: [pay({ endToEndId: "DUPX", creditorName: secret }), pay({ endToEndId: "DUPX" })] }),
    ];
    for (const c of cases) {
      try {
        buildPain001(c);
        throw new Error("did not throw");
      } catch (e) {
        expect(e).toBeInstanceOf(Pain001Error);
        const text = String((e as Error).message) + JSON.stringify(e) + String((e as Error).stack?.split("\n")[0]);
        expect(text).not.toContain(secret);
        expect(text).not.toContain(CREDITOR_IBAN);
        expect(text).not.toContain(DEBTOR_IBAN);
        expect(text).not.toContain("DUPX");
      }
    }
  });

  it("the file has no postal address, no BIC and no empty element", () => {
    const xml = buildPain001(input({ payments: [pay({ remittance: " \u00a4 \u00a4 " })] }));
    for (const t of ["PstlAdr", "BIC", "BICFI", "CdtrAgt", "Ustrd", "RmtInf", "Ctry", "AdrLine"]) expect(xml).not.toContain(`<${t}`);
    expect(/<([A-Za-z]+)[^>]*><\/\1>/.test(xml)).toBe(false);
    expect(/<[A-Za-z]+\/>/.test(xml)).toBe(false);
    expect(buildPain001(input())).toContain("<RmtInf><Ustrd>Invoice 1</Ustrd></RmtInf>");
  });
});
