export interface RequisitionInput {
  supplierId: string;
  costCenterId: string;
  currency: string;
  /** Undefined when the request did not carry the key: a create stores null, an edit keeps the stored value. */
  clientReference?: string | null;
  lines: { description: string; quantity: number; unitPriceMinor: number; kind: "GOODS" | "SERVICE"; categoryId: string | null }[];
}
