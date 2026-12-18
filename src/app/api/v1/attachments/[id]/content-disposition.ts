const controls = /[\u0000-\u001f\u007f-\u009f]/g;
// encodeURIComponent leaves these bare, but RFC 5987 does not list them as attr-char.
const escape = (char: string) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`;

/** RFC 6266: an ASCII name for old clients and the real one as UTF-8. A header refuses characters above U+00FF. */
export function attachmentDisposition(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/gu, "_");
  const encoded = encodeURIComponent(filename.replace(controls, "_")).replace(/['()*]/g, escape);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
