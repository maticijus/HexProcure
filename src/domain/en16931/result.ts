export const ARTEFACT = "1.3.17";

export interface En16931Failed {
  id: string;
  level: "fatal" | "warning";
  sentence: string;
  count: number;
  /** At most 20 positions, sorted. */
  lines?: number[];
}

export interface En16931Result {
  artefact: typeof ARTEFACT;
  syntax: "UBL" | "CII";
  rulesRun: number;
  /** Sorted by id. */
  failed: En16931Failed[];
  structure: { foreignNamespaceElements: number; unreadElements: number; unreadSamples: string[] };
}
