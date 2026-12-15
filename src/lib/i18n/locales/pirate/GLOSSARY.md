# Pirate English glossary

Plain-term rule: text that discloses automation (for example the supplier mail line) or states a legal or money fact keeps the plain term, with the pirate word in brackets if used at all. Example: "Prepared by a parrot (an automated assistant) on behalf of {owner}." Money-fact sentences keep invoiced, ordered, received and accepted as written.

One word, one meaning. Check this table before you add or change a string.
The chrome (nav, headers, labels, buttons, cards) is fully pirate. Document nouns (purchase order, invoice) stay recognisable inside sentences and on the PO PDF. A page H1 shows the pirate name plus the English noun in brackets, e.g. "Crow's Nest (Dashboard)"; brackets appear nowhere else (H1s use dedicated `*.page_title` keys where the label is shared; a test enforces this). Nav labels must fit one line at 1440 wide: 18 characters at most.

| English | Pirate | Notes |
|---|---|---|
| Admin (ADMIN) | Cap'n | role; section label "Cap'n's Cabin" |
| Finance (FINANCE) | Quartermaster | |
| Manager (MANAGER) | Bosun | |
| Requester (REQUESTER) | Crewmate | |
| team, company | crew | |
| Dashboard | Crow's Nest | nav and H1 |
| Requisition | Loot Request | chrome; "requisition" stays in sentences |
| New requisition (button) | + Request Loot | |
| Approvals | Cap'n's Aye | nav and H1 |
| Purchase order / PO | Orders Hoisted (nav, H1); "purchase order" in sentences | |
| Analytics | Spyglass | |
| Invoice | Debt Owed (nav, H1, headers); "invoice" in sentences | |
| Recurring | Recurring Tides | |
| Attachments | Parchments | |
| Supplier | Merchant | |
| Cost center | Ship's Quarters | |
| Budget | Treasure Chest | monthly budget card: "This Moon's Chest" |
| Approval rules | Cap'n's Rules | |
| Agent / agent token | Parrot / Parrot Tokens | an agent is the Cap'n's parrot: it repeats orders within limits |
| Auto-approve | Auto-aye | |
| Money in prose | doubloons | amounts, currency codes stay plain |
| Total | Doubloons | column and card label |
| Amount | Sum | |
| Currency | Coin | |
| Status | How she fares | column label |
| Created | Logged | |
| Name | Christened | |
| Description | What it be | |
| Quantity / Qty | Count | |
| Unit price | Price each | |
| Lines | Manifest | |
| Number | Tally number | |
| Kind | Sort o' cargo | |
| Month | Moon | |
| Step | Rung | |
| Email | Raven | label; "raven" is also the verb for sending a PO |
| Password | Secret word | |
| Sign in | Come aboard | |
| Sign out | Abandon ship | |
| Submit | Hoist it | |
| Approve / Reject | Aye / Nay | |
| Add | Heave in | |
| Remove | Heave out | |
| Save | Stow | |
| Create | Chart | |
| Edit | Mend | |
| Rename | Rechristen | |
| Cancel (dialog) | Belay | |
| Cancel (a PO) | Scuttle | status CANCELLED = Scuttled |
| Delete | Overboard | |
| Archive / Archived | Send t' the brig / In the brig | |
| Upload | Haul aboard | |
| View | Peek | |
| Match | Tally it | never translate "three-way match" itself |
| Match exception | Foul winds | status EXCEPTION |
| Connect / Disconnect | Moor / Cast adrift | |
| Select | Pick | |
| Active | Under sail | one meaning everywhere |
| Yes / No | Aye / Nay | |
| Status DRAFT | Scribbled | |
| Status SUBMITTED | Sent aloft | |
| Status APPROVED / REJECTED | Aye / Nay | |
| Status ORDERED | Order hoisted | |
| Status OPEN / CLOSED | Open waters / Anchored | |
| Status CANCELLED | Scuttled | |
| Status PENDING | Becalmed | |
| Status MATCHED | Shipshape | |
| Kind GOODS / SERVICE | Cargo / Crew service | |
| monthly / quarterly / yearly | every moon / every season / every voyage | |
| Work accepted | Work be done, aye | |
| Received goods | Hauled in | |
| Sourcing | Merchant Hunt | nav and H1 |
| RFQ | Call fer Quotes | button "+ Call fer Quotes"; table header "Quote call"; the English acronym RFQ appears only in the H1 of the new-RFQ page |
| Quote | Bid | "Bids" for the plural; "Record quote" = "Log a bid" |
| Quote comparison | Bids side by side | |
| Lowest | Cheapest | |
| Award | Give the plunder | "Give the plunder t' {supplier}"; status AWARDED = Plunder awarded |
| Withdraw quote | Pull the bid | status WITHDRAWN = Bid pulled |
| Contract | Ship's Articles (nav, H1); "contract" in sentences | |
| Contract type MSA / SUPPLY / SERVICE / LICENCE / LEASE / NDA | Master articles / Supply run / Crew service / Letter o' marque / Berth lease / Secret oath | |
| Contract status ACTIVE / EXPIRING / EXPIRED / TERMINATED | Under sail / Nearin' the rocks / Run aground / Cut loose | |
| Activate (contract) | Set sail | |
| Terminate | Cut loose | |
| Renewal / auto-renew | Renewal / renews by itself | |
| Notice period | Warnin' period | days a party must warn afore leavin' port |
| Notice deadline ("Notice by") | Warn by | card "Articles Needin' Attention" |
| Category | Cargo Hold | nav "Cargo Holds"; "category" in sentences |
| Preferred supplier | Favoured merchant | marker "favoured" |
| Spend by category | Hold (column label) | |
| Uncategorised | Unsorted | |
| Spending limit (agent) | Spendin' limit | parrot may spend up to it before the Cap'n must nod |
| Audit log | Ship's Log | nav "Ship's Log", H1 "Ship's Log (Audit log)"; an audit event is an "entry" |
| via agent {label} | via parrot {label} | one parrot, always |
| via API token | via parrot token | |
| Restricted (contract value hidden) | Cap'n's eyes only | |
| Open RFQs (category page) | Open calls fer quotes | |
| Prices entered by agent | Prices entered by parrot | |
| Automated assistant (mail line) | clever parrot | |
