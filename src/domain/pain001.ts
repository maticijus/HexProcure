import { sepaId, xmlText } from "./sepa-text";

/**
 * Writes an ISO 20022 pain.001.001.09 credit transfer file. Rules read from
 * EPC132-08 (2025 Version 1.0), section 2.1. Reads no clock and no environment.
 */

export interface Pain001Input {
  messageId: string;
  /** YYYY-MM-DDThh:mm:ssZ */
  createdAt: string;
  /** YYYY-MM-DD */
  executionDate: string;
  debtor: { name: string; iban: string };
  payments: {
    endToEndId: string;
    /** Integer minor units, 1 to 99,999,999,999. */
    amountMinor: number;
    creditorName: string;
    creditorIban: string;
    remittance: string;
  }[];
}

const MESSAGES = {
  NO_PAYMENTS: "The file needs at least one payment.",
  TOO_MANY_PAYMENTS: "A file holds at most 500 payments.",
  AMOUNT_OUT_OF_RANGE: "An amount must be a whole number of cents from 1 to 99999999999.",
  NAME_EMPTY: "A name has no allowed character left.",
  IBAN_SHAPE: "An IBAN does not fit the schema pattern.",
  ID_INVALID: "An identifier must be 1 to 35 letters and digits.",
  DATE_INVALID: "A date or time is not in the required form.",
  DUPLICATE_END_TO_END_ID: "Two payments share an end-to-end identifier.",
} as const;

export type Pain001Rule = keyof typeof MESSAGES;

export class Pain001Error extends Error {
  constructor(readonly rule: Pain001Rule) {
    super(MESSAGES[rule]);
    this.name = "Pain001Error";
  }
}

const MAX_PAYMENTS = 500;
const MAX_MINOR = 99_999_999_999;
const IBAN_SHAPE = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$/;

/** The only writer of tags. Content is already escaped or validated by the caller. */
function el(name: string, content: string, attrs = ""): string {
  if (content === "") throw new Error("empty element");
  return `<${name}${attrs}>${content}</${name}>`;
}

function id(value: string): string {
  try {
    return sepaId(value);
  } catch {
    throw new Pain001Error("ID_INVALID");
  }
}

function name(value: string): string {
  const t = xmlText(value, 70);
  if (t === "") throw new Pain001Error("NAME_EMPTY");
  return t;
}

function iban(value: string): string {
  if (!IBAN_SHAPE.test(value)) throw new Pain001Error("IBAN_SHAPE");
  return value;
}

/** Minor units as text with two decimals, by string padding. */
function minorText(minor: number): string {
  const s = String(minor).padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

function amount(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 1 || minor > MAX_MINOR) throw new Pain001Error("AMOUNT_OUT_OF_RANGE");
  return minorText(minor);
}

function date(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m || new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) !== value) throw new Pain001Error("DATE_INVALID");
  return value;
}

function dateTime(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) throw new Pain001Error("DATE_INVALID");
  date(value.slice(0, 10));
  if (+value.slice(11, 13) > 23 || +value.slice(14, 16) > 59 || +value.slice(17, 19) > 59) throw new Pain001Error("DATE_INVALID");
  return value;
}

export function buildPain001(input: Pain001Input): string {
  const { payments } = input;
  if (payments.length === 0) throw new Pain001Error("NO_PAYMENTS");
  if (payments.length > MAX_PAYMENTS) throw new Pain001Error("TOO_MANY_PAYMENTS");

  const msgId = id(input.messageId);
  const created = dateTime(input.createdAt);
  const executes = date(input.executionDate);
  const debtorName = name(input.debtor.name);
  const debtorIban = iban(input.debtor.iban);

  const seen = new Set<string>();
  let sum = 0;
  const txs = payments.map((p) => {
    const e2e = id(p.endToEndId);
    const amt = amount(p.amountMinor);
    const cdtrName = name(p.creditorName);
    const cdtrIban = iban(p.creditorIban);
    if (seen.has(e2e)) throw new Pain001Error("DUPLICATE_END_TO_END_ID");
    seen.add(e2e);
    sum += p.amountMinor;
    const remit = xmlText(p.remittance, 140);
    return el(
      "CdtTrfTxInf",
      el("PmtId", el("EndToEndId", e2e)) +
        el("Amt", el("InstdAmt", amt, ' Ccy="EUR"')) +
        el("Cdtr", el("Nm", cdtrName)) +
        el("CdtrAcct", el("Id", el("IBAN", cdtrIban))) +
        (remit === "" ? "" : el("RmtInf", el("Ustrd", remit))),
    );
  });

  const count = String(payments.length);
  const ctrl = minorText(sum);
  const grpHdr = el("GrpHdr", el("MsgId", msgId) + el("CreDtTm", created) + el("NbOfTxs", count) + el("CtrlSum", ctrl) + el("InitgPty", el("Nm", debtorName)));
  const pmtInf = el(
    "PmtInf",
    el("PmtInfId", msgId) +
      el("PmtMtd", "TRF") +
      el("NbOfTxs", count) +
      el("CtrlSum", ctrl) +
      el("PmtTpInf", el("SvcLvl", el("Cd", "SEPA"))) +
      el("ReqdExctnDt", el("Dt", executes)) +
      el("Dbtr", el("Nm", debtorName)) +
      el("DbtrAcct", el("Id", el("IBAN", debtorIban))) +
      el("DbtrAgt", el("FinInstnId", el("Othr", el("Id", "NOTPROVIDED")))) +
      el("ChrgBr", "SLEV") +
      txs.join(""),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>${el("Document", el("CstmrCdtTrfInitn", grpHdr + pmtInf), ' xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09"')}`;
}
