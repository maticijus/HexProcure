import type { BindingRow } from "./model";

// Paths come from the CII D16B structure as the official examples show it. Rows with the same id add to the same key.
const TX = "rsm:SupplyChainTradeTransaction";
const AG = `${TX}/ram:ApplicableHeaderTradeAgreement`;
const DL = `${TX}/ram:ApplicableHeaderTradeDelivery`;
const ST = `${TX}/ram:ApplicableHeaderTradeSettlement`;
const SUM = `${ST}/ram:SpecifiedTradeSettlementHeaderMonetarySummation`;
const LINE_ST = "ram:SpecifiedLineTradeSettlement";
const ALLOWANCE = "[ram:ChargeIndicator/udt:Indicator=false|0]";
const CHARGE = "[ram:ChargeIndicator/udt:Indicator=true|1]";
const VAT_ID = "ram:SpecifiedTaxRegistration/ram:ID[@schemeID=VA]";
const OTHER_ID = "ram:SpecifiedTaxRegistration/ram:ID[@schemeID=FC]";
// The Schematron compares the tax type code after upper-casing it.
const VAT = "[ram:TypeCode~=VAT]";
// The VAT only fields of a breakdown: the breakdown itself is every header ApplicableTradeTax (BR-45 to BR-48).
const SELF_VAT = `.${VAT}`;

const f = (id: string, group: string, path: string, attr?: string): BindingRow => (attr ? { id, group, path, attr } : { id, group, path });

