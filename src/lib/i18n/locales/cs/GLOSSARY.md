# Czech glossary

Formal address (vykání). Buttons and actions use the infinitive ("Uložit"). Instructions to the reader use the imperative ("Zadejte"). One term, one meaning: check this table before you add or change a string.

## Documents and records

| English | Czech | Notes |
|---|---|---|
| Requisition | požadavek na nákup | "požadavek" where the context is clear |
| Purchase order, PO | objednávka | "Order" as a column or limit is the same word |
| Recurring order | opakovaná objednávka | |
| Receipt | příjemka | |
| Invoice | faktura | "Přijaté faktury" in the navigation and page title. Elsewhere "faktura": labels and sentences stay short, and the app holds received invoices only |
| Credit note | dobropis | |
| Approval | schválení | |
| Approval rule | schvalovací pravidlo | |
| Budget | rozpočet | |
| Cost center | středisko | |
| Supplier | dodavatel | |
| Payment file | platební soubor | Not "platební příkaz": the app writes a file and sends nothing to the bank |
| Contract | smlouva | |
| RFQ, request for quotation | poptávka | |
| Quote | nabídka | |
| Sourcing | poptávky | navigation and page title |
| Attachment | příloha | |
| Audit log | auditní protokol | |
| Agent token | token agenta | |
| Template (orders, rules) | šablona | |
| Rule set | sada pravidel | |
| Category | kategorie | |

## Money and tax

The English says "tax", so the Czech says "daň". "DPH" appears only where the English says VAT. No "DIČ" for "tax id" and no "DUZP" for "supply date".

| English | Czech |
|---|---|
| Net | bez daně |
| Gross | s daní |
| Tax id, tax number | daňové číslo |
| Supply date | datum dodání |
| Due date (invoice) | datum splatnosti |
| Due (RFQ) | termín |
| Open amount | neuhrazená částka |

## Actions

| English | Czech | Meaning |
|---|---|---|
| Cancel | Zrušit | close a dialog, or cancel an order, requisition, RFQ, payment file. English uses one word too, and each button or question names its object or sits inside its dialog |
| Void | Stornovat | credit note |
| Reject | Zamítnout | approval decision, invoice |
| Withdraw | Stáhnout | own requisition, a quote |
| Revoke | Odvolat | token |
| Release | Uvolnit | an invoice from a payment file |
| Terminate | Ukončit | contract |
| Close | Uzavřít | quoting, a record |
| Undo (payment) | Vrátit zpět záznam platby | removes the record; "vrátit platbu" would read as a refund |
| Reset (a rule) | Vrátit podle šablony | "Obnovit" is only restore and password reset |
| Renew, renewal (contract) | Prodloužit, prodloužení | |
| Payables | závazky | open invoices |
| Commitment | příslib | ordered, not yet received |
| Payment terms | platební podmínky | |
| Delete | Smazat | |
| Remove | Odebrat | a line |
| Submit | Předložit | requisition, invoice again |
| Send | Odeslat | to suppliers, to the bank |
| Receive (goods) | Přijmout | column "Přijato" |
| Accept (work) | Potvrdit převzetí | column "Převzato" |
| Match | Spárovat | |
| Award | Přidělit zakázku | |
| Open (verb) | Otevřít | |

## Status names

Upper case where the English is upper case. A sentence that names a status uses exactly this word.

| English | Czech |
|---|---|
| DRAFT | KONCEPT |
| SUBMITTED | PŘEDLOŽENO |
| APPROVED | SCHVÁLENO |
| REJECTED | ZAMÍTNUTO |
| ORDERED | OBJEDNÁNO |
| OPEN | OTEVŘENO |
| CLOSED | UZAVŘENO |
| CANCELLED | ZRUŠENO |
| VOIDED | STORNOVÁNO |
| PENDING | ČEKÁ |
| MATCHED | SPÁROVÁNO |
| EXCEPTION | NESOULAD |
| SENT | ODESLÁNO |
| AWARDED | PŘIDĚLENO |
| RECEIVED (quote) | DORUČENO |
| WITHDRAWN | STAŽENO |
| UNPAID | NEZAPLACENO |
| PAID | ZAPLACENO |
| SCHEDULED | NAPLÁNOVÁNO |

## Roles

| English | Czech |
|---|---|
| REQUESTER | ŽADATEL |
| MANAGER | VEDOUCÍ |
| FINANCE | FINANCE |
| ADMIN | SPRÁVCE |

## Placeholders

The catalog has no plural rules and cannot inflect a filled value. A count stands after a colon ("Počet řádků: {count}"). A name or a label stands after a colon or after a noun that carries the case ("dodavateli {supplier}").
