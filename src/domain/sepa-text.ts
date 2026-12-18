/** Text for SEPA files: the character set of EPC132-08 (2025 Version 1.0) section 1.4. */

// Letters that NFD leaves whole.
const WHOLE: Record<string, string> = {
  "ß": "ss", "Æ": "AE", "æ": "ae", "Ø": "O", "ø": "o", "Ł": "L", "ł": "l", "Đ": "D", "đ": "d",
};

export function sepaText(input: string, maxLength: number): string {
  return input
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[ßÆæØøŁłĐđ]/g, (c) => WHOLE[c])
    .replace(/[^a-zA-Z0-9/\-?:().,'+ ]/g, " ")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, maxLength)
    .trim();
}

/** sepaText, then escape. A second layer: none of & < > is in the allowed set. */
export function xmlText(input: string, maxLength: number): string {
  return sepaText(input, maxLength).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function sepaId(input: string): string {
  if (!/^[A-Za-z0-9]{1,35}$/.test(input)) throw new Error("Identifier must be 1 to 35 letters and digits");
  return input;
}
