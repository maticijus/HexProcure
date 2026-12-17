/** A credit note can leave a group below zero; its bar is then empty. */
export function barWidthPercent(totalMinor: number, maxMinor: number): number {
  return totalMinor <= 0 ? 0 : Math.min((totalMinor / maxMinor) * 100, 100);
}
