import type { BindingRow } from "./model";

// Paths come from the UBL 2.1 structure as the official examples show it. Rows with the same id add to the same key.
const ALLOWANCE = "[cbc:ChargeIndicator=false|0]";
const CHARGE = "[cbc:ChargeIndicator=true|1]";
// The Schematron compares the scheme id after upper-casing it, so "vat" is the VAT scheme too.
const VAT = "[cac:TaxScheme/cbc:ID~=VAT]";
const NOT_VAT = "[cac:TaxScheme/cbc:ID!~=VAT]";

function ubl(root: "Invoice" | "CreditNote"): BindingRow[] {
  const invoice = root === "Invoice";
  const line = invoice ? "cac:InvoiceLine" : "cac:CreditNoteLine";
  const f = (id: string, group: string, path: string, attr?: string): BindingRow => (attr ? { id, group, path, attr } : { id, group, path });
  return [
    // Document level
    f("BT-1", "ROOT", "cbc:ID"),
    f("BT-2", "ROOT", "cbc:IssueDate"),
    f("BT-3", "ROOT", invoice ? "cbc:InvoiceTypeCode" : "cbc:CreditNoteTypeCode"),
    f("BT-5", "ROOT", "cbc:DocumentCurrencyCode"),
    f("BT-6", "ROOT", "cbc:TaxCurrencyCode"),
    f("BT-7", "ROOT", "cbc:TaxPointDate"),
    f("BT-8", "ROOT", "cac:InvoicePeriod/cbc:DescriptionCode"),
    f("BT-9", "ROOT", invoice ? "cbc:DueDate" : "cac:PaymentMeans/cbc:PaymentDueDate"),
    f("BT-13", "ROOT", "cac:OrderReference/cbc:ID"),
    f("BT-18", "ROOT", "cac:AdditionalDocumentReference[cbc:DocumentTypeCode=130]/cbc:ID"),
    f("BT-21", "ROOT", "cbc:Note"),
    f("BT-24", "ROOT", "cbc:CustomizationID"),
    f("BG-3", "ROOT", "cac:BillingReference"),
    f("BT-25", "BG-3", "cac:InvoiceDocumentReference/cbc:ID"),
    // Seller
    f("BG-4", "ROOT", "cac:AccountingSupplierParty/cac:Party"),
    f("BT-27", "BG-4", "cac:PartyLegalEntity/cbc:RegistrationName"),
    f("BT-28", "BG-4", "cac:PartyName/cbc:Name"),
    f("BT-29", "BG-4", "cac:PartyIdentification/cbc:ID"),
    f("BT-30", "BG-4", "cac:PartyLegalEntity/cbc:CompanyID"),
    f("BT-31", "BG-4", `cac:PartyTaxScheme${VAT}/cbc:CompanyID`),
    f("BT-32", "BG-4", `cac:PartyTaxScheme${NOT_VAT}/cbc:CompanyID`),
    f("BT-34", "BG-4", "cbc:EndpointID"),
    f("BG-5", "BG-4", "cac:PostalAddress"),
    f("BT-40", "BG-5", "cac:Country/cbc:IdentificationCode"),
    // Buyer
    f("BG-7", "ROOT", "cac:AccountingCustomerParty/cac:Party"),
    f("BT-44", "BG-7", "cac:PartyLegalEntity/cbc:RegistrationName"),
    f("BT-45", "BG-7", "cac:PartyName/cbc:Name"),
    f("BT-46", "BG-7", "cac:PartyIdentification/cbc:ID"),
    f("BT-47", "BG-7", "cac:PartyLegalEntity/cbc:CompanyID"),
    f("BT-48", "BG-7", `cac:PartyTaxScheme${VAT}/cbc:CompanyID`),
    f("BT-49", "BG-7", "cbc:EndpointID"),
    f("BG-8", "BG-7", "cac:PostalAddress"),
    f("BT-55", "BG-8", "cac:Country/cbc:IdentificationCode"),
    // Payee
    f("BG-10", "ROOT", "cac:PayeeParty"),
    f("BT-59", "BG-10", "cac:PartyName/cbc:Name"),
    f("BT-60", "BG-10", "cac:PartyIdentification/cbc:ID"),
    f("BT-61", "BG-10", "cac:PartyLegalEntity/cbc:CompanyID"),
    // Seller tax representative
    f("BG-11", "ROOT", "cac:TaxRepresentativeParty"),
    f("BT-62", "BG-11", "cac:PartyName/cbc:Name"),
    f("BT-63", "BG-11", `cac:PartyTaxScheme${VAT}/cbc:CompanyID`),
    f("BG-12", "BG-11", "cac:PostalAddress"),
    f("BT-69", "BG-12", "cac:Country/cbc:IdentificationCode"),
    // Delivery
    f("BG-13", "ROOT", "cac:Delivery"),
    f("BT-71", "BG-13", "cac:DeliveryLocation/cbc:ID"),
    f("BT-72", "BG-13", "cbc:ActualDeliveryDate"),
    f("BG-15", "BG-13", "cac:DeliveryLocation/cac:Address"),
    f("BT-80", "BG-15", "cac:Country/cbc:IdentificationCode"),
    // Invoicing period
    f("BG-14", "ROOT", "cac:InvoicePeriod"),
    f("BT-73", "BG-14", "cbc:StartDate"),
    f("BT-74", "BG-14", "cbc:EndDate"),
    // BT-8 once more, inside its own period: BR-CO-19 reads it there.
    f("BT-8-1", "BG-14", "cbc:DescriptionCode"),
    // Payment instructions
    f("BG-16", "ROOT", "cac:PaymentMeans"),
    f("BT-81", "BG-16", "cbc:PaymentMeansCode"),
    f("BT-87", "BG-16", "cac:CardAccount/cbc:PrimaryAccountNumberID"),
    f("BG-17", "BG-16", "cac:PayeeFinancialAccount"),
    f("BT-84", "BG-17", "cbc:ID"),
    // Document level allowances and charges
    f("BG-20", "ROOT", `cac:AllowanceCharge${ALLOWANCE}`),
    f("BT-92", "BG-20", "cbc:Amount"),
    f("BT-93", "BG-20", "cbc:BaseAmount"),
    f("BT-95", "BG-20", `cac:TaxCategory${VAT}/cbc:ID`),
    f("BT-96", "BG-20", `cac:TaxCategory${VAT}/cbc:Percent`),
    f("BT-97", "BG-20", "cbc:AllowanceChargeReason"),
    f("BT-98", "BG-20", "cbc:AllowanceChargeReasonCode"),
    f("BG-21", "ROOT", `cac:AllowanceCharge${CHARGE}`),
    f("BT-99", "BG-21", "cbc:Amount"),
    f("BT-100", "BG-21", "cbc:BaseAmount"),
    f("BT-102", "BG-21", `cac:TaxCategory${VAT}/cbc:ID`),
    f("BT-103", "BG-21", `cac:TaxCategory${VAT}/cbc:Percent`),
    f("BT-104", "BG-21", "cbc:AllowanceChargeReason"),
    f("BT-105", "BG-21", "cbc:AllowanceChargeReasonCode"),
    // Totals (BG-22 has no group of its own: the fields sit at the root, for both syntaxes)
    f("BT-106", "ROOT", "cac:LegalMonetaryTotal/cbc:LineExtensionAmount"),
    f("BT-107", "ROOT", "cac:LegalMonetaryTotal/cbc:AllowanceTotalAmount"),
    f("BT-108", "ROOT", "cac:LegalMonetaryTotal/cbc:ChargeTotalAmount"),
    f("BT-109", "ROOT", "cac:LegalMonetaryTotal/cbc:TaxExclusiveAmount"),
    f("BT-110", "ROOT", "cac:TaxTotal[cbc:TaxAmount/@currencyID=$BT-5]/cbc:TaxAmount"),
    f("BT-111", "ROOT", "cac:TaxTotal[cbc:TaxAmount/@currencyID=$BT-6]/cbc:TaxAmount"),
    f("BT-112", "ROOT", "cac:LegalMonetaryTotal/cbc:TaxInclusiveAmount"),
    f("BT-113", "ROOT", "cac:LegalMonetaryTotal/cbc:PrepaidAmount"),
    f("BT-114", "ROOT", "cac:LegalMonetaryTotal/cbc:PayableRoundingAmount"),
    f("BT-115", "ROOT", "cac:LegalMonetaryTotal/cbc:PayableAmount"),
    // VAT breakdown
    f("BG-23", "ROOT", "cac:TaxTotal/cac:TaxSubtotal"),
    f("BT-116", "BG-23", "cbc:TaxableAmount"),
    f("BT-117", "BG-23", "cbc:TaxAmount"),
    f("BT-118", "BG-23", `cac:TaxCategory${VAT}/cbc:ID`),
    f("BT-119", "BG-23", `cac:TaxCategory${VAT}/cbc:Percent`),
    f("BT-120", "BG-23", `cac:TaxCategory${VAT}/cbc:TaxExemptionReason`),
    f("BT-121", "BG-23", `cac:TaxCategory${VAT}/cbc:TaxExemptionReasonCode`),
    // Supporting documents
    // BG-24 is every additional document reference, as the Schematron context is (BR-52): a reference with type 130 is also BT-18.
    f("BG-24", "ROOT", "cac:AdditionalDocumentReference"),
    f("BT-122", "BG-24", "cbc:ID"),
    f("BT-123", "BG-24", "cbc:DocumentDescription"),
    f("BT-124", "BG-24", "cac:Attachment/cac:ExternalReference/cbc:URI"),
    f("BT-125", "BG-24", "cac:Attachment/cbc:EmbeddedDocumentBinaryObject"),
    // Lines
    f("BG-25", "ROOT", line),
    f("BT-126", "BG-25", "cbc:ID"),
    f("BT-129", "BG-25", invoice ? "cbc:InvoicedQuantity" : "cbc:CreditedQuantity"),
    f("BT-130", "BG-25", invoice ? "cbc:InvoicedQuantity" : "cbc:CreditedQuantity", "unitCode"),
    f("BT-128", "BG-25", "cac:DocumentReference[cbc:DocumentTypeCode=130]/cbc:ID"),
    f("BT-131", "BG-25", "cbc:LineExtensionAmount"),
    f("BT-146", "BG-25", "cac:Price/cbc:PriceAmount"),
    f("BT-147", "BG-25", "cac:Price/cac:AllowanceCharge/cbc:Amount"),
    f("BT-148", "BG-25", "cac:Price/cac:AllowanceCharge/cbc:BaseAmount"),
    f("BT-149", "BG-25", "cac:Price/cbc:BaseQuantity"),
    f("BT-150", "BG-25", "cac:Price/cbc:BaseQuantity", "unitCode"),
    f("BT-151", "BG-25", `cac:Item/cac:ClassifiedTaxCategory${VAT}/cbc:ID`),
    f("BT-152", "BG-25", `cac:Item/cac:ClassifiedTaxCategory${VAT}/cbc:Percent`),
    f("BT-153", "BG-25", "cac:Item/cbc:Name"),
    f("BT-154", "BG-25", "cac:Item/cbc:Description"),
    f("BT-157", "BG-25", "cac:Item/cac:StandardItemIdentification/cbc:ID"),
    f("BT-158", "BG-25", "cac:Item/cac:CommodityClassification/cbc:ItemClassificationCode"),
    f("BT-159", "BG-25", "cac:Item/cac:OriginCountry/cbc:IdentificationCode"),
    f("BG-26", "BG-25", "cac:InvoicePeriod"),
    f("BT-134", "BG-26", "cbc:StartDate"),
    f("BT-135", "BG-26", "cbc:EndDate"),
    f("BG-27", "BG-25", `cac:AllowanceCharge${ALLOWANCE}`),
    f("BT-136", "BG-27", "cbc:Amount"),
    f("BT-137", "BG-27", "cbc:BaseAmount"),
    f("BT-139", "BG-27", "cbc:AllowanceChargeReason"),
    f("BT-140", "BG-27", "cbc:AllowanceChargeReasonCode"),
    f("BG-28", "BG-25", `cac:AllowanceCharge${CHARGE}`),
    f("BT-141", "BG-28", "cbc:Amount"),
    f("BT-142", "BG-28", "cbc:BaseAmount"),
    f("BT-144", "BG-28", "cbc:AllowanceChargeReason"),
    f("BT-145", "BG-28", "cbc:AllowanceChargeReasonCode"),
    f("BG-32", "BG-25", "cac:Item/cac:AdditionalItemProperty"),
    f("BT-160", "BG-32", "cbc:Name"),
    f("BT-161", "BG-32", "cbc:Value"),
    // Every tax category, whatever its scheme, with the scheme id as written (rules whose context has no VAT filter,
    // such as BR-CL-17, BR-CL-18 and the counts of BR-S-01, read these; a rule upper-cases and trims the scheme itself).
    f("TAX-CATEGORY", "BG-20", "cac:TaxCategory"),
    f("TAX-CATEGORY", "BG-21", "cac:TaxCategory"),
    f("TAX-CATEGORY", "BG-23", "cac:TaxCategory"),
    f("TAX-CATEGORY", "BG-25", "cac:Item/cac:ClassifiedTaxCategory"),
    f("TAX-CATEGORY", "BG-27", "cac:TaxCategory"),
    f("TAX-CATEGORY", "BG-28", "cac:TaxCategory"),
    f("CODE", "TAX-CATEGORY", "cbc:ID"),
    f("RATE", "TAX-CATEGORY", "cbc:Percent"),
    f("SCHEME", "TAX-CATEGORY", "cac:TaxScheme/cbc:ID"),
    f("EXEMPTION-REASON", "TAX-CATEGORY", "cbc:TaxExemptionReason"),
    f("EXEMPTION-REASON-CODE", "TAX-CATEGORY", "cbc:TaxExemptionReasonCode"),
    // Every TaxTotal with its own amount and its subtotal amounts, whatever the currency (BR-CO-14).
    f("TAX-TOTAL", "ROOT", "cac:TaxTotal"),
    f("AMOUNT", "TAX-TOTAL", "cbc:TaxAmount"),
    f("TAX-SUBTOTAL", "TAX-TOTAL", "cac:TaxSubtotal"),
    f("AMOUNT", "TAX-SUBTOTAL", "cbc:TaxAmount"),
  ];
}

export const UBL_TABLE: BindingRow[] = ubl("Invoice");
export const UBL_CREDIT_NOTE_TABLE: BindingRow[] = ubl("CreditNote");
