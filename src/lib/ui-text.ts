import { enumLabel, hasEnumLabel } from "@/lib/i18n";

export function qboStatusLabel(status: string): string {
  if (hasEnumLabel("qboStatus", status)) return enumLabel("qboStatus", status);
  const words = status.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function sumLinesMinor(lines: { quantity: number; unitPriceMinor: number }[]): number {
  return lines.reduce((sum, l) => sum + l.quantity * l.unitPriceMinor, 0);
}