export const CII_TABLE: BindingRow[] = [
  // Document level
  f("BT-24", "ROOT", "rsm:ExchangedDocumentContext/ram:GuidelineSpecifiedDocumentContextParameter/ram:ID"),
  f("BT-1", "ROOT", "rsm:ExchangedDocument/ram:ID"),
  f("BT-2", "ROOT", "rsm:ExchangedDocument/ram:IssueDateTime/udt:DateTimeString"),
  f("BT-3", "ROOT", "rsm:ExchangedDocument/ram:TypeCode"),
  f("BT-21", "ROOT", "rsm:ExchangedDocument/ram:IncludedNote/ram:SubjectCode"),
  f("BT-5", "ROOT", `${ST}/ram:InvoiceCurrencyCode`),
  f("BT-6", "ROOT", `${ST}/ram:TaxCurrencyCode`),
  f("BT-7", "ROOT", `${ST}/ram:ApplicableTradeTax/ram:TaxPointDate/udt:DateString`),
  f("BT-8", "ROOT", `${ST}/ram:ApplicableTradeTax/ram:DueDateTypeCode`),
  f("BT-9", "ROOT", `${ST}/ram:SpecifiedTradePaymentTerms/ram:DueDateDateTime/udt:DateTimeString`),
  f("BT-13", "ROOT", `${AG}/ram:BuyerOrderReferencedDocument/ram:IssuerAssignedID`),
  f("BT-18", "ROOT", `${AG}/ram:AdditionalReferencedDocument[ram:TypeCode=130]/ram:IssuerAssignedID`),
  f("BG-3", "ROOT", `${ST}/ram:InvoiceReferencedDocument`),
  f("BT-25", "BG-3", "ram:IssuerAssignedID"),
  // Seller
  f("BG-4", "ROOT", `${AG}/ram:SellerTradeParty`),
  f("BT-27", "BG-4", "ram:Name"),
  f("BT-28", "BG-4", "ram:SpecifiedLegalOrganization/ram:TradingBusinessName"),
  f("BT-29", "BG-4", "ram:ID"),
  f("BT-29", "BG-4", "ram:GlobalID"),
  f("BT-30", "BG-4", "ram:SpecifiedLegalOrganization/ram:ID"),
  f("BT-31", "BG-4", VAT_ID),
  f("BT-32", "BG-4", OTHER_ID),
  f("BT-34", "BG-4", "ram:URIUniversalCommunication/ram:URIID"),
  f("BG-5", "BG-4", "ram:PostalTradeAddress"),
  f("BT-40", "BG-5", "ram:CountryID"),
  // Buyer
  f("BG-7", "ROOT", `${AG}/ram:BuyerTradeParty`),
  f("BT-44", "BG-7", "ram:Name"),
  f("BT-45", "BG-7", "ram:SpecifiedLegalOrganization/ram:TradingBusinessName"),
  f("BT-46", "BG-7", "ram:ID"),
  f("BT-46", "BG-7", "ram:GlobalID"),
  f("BT-47", "BG-7", "ram:SpecifiedLegalOrganization/ram:ID"),
  f("BT-48", "BG-7", VAT_ID),
  f("BT-49", "BG-7", "ram:URIUniversalCommunication/ram:URIID"),
  f("BG-8", "BG-7", "ram:PostalTradeAddress"),
  f("BT-55", "BG-8", "ram:CountryID"),
  // Payee
  f("BG-10", "ROOT", `${ST}/ram:PayeeTradeParty`),
  f("BT-59", "BG-10", "ram:Name"),
  f("BT-60", "BG-10", "ram:ID"),
  f("BT-60", "BG-10", "ram:GlobalID"),
  f("BT-61", "BG-10", "ram:SpecifiedLegalOrganization/ram:ID"),
  // Seller tax representative
  f("BG-11", "ROOT", `${AG}/ram:SellerTaxRepresentativeTradeParty`),
  f("BT-62", "BG-11", "ram:Name"),
  f("BT-63", "BG-11", VAT_ID),
  f("BG-12", "BG-11", "ram:PostalTradeAddress"),
  f("BT-69", "BG-12", "ram:CountryID"),
  // Delivery
  f("BG-13", "ROOT", DL),
  f("BT-71", "BG-13", "ram:ShipToTradeParty/ram:ID"),
  f("BT-71", "BG-13", "ram:ShipToTradeParty/ram:GlobalID"),
  f("BT-72", "BG-13", "ram:ActualDeliverySupplyChainEvent/ram:OccurrenceDateTime/udt:DateTimeString"),
  f("BG-15", "BG-13", "ram:ShipToTradeParty/ram:PostalTradeAddress"),
  f("BT-80", "BG-15", "ram:CountryID"),
  // Invoicing period
  f("BG-14", "ROOT", `${ST}/ram:BillingSpecifiedPeriod`),
  f("BT-73", "BG-14", "ram:StartDateTime/udt:DateTimeString"),
  f("BT-74", "BG-14", "ram:EndDateTime/udt:DateTimeString"),
  // Payment instructions
  f("BG-16", "ROOT", `${ST}/ram:SpecifiedTradeSettlementPaymentMeans`),
  f("BT-81", "BG-16", "ram:TypeCode"),
  f("BT-87", "BG-16", "ram:ApplicableTradeSettlementFinancialCard/ram:ID"),
  f("BG-17", "BG-16", "ram:PayeePartyCreditorFinancialAccount"),
  f("BT-84", "BG-17", "ram:IBANID"),
  f("BT-84", "BG-17", "ram:ProprietaryID"),
  // Document level allowances and charges
  f("BG-20", "ROOT", `${ST}/ram:SpecifiedTradeAllowanceCharge${ALLOWANCE}`),
  f("BT-92", "BG-20", "ram:ActualAmount"),
  f("BT-93", "BG-20", "ram:BasisAmount"),
  f("BT-95", "BG-20", `ram:CategoryTradeTax${VAT}/ram:CategoryCode`),
  f("BT-96", "BG-20", `ram:CategoryTradeTax${VAT}/ram:RateApplicablePercent`),
  f("BT-97", "BG-20", "ram:Reason"),
  f("BT-98", "BG-20", "ram:ReasonCode"),
  f("BG-21", "ROOT", `${ST}/ram:SpecifiedTradeAllowanceCharge${CHARGE}`),
  f("BT-99", "BG-21", "ram:ActualAmount"),
  f("BT-100", "BG-21", "ram:BasisAmount"),
  f("BT-102", "BG-21", `ram:CategoryTradeTax${VAT}/ram:CategoryCode`),
  f("BT-103", "BG-21", `ram:CategoryTradeTax${VAT}/ram:RateApplicablePercent`),
  f("BT-104", "BG-21", "ram:Reason"),
  f("BT-105", "BG-21", "ram:ReasonCode"),
  // Totals (BG-22 has no group of its own: the fields sit at the root, for both syntaxes)
  f("BT-106", "ROOT", `${SUM}/ram:LineTotalAmount`),
  f("BT-107", "ROOT", `${SUM}/ram:AllowanceTotalAmount`),
  f("BT-108", "ROOT", `${SUM}/ram:ChargeTotalAmount`),
  f("BT-109", "ROOT", `${SUM}/ram:TaxBasisTotalAmount`),
  f("BT-110", "ROOT", `${SUM}/ram:TaxTotalAmount[@currencyID=$BT-5]`),
  f("BT-111", "ROOT", `${SUM}/ram:TaxTotalAmount[@currencyID=$BT-6]`),
  // Every tax total amount, whatever its currency: the BR-CL-03 context (BT-110 and BT-111 keep only the two that match BT-5 and BT-6).
  f("BT-110-1", "ROOT", `${SUM}/ram:TaxTotalAmount`),
  f("BT-112", "ROOT", `${SUM}/ram:GrandTotalAmount`),
  f("BT-113", "ROOT", `${SUM}/ram:TotalPrepaidAmount`),
  f("BT-114", "ROOT", `${SUM}/ram:RoundingAmount`),
  f("BT-115", "ROOT", `${SUM}/ram:DuePayableAmount`),
  // VAT breakdown
  f("BG-23", "ROOT", `${ST}/ram:ApplicableTradeTax`),
  f("BT-116", "BG-23", "ram:BasisAmount"),
  f("BT-117", "BG-23", "ram:CalculatedAmount"),
  f("BT-118", "BG-23", `${SELF_VAT}/ram:CategoryCode`),
  f("BT-119", "BG-23", `${SELF_VAT}/ram:RateApplicablePercent`),
  f("BT-120", "BG-23", `${SELF_VAT}/ram:ExemptionReason`),
  f("BT-121", "BG-23", `${SELF_VAT}/ram:ExemptionReasonCode`),
  // Supporting documents
  // BG-24 is every additional referenced document, as the Schematron context is (BR-52): a reference with type 130 is also BT-18.
  f("BG-24", "ROOT", `${AG}/ram:AdditionalReferencedDocument`),
  f("BT-122", "BG-24", "ram:IssuerAssignedID"),
  f("BT-123", "BG-24", "ram:Name"),
  f("BT-124", "BG-24", "ram:URIID"),
  f("BT-125", "BG-24", "ram:AttachmentBinaryObject"),
  // The reference type code of every header document: the BR-CL-07 context (no official file has one).
  f("BT-122-1", "BG-24", "ram:ReferenceTypeCode"),
  // Lines
  f("BG-25", "ROOT", `${TX}/ram:IncludedSupplyChainTradeLineItem`),
  f("BT-126", "BG-25", "ram:AssociatedDocumentLineDocument/ram:LineID"),
  f("BT-129", "BG-25", "ram:SpecifiedLineTradeDelivery/ram:BilledQuantity"),
  f("BT-130", "BG-25", "ram:SpecifiedLineTradeDelivery/ram:BilledQuantity", "unitCode"),
  f("BT-128", "BG-25", `${LINE_ST}/ram:AdditionalReferencedDocument[ram:TypeCode=130]/ram:IssuerAssignedID`),
  f("BT-128-1", "BG-25", `${LINE_ST}/ram:AdditionalReferencedDocument[ram:TypeCode=130]/ram:ReferenceTypeCode`),
  f("BT-131", "BG-25", `${LINE_ST}/ram:SpecifiedTradeSettlementLineMonetarySummation/ram:LineTotalAmount`),
  f("BT-146", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:ChargeAmount"),
  f("BT-147", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:AppliedTradeAllowanceCharge/ram:ActualAmount"),
  f("BT-148", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:ChargeAmount"),
  f("BT-149", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:BasisQuantity"),
  f("BT-150", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:BasisQuantity", "unitCode"),
  // The gross price base quantity unit code is in the BR-CL-23 context too; it follows the net one under the same key.
  f("BT-150", "BG-25", "ram:SpecifiedLineTradeAgreement/ram:GrossPriceProductTradePrice/ram:BasisQuantity", "unitCode"),
  f("BT-151", "BG-25", `${LINE_ST}/ram:ApplicableTradeTax${VAT}/ram:CategoryCode`),
  f("BT-152", "BG-25", `${LINE_ST}/ram:ApplicableTradeTax${VAT}/ram:RateApplicablePercent`),
  f("BT-153", "BG-25", "ram:SpecifiedTradeProduct/ram:Name"),
  f("BT-154", "BG-25", "ram:SpecifiedTradeProduct/ram:Description"),
  f("BT-157", "BG-25", "ram:SpecifiedTradeProduct/ram:GlobalID"),
  f("BT-158", "BG-25", "ram:SpecifiedTradeProduct/ram:DesignatedProductClassification/ram:ClassCode"),
  f("BT-159", "BG-25", "ram:SpecifiedTradeProduct/ram:OriginTradeCountry/ram:ID"),
  f("BG-26", "BG-25", `${LINE_ST}/ram:BillingSpecifiedPeriod`),
  f("BT-134", "BG-26", "ram:StartDateTime/udt:DateTimeString"),
  f("BT-135", "BG-26", "ram:EndDateTime/udt:DateTimeString"),
  f("BG-27", "BG-25", `${LINE_ST}/ram:SpecifiedTradeAllowanceCharge${ALLOWANCE}`),
  f("BT-136", "BG-27", "ram:ActualAmount"),
  f("BT-137", "BG-27", "ram:BasisAmount"),
  f("BT-139", "BG-27", "ram:Reason"),
  f("BT-140", "BG-27", "ram:ReasonCode"),
  f("BG-28", "BG-25", `${LINE_ST}/ram:SpecifiedTradeAllowanceCharge${CHARGE}`),
  f("BT-141", "BG-28", "ram:ActualAmount"),
  f("BT-142", "BG-28", "ram:BasisAmount"),
  f("BT-144", "BG-28", "ram:Reason"),
  f("BT-145", "BG-28", "ram:ReasonCode"),
  f("BG-32", "BG-25", "ram:SpecifiedTradeProduct/ram:ApplicableProductCharacteristic"),
  f("BT-160", "BG-32", "ram:Description"),
  f("BT-161", "BG-32", "ram:Value"),
  // Every line level additional referenced document is a BG-24 of its line (the BR-52 context is all of them).
  f("BG-24", "BG-25", `${LINE_ST}/ram:AdditionalReferencedDocument`),
  // Every tax category, whatever its type code, with the type code as written (rules whose context has no VAT filter,
  // such as BR-CL-17, BR-CL-18 and the counts of BR-S-01, read these; a rule upper-cases and trims the code itself).
  f("TAX-CATEGORY", "BG-20", "ram:CategoryTradeTax"),
  f("TAX-CATEGORY", "BG-21", "ram:CategoryTradeTax"),
  f("TAX-CATEGORY", "BG-23", "."),
  f("TAX-CATEGORY", "BG-25", `${LINE_ST}/ram:ApplicableTradeTax`),
  f("TAX-CATEGORY", "BG-27", "ram:CategoryTradeTax"),
  f("TAX-CATEGORY", "BG-28", "ram:CategoryTradeTax"),
  f("CODE", "TAX-CATEGORY", "ram:CategoryCode"),
  f("RATE", "TAX-CATEGORY", "ram:RateApplicablePercent"),
  f("SCHEME", "TAX-CATEGORY", "ram:TypeCode"),
  f("EXEMPTION-REASON", "TAX-CATEGORY", "ram:ExemptionReason"),
  f("EXEMPTION-REASON-CODE", "TAX-CATEGORY", "ram:ExemptionReasonCode"),
];
