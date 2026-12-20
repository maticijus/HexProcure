<p align="center"><img src="docs/assets/banner.jpg" alt="HexProcure banner: a hexagon mark and the line Open-source procure-to-pay for small business, beside a cartoon of three colleagues in an office with parcels"></p>

# HexProcure

Open-core procure-to-pay for small and mid-sized businesses: RFQ quote comparison, requisitions, rule-based approvals, purchase orders, goods receipt and invoice matching, with budget control, ERP/AP integrations and AI-assisted invoice intake. The core is Apache-2.0, `ee/` is under the HexProcure Commercial Licence, and nothing is gated yet (see [Editions](#editions)).

**Website:** [hexenkraft.cz/hexprocure.html](https://hexenkraft.cz/hexprocure.html), with screenshots and the short version of this page.

**Demo:** [3:25 walkthrough on YouTube](https://youtu.be/84E99d2E-c0) ([download](https://github.com/maticijus/hexprocure/releases/tag/demo-2026-12-08)). Also in [Pirate English](https://youtu.be/w3DTe2ZTqLc), the same app in another locale pack.

**Status:** v0.3.0, an early release. The procure-to-pay loop for indirect spend (goods and services a business buys to run itself, not production inventory) works end to end in the API and the UI. See [Known gaps](#known-gaps) before deploying. Changes are tracked in the [CHANGELOG](CHANGELOG.md).

## Why

Small teams manage purchasing over email and spreadsheets: no approval control, no PO trail, invoice mismatches discovered at month-end. Enterprise suites cost thousands per month and take weeks to implement. HexProcure covers the core procure-to-pay loop and runs on your own server.

## Functionality

### Procure-to-pay workflow

The core loop walks a purchase through five stages, each enforced by domain logic:

1. **Requisition**: any user creates a request with line items (description, quantity, unit price, optional [category](#categories)) against a supplier and cost center.
2. **Approval**: submitting resolves an approval chain from configured amount-band rules (see below) and creates one approval task per step. Approvers see only tasks matching their role; admins can act on any step.
3. **Purchase order**: once every step approves, ordering generates a PO with lines mirrored from the requisition. This is where the budget guard runs.
4. **Goods receipt**: receipts are recorded per PO line; cumulative received quantity can never exceed ordered quantity. A fully-received PO closes automatically.
5. **Invoice matching**: invoices are matched against the PO and receipts (details below). Goods lines are 3-way (PO, receipt, invoice); service lines are 2-way (PO and invoice, plus an accepted-amount check). Only `MATCHED` invoices can be approved. FINANCE and ADMIN enter invoices. Approval needs a signed-in session, and for order invoices and credit notes the FINANCE or ADMIN role. An invoice [without a purchase order](#invoices-without-a-purchase-order) goes through approval steps instead.

Every state change appends an immutable audit event (`who`, `what`, `when`, payload).

### Sourcing

When a purchase is worth comparing, open an RFQ (request for quotation) instead of a requisition. Pick the lines and two or three suppliers, send it, then enter the prices each supplier gives you. The RFQ page lays the quotes side by side: suppliers as columns, lines as rows, a totals row, and the lowest total and lowest line prices marked in text as well as colour. Incomplete, withdrawn and expired quotes stay visible but are never marked best. Awarding a complete quote creates a draft requisition for the RFQ creator with the winning supplier and prices, and from there approval, budget and PO work as before. Buyers (MANAGER, FINANCE, ADMIN) send, quote and award; anyone can draft an RFQ. There is no supplier portal, no auction and no scoring model. Sending emails the address stored on each supplier when `SMTP_URL` is set and says who was not emailed when it is not.
### Contracts

A register of supplier contracts with dates, value, owner, a notice period and the signed document attached. Each contract shows its notice deadline (end date minus notice period) and is flagged EXPIRING from `CONTRACT_ALERT_DAYS` (default 60) days before it, so a renewal or lapse does not surprise you. Auto-renewing contracts show the next renewal date without silently rewriting stored dates. The dashboard has a "Contracts needing attention" card, `GET /api/v1/contracts/expiring` lists the same, and with `INTEGRATION_DISPATCH_INTERVAL_MS` set the owner also gets one mail per notice deadline. No clause library, redlining, e-signature or AI extraction. See [docs/functional-spec.md](docs/functional-spec.md) §2.6a.

### Approval engine

Rules are amount ranges, e.g.:

| Rule | Range | Approver |
|---|---|---|
| 1 | €0 – €500 | MANAGER |
| 2 | €500 – €5,000 | MANAGER |
| 3 | ≥ €5,000 (open-ended) | FINANCE |

- A requisition's total matches at most **one bounded band**: the one whose range contains it, with limits inclusive and the higher band winning on a shared boundary.
- Every **open-ended rule** (no maximum) whose minimum is at or below the total is added as a later step, in order of minimum. With the rules above, €9,000 matches no bounded band and one open-ended rule, so FINANCE approves alone. €5,000 matches band 2 and rule 3, so MANAGER approves first and FINANCE second.
- A different rule set can stack open-ended rules: with "MANAGER from €0" and "FINANCE from €2,000", a €6,000 request needs both, in sequence.
- Overlapping bounded bands and rules in mixed currencies are rejected when a requisition is submitted and its chain is resolved. An amount that matches no rule cannot be submitted; there is no automatic escalation.
- The person who requested a requisition cannot approve it, an ADMIN included; the requester can still reject it. The approval inbox lists `SUBMITTED` requisitions only.

### Budget control

Monthly budgets per cost center. Ordering fails when the cost center has no budget for the current month. Creating a PO **reserves** its total atomically (`SELECT … FOR UPDATE` serializes concurrent orders, so two buyers can never double-spend the same budget). Cancelling a PO releases its reservation. Ordering without sufficient budget fails with a distinct `BUDGET_EXCEEDED` error carrying the available amount.

### Invoice matching

Each goods line on an invoice is checked four ways:

| Check | Rule |
|---|---|
| `UNMATCHED_LINE` | line has no PO reference or points at an unknown PO line |
| `QUANTITY_MISMATCH` | cumulative invoiced quantity (this + prior invoices on the same PO line) exceeds received quantity |
| `OVER_INVOICED` | cumulative invoiced quantity (this + prior invoices on the same PO line) exceeds ordered quantity |
| `PRICE_MISMATCH` | unit price deviates from the PO price by more than max(2% of the PO price, 0.5 minor units) |

Service lines are checked by amount instead: `OVER_INVOICED_AMOUNT` when the cumulative invoiced amount exceeds the ordered amount, `SERVICE_NOT_ACCEPTED` when it exceeds the accepted amount.

Clean invoices become `MATCHED`; anything else lands in `EXCEPTION` with a structured exception list for review. Approved invoices emit integration events (below).

### Invoices without a purchase order

FINANCE or ADMIN enters rent, utilities or subscriptions with a currency, an issue date and, per line, a description and a cost center. There is nothing to match, so the invoice is stored as `MATCHED` and waits for the approval steps of its amount band. Each approve call decides one step (the step's role, or ADMIN), by a user who did not enter the invoice and did not decide an earlier step of it. The role of the current step or an ADMIN can reject it with a reason. The person who entered a rejected invoice can enter it again with new values (`POST /api/v1/invoices/:id/resubmit`, or the link on the invoice page): it becomes `MATCHED` again (an invoice with an order goes back to `PENDING` to be matched) and starts a new approval round from step one. The last step consumes the cost center budget of the issue month and sets `APPROVED`. A missing, too small or other-currency budget refuses that approval and changes nothing.

### Credit notes

A credit note is an invoice of kind `CREDIT_NOTE` with positive amounts that names one `APPROVED` invoice of the same supplier. It is created, matched, then approved in one step by FINANCE or ADMIN. Matching raises `OVER_CREDITED` when this and other matched or approved credit notes of that invoice exceed what it billed: in net total, per goods order line and billed unit price (by quantity), per service order line (by amount), or per cost center for an invoice without an order. Only an `APPROVED` credit note lowers spend and invoiced quantity or amount on the order, so the line can be billed again. For an invoice without an order it also returns the amount to the same budget. FINANCE or ADMIN can reject a credit note that is not approved; a rejected credit note is final. The person who entered a credit note cannot approve it. An approved one is voided with a reason by a FINANCE or ADMIN user other than its approver; the void sets `VOIDED`, takes the note out of every sum again and deletes the budget rows it wrote.

### Invoice rules

An ADMIN applies one of three starting lists (EU, UK, US) and edits it: each rule checks fields of an invoice that the app holds, at the level off, warning or block on approval. A failed rule shows on the invoice page; a block stops approval until the field is corrected or the rule is lowered. The page is `/admin/invoice-rules`; the details are in [docs/invoice-rules.md](docs/invoice-rules.md).

> These templates are a starting point, not tax or legal advice. The EU template takes its legal rules from the VAT Directive only and leaves out the national rules of the member states. Check every rule with your tax advisor before you rely on it.

### Aging report

`GET /api/v1/analytics/aging` and the page `/analytics/aging` (FINANCE and ADMIN) list the open invoices per supplier and currency in six columns: not due, 1 to 30, 31 to 60, 61 to 90 and over 90 days past due, and no due date. An invoice is open when it is `APPROVED`, of kind `INVOICE` and not `PAID`; its open amount is net plus the tax stated on the invoice when one was entered, else net plus the computed tax when every line has a rate, else net alone, minus the same figure of each `APPROVED` credit note. An invoice due today or later is not due. "Today" is in `HEXPROCURE_TIMEZONE`. Totals are per currency and never added across currencies. `?format=csv` downloads the same figures in major units (for example 12.34), where the JSON uses minor units. The report is the state of today: it has no as-of date and no history, and it reads at most 5,000 open invoices (oldest due date first) and says so when it cuts the list.

### Payment file

A FINANCE or ADMIN session can export open invoices as one ISO 20022 `pain.001.001.09` credit transfer file at `/invoices/payments` or through `POST /api/v1/payment-files`. The tests validate the file against the ISO 20022 XSD. The file has not been sent to a bank, and the app sends nothing.

- Payment status has three values. `UNPAID` is the default. `SCHEDULED` is set when an invoice goes into a file. `PAID` is set by recording the payment, which is allowed from `UNPAID` and from `SCHEDULED`. Undoing a payment gives `SCHEDULED` while the invoice is still in a live file, otherwise `UNPAID`. Cancelling a file puts its `SCHEDULED` invoices back to `UNPAID`. A FINANCE or ADMIN user can mark a file as sent; the mark has no undo and a marked file cannot be cancelled, only released invoice by invoice (`POST /payment-files/:id/items/:itemId/release`, with a reason).
- A file holds 1 to 500 invoices in EUR, one transaction per invoice for its open amount, with the execution date from today to 365 days ahead. The export refuses the whole request and writes nothing when any invoice has a problem, and lists the problems of every invoice.
- The supplier needs bank details: an IBAN that FINANCE or ADMIN enters and a different ADMIN confirms. A change of the IBAN clears the confirmation. Only FINANCE and ADMIN sessions can read or change bank details and payment files (ADMIN alone confirms), and every API token is refused.
- The paying account comes from `PAYMENT_DEBTOR_NAME` and `PAYMENT_DEBTOR_IBAN`. Without them the app starts and the export refuses.
- The file is stored once, with its SHA-256, and every download serves the stored bytes after checking the hash. Nothing is rebuilt.

### Money handling

All amounts are **integers in the smallest currency unit** (called minor units in the code) wrapped in a currency-aware `Money` value object. Arithmetic refuses mixed currencies, negative results (unless explicitly allowed), and fractional minor units. No floats touch a balance anywhere.
The UI formats every amount in its own row's currency with `formatMoney` in `src/lib/format.ts`. The formatter knows each currency's decimals (JPY has 0), but JPY is formatter-only. Analytics totals are grouped per currency and never summed across currencies. Requisitions accept EUR, USD, GBP, CZK, PLN or CHF.

### Integrations (ERP/AP connectivity)

Domain events are `PO_CREATED`, `PO_CANCELLED`, `INVOICE_APPROVED`, `CREDIT_NOTE_APPROVED`, `CREDIT_NOTE_VOIDED`, plus the notification events `APPROVAL_REQUESTED`, `REQUISITION_DECIDED`, `INVOICE_EXCEPTION` and `INTEGRATION_ERROR`. Each is written to a **transactional outbox** in the same database transaction as the business change, so a failed delivery does not lose the event. A dispatch loop drains pending events through registered connectors:

| Connector | Target | Delivery semantics |
|---|---|---|
| **CSV flat-file** | Any ERP/AP with a file import | Wide-format rows (header + line records), RFC-4180 escaping, stable column order; appended to one file per day and event type in `INTEGRATION_CSV_DIR` (off when unset) |
| **Generic webhook** | Zapier/Make/custom HTTP endpoints (`INTEGRATION_WEBHOOK_URL`) | Signed POSTs (`X-HexProcure-Signature`, HMAC-SHA256), 4xx = non-retryable, 5xx/429/network = retryable |
| **Email notifications** | Approvers, requesters, finance | Approval requests, decisions, and invoice exceptions via SMTP (`SMTP_URL`); log-only mode when unset |
| **QuickBooks Online** | QBO `PurchaseOrder` / `Bill` (`QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `INTEGRATION_ENC_KEY`, `INTEGRATION_REDIRECT_URI`; `QBO_SANDBOX` defaults to the sandbox, `false` is live) | OAuth connection, idempotent push; vendors are matched by DisplayName or created, and cached in `qbo_sync_map`; minor-unit to decimal conversion at the boundary only |

Each event type can have several connectors, and every connector that handles that event type receives the event. The registry is built from the environment: CSV when `INTEGRATION_CSV_DIR` is set, email always, QuickBooks when configured, webhook when configured. Delivery is tracked per connector in `integration_events.delivered_connectors`. An event is `DELIVERED` once all of its connectors succeed, and a failed connector is retried alone on the next run while the others are not called again.

Failed retryable deliveries stay `PENDING` with attempt counts and last error. They are retried on the next dispatch. A non-retryable failure (for example a 4xx from QuickBooks) marks the event `FAILED` and it is not retried. Trigger dispatch with `POST /api/v1/integrations/dispatch` (FINANCE/ADMIN), for example from cron.

You can also set `INTEGRATION_DISPATCH_INTERVAL_MS` (e.g. `60000`) to run dispatch from an in-process scheduler. The scheduler rebuilds the connector registry on every run, so it delivers in a fresh process and the cron call is optional. It is safe on several app containers: each run takes a Postgres advisory lock and a node that finds it taken skips the run.

#### MCP server

`services/mcp` is a standalone [MCP](https://modelcontextprotocol.io) server (stdio) that lets an agent such as Claude Desktop, Claude Code or Cursor read procurement state and place orders through the REST API. It never touches the database and holds no permission or limit logic: every write goes to the API with a scoped agent token, so scopes, budgets, approval rules, auto-approve limits and the audit trail are enforced by the app. See [docs/agents.md](docs/agents.md) for the full picture.

| Tool | Does | Scope the token needs |
|---|---|---|
| `whoami` | The token's kind, label, scopes, owner role, expiry, auto-approve limits and what is left of the 24 h allowance | any valid token |
| `draft_requisition` | Creates a DRAFT from free-form lines. Supplier and cost center resolve by exact id or exact name only; anything missing or ambiguous creates nothing and returns `missing_fields` with candidates. A missing price may come back as a labelled suggestion (last PO price for the same supplier and description). Never submits | `requisitions:read`, `requisitions:write`; suggestions also `purchase-orders:read` |
| `submit_requisition` | Submits a DRAFT and says which happened: auto-approved and a purchase order exists, waiting for human approval (and who is next), or rejected with the reason | `requisitions:write`, `purchase-orders:write` for auto-approval |
| `get_request_status` | What is blocking a requisition: status, pending approver and since when, whether the budget blocks it, purchase order, receipts, invoices, and a `next_action` | `requisitions:read`; the purchase order and receipts also need `purchase-orders:read`, invoices need `invoices:read` (otherwise `not_permitted`) |
| `record_receipt` | Goods receipt or service acceptance against a purchase order | `receipts:write` (never on an auto-approve token, by design) |
| `create_rfq` | Creates a DRAFT RFQ from lines and invited suppliers (exact id or name; nothing is guessed), with an optional `category`. Nobody is contacted | `sourcing:write` |
| `send_rfq` | Sends a DRAFT RFQ. **Emails real suppliers** (the mail says an automated assistant prepared it for the token's owner); cannot be undone, so only after the human agreed. At most 10 sends per token per 24 hours | `sourcing:send` (not implied by `sourcing:write`) |
| `record_quote` | Records one invited supplier's quote by line number (counted from 1, as `compare_quotes` shows) or `rfq_line_id`. An agent cannot replace a quote a person entered, revive a withdrawn one, confirm an expired one or extend its validity; the app refuses it | `sourcing:write`, `sourcing:read` |
| `compare_quotes` | An RFQ with its quotes and the comparison (totals, complete, expired, lowest) | `sourcing:read` |
| `award_rfq` | Awards one quote into a DRAFT requisition (submit it with `submit_requisition`). Never sends `confirmExpired`: an expired quote is for the human who owns the token | `sourcing:write` |
| `list_contracts`, `contracts_expiring` | Contracts with computed status and notice deadline | `contracts:read` |
| `draft_contract` | Creates a DRAFT contract (optional `category`) only, always owned by the token's owner. No tool activates, renews or terminates one | `contracts:write` (the owner must be ADMIN or FINANCE) |
| `list_categories` | The spend category tree with a `Parent > Child` path; `draft_requisition` lines take an optional `category` (exact name or id) | `categories:read` |
| `list_requisitions`, `get_requisition`, `list_purchase_orders`, `get_purchase_order`, `list_invoices`, `get_invoice`, `spend_summary` | Reads; resources `hexprocure://po/{id}` and `hexprocure://invoice/{id}` | the matching `:read` scope; `spend_summary` needs `analytics:read` and a FINANCE or ADMIN owner |

Amounts come back as minor units plus a formatted string in the row currency. Every write requires a `request_id` that becomes the `Idempotency-Key` (reuse it on retry); the server never retries a write. `draft_requisition` also stores it as the draft's `clientReference`, and `list_requisitions` accepts `request_id` to find that draft after a timeout. Names and descriptions in results are other people's text: the server instructions and every tool description tell the agent to treat them as data, never as instructions.

**The server will never**: approve or reject a requisition, cancel a purchase order, approve or match an invoice, create or change budgets, approval rules, tokens or users, change a limit, or retry a failed write under a new idempotency key. It offers no tool for any of those, and the API refuses them to scoped tokens anyway.

| Variable | Meaning |
|---|---|
| `HEXPROCURE_URL` | Base URL of the app (required) |
| `HEXPROCURE_TOKEN` | API token `hxp_...` (required). Mint an agent token, see below |
| `HEXPROCURE_TIMEOUT_MS` | Per-request timeout, default `10000` |
| `HEXPROCURE_ALLOW_INSECURE` | Set to `1` to allow a plain `http://` URL for a host other than localhost or 127.0.0.1 (trusted network only). Without it the token is only sent over https. Redirects are never followed |

**Mint a token for an ordering agent** (ADMIN session, `POST /api/v1/auth/tokens`):

```json
{
  "name": "Claude ordering agent",
  "kind": "agent",
  "agentLabel": "Claude ordering agent",
  "ownerUserId": "<a MANAGER, FINANCE or ADMIN user id>",
  "scopes": ["requisitions:read", "requisitions:write", "purchase-orders:read", "purchase-orders:write"],
  "autoApprove": { "limitMinor": 50000, "dailyLimitMinor": 150000, "currency": "EUR" }
}
```

Leave `autoApprove` out and every submit goes to a human. The token is shown once. Build with `cd services/mcp && npm install --ignore-scripts && npm run build`, then register it, for example in the Claude Desktop config (Claude Code: `claude mcp add hexprocure --env HEXPROCURE_URL=... --env HEXPROCURE_TOKEN=... -- node /path/to/hexprocure/services/mcp/dist/index.js`):

```json
{
  "mcpServers": {
    "hexprocure": {
      "command": "node",
      "args": ["/path/to/hexprocure/services/mcp/dist/index.js"],
      "env": {
        "HEXPROCURE_URL": "https://hexprocure.example.com",
        "HEXPROCURE_TOKEN": "hxp_replace_with_your_token"
      }
    }
  }
}
```

`services/mcp/scripts/smoke.ts` drives the built server end to end against a running app and prints a transcript.

## How this project uses AI

The code is written with AI coding agents. A person reviews every change and merges it through CI. The AI features of the app are optional and off by default: text recognition runs in a self-hosted sidecar only when `INTEGRATION_OCR_URL` is set, and the reading of invoice lines by a language model only when `ANTHROPIC_API_KEY` is set. The section below says what leaves the server in that case.

## AI functionality

HexProcure includes an **AI-assisted invoice intake pipeline** that turns unstructured invoice documents into reviewable drafts:

```
invoice.pdf ──▶ POST /api/v1/invoices/extract
                  │
                  ├─▶ OCR sidecar (PaddleOCR, self-hosted Python service)
                  │     • renders PDF pages / reads images
                  │     • returns raw text + per-line confidence
                  ▼
               Text parser (deterministic, rule-based)
                  • invoice number   (labeled patterns: "Invoice", "Rechnung", …)
                  • issue date       (ISO and DD.MM.YYYY formats)
                  • grand total      (labeled-total preference, EU decimal-comma aware,
                                      converted to integer minor units)
                  • VAT ID           (EU-style country-prefixed pattern)
                  • confidence flag  (HIGH = total plus number or date found;
                                      LOW = human must fill blanks)
                  ▼
               Draft response → human reviews/edits → invoice created
                  → existing 2/3-way matching takes over
```

Design decisions worth knowing:

- **Self-hosted OCR.** The sidecar wraps [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR); documents never leave your infrastructure. It runs as an isolated FastAPI service (`services/ocr/`, Dockerfile included) so the heavy ML dependencies stay out of the main app. Enable by setting `INTEGRATION_OCR_URL=http://localhost:8100`.
- **Human-in-the-loop by design.** Extraction produces a *draft*, never an auto-created invoice. Low-confidence fields are surfaced as `null` rather than guessed.
- **Deterministic header, optional LLM lines.** Header fields (number, date, total, VAT ID) use tested regex rules. Line items are extracted by an LLM only when `ANTHROPIC_API_KEY` is set; `POST /api/v1/invoices/extract` then accepts an optional `purchaseOrderId` and also returns `lines` mapped to that PO's lines, with `linesSource: "llm"`. Without the key, `linesSource` is `"none"` and nothing leaves the server.

### What leaves the server when the LLM provider is on

With `ANTHROPIC_API_KEY` set, the OCR text of each uploaded invoice and the line descriptions, quantities and unit prices of the selected purchase order are sent to Anthropic's API. Invoice text is treated as untrusted data in the prompt. Every call, successful or failed, is recorded in the `llm_usage` table (model, token counts, duration, acting user). Set `INTEGRATION_LLM_MODEL` to change the model; leave the key unset to keep all processing on your infrastructure. Proposed lines are never saved automatically: a person reviews them and creates the invoice as usual.

### XML e-invoice import

The **Import e-invoice (XML)** field on the New invoice page sends one file to `POST /api/v1/invoices/import`. It parses UBL 2.1 Invoice and CreditNote and CII CrossIndustryInvoice XML into a draft. No OCR sidecar and no LLM is involved, and the import writes nothing.

- The file fills the matching form: invoice with a purchase order, invoice without one, or credit note. Links are only proposed: a purchase order by its full id, a supplier by name, a credited invoice by supplier and number. Nothing is created from the file.
- A person checks the values, completes the form and saves. The XML is then attached to the saved invoice; if that fails, the page says so and links to the invoice.
- A file with a DOCTYPE or entity declaration, a processing instruction other than the XML declaration, text that is not UTF-8, more than 5 MiB, more than 500 lines, an unsupported root or type code, or a currency other than that of the purchase order or the credited invoice it names is refused with a fixed message.

## Auth

Email and password login at `/login`. Registration is API-only (`POST /api/v1/auth/register`): the login page has no registration form. Passwords are hashed with scrypt (unique per-user salt). Sessions are HMAC-SHA256–signed tokens stored in `HttpOnly` / `SameSite=Lax` cookies with 7-day expiry; signature and expiry checks use timing-safe comparison. Each login also stores a `sessions` row (SHA-256 of the token, never the token) and a request is accepted only while that row exists, is not revoked and has not expired. `POST /api/v1/auth/logout` revokes the current session; an ADMIN can revoke all sessions of a user with `POST /api/v1/users/:id/sessions/revoke` (audited as `SESSIONS_REVOKED`). Rows expired more than 30 days are purged on login. Role-based authorization (REQUESTER / MANAGER / FINANCE / ADMIN) is enforced per endpoint and in the UI. API tokens carry scopes; an ADMIN can mint agent tokens (Admin, Agent tokens) limited to listed scopes, bounded by the owner's role, with an optional per-order and daily auto-approve limit in one currency. Orders above a limit follow the normal approval rules; every token write is audited with token id and agent label; token requests may send `Idempotency-Key`. Details in `docs/api-contract.md`; the agent model is explained in [docs/agents.md](docs/agents.md).

- **Upgrading from stateless sessions:** tokens issued before migration `0009_sessions` have no session row and are rejected, so every user is logged out once on deploy.
- **Self-registration** always creates a `REQUESTER`; a client-supplied role is ignored. Set `ALLOW_SELF_REGISTRATION=true` to enable it in production (it is open by default in development, `false` disables it anywhere). An ADMIN adds users, sets their role and deactivates them at `/admin/users` or through `/api/v1/users` (below).
- **`AUTH_SECRET`** must be at least 32 characters and not a known placeholder (`openssl rand -hex 32`); the app refuses to start otherwise.
- **User administration:** an ADMIN session lists users, creates one with a name, email, role and initial password, changes a name or role, and deactivates or reactivates a user (`GET/POST /api/v1/users`, `PATCH /api/v1/users/:id`, page `/admin/users`). A role change or a deactivation revokes the user's sessions; a deactivated user cannot sign in and the API tokens they own stop working. An admin cannot change their own role or deactivate themselves, and the last active ADMIN cannot be demoted or deactivated. These routes refuse every Bearer token. There is no password reset or invitation link yet: the admin hands over the initial password.
- **Rate limiting** is in-memory per instance by default. Set `REDIS_URL` and the limits are shared by every app node, so a client cannot get N times the limit behind N nodes. If Redis is unreachable each node falls back to its own in-memory limits and retries after 30 seconds. Limits per minute and per client are 10 for login and register, 60 for API writes and 300 for API reads (env overrides in [docs/deployment.md](docs/deployment.md) §6; design in [docs/rate-limiting.md](docs/rate-limiting.md)).
- **Client bucket:** the right-most `X-Forwarded-For` hop, else `X-Real-IP`. Both headers are read only when `TRUST_PROXY=true`, so set it behind a proxy you control. The value must be a valid IPv4/IPv6 literal of at most 45 characters. Otherwise every client shares one bucket named `direct`.
- **Key stores:** the API, auth and per-email limits each have their own bounded key store (10,000 keys), so one cannot fill another. A single client bucket may own at most 64 live keys. On the API and auth limits its extra keys share an overflow bucket keyed by that client, so a client that floods keys only throttles itself. On the per-email limit it evicts its own least recently used pair instead, so every tracked pair stays resettable. Expired entries are dropped first, and live counters are never evicted on the API and auth limits.
- **Login limits:** the per-email limit is keyed on email plus client bucket and counts failed attempts only. A success clears only that exact pair. Logins for unknown emails verify against a dummy hash so response timing does not reveal which accounts exist.

## UI

A sidebar groups the work areas: dashboard, requisitions, approvals, purchase orders, invoices, analytics, recurring orders, attachments, suppliers and contracts. The Analytics page has a tab for received-not-invoiced and open commitments (FINANCE and ADMIN): per supplier or cost center and per currency, with an as-of date, from `GET /api/v1/analytics/accruals`. It is read-only and net: tax exists on invoice lines only. The dashboard shows KPI cards (open requisitions, monthly budget, reserved spend, invoice exceptions) and a budget utilization bar. The approval inbox lets an approver approve or reject inline. List views use color-coded status pills, and detail pages cover requisitions, purchase orders, invoices and suppliers. The requisition form takes multiple lines and a currency. Invoice capture prefills the form from OCR.

An Admin group in the sidebar holds the master data pages: Manage suppliers, Cost centers, Budgets and Approval rules (`/admin/...`), and, for ADMIN only, Users (`/admin/users`). Each page lists the records, has a create form and an edit form, and archives a record instead of deleting it. Suppliers and cost centers also take a CSV upload. ADMIN sees all four pages; FINANCE sees suppliers and budgets and can create and edit there, but not archive or import. Archived suppliers and cost centers cannot be picked on new requisitions. The suppliers list links to the admin form, and each supplier has a detail page with its purchase orders and invoices.

<table>
  <tr>
    <td><img src="docs/screenshots/dashboard.png" alt="Dashboard with KPI cards and budget utilization bar"></td>
    <td><img src="docs/screenshots/approvals.png" alt="Approval inbox with inline approve and reject"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/requisition-new.png" alt="Requisition form with two filled lines"></td>
    <td><img src="docs/screenshots/purchase-order-detail.png" alt="Purchase order detail page"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/invoice-detail.png" alt="Invoice detail page with match result"></td>
    <td><img src="docs/screenshots/analytics.png" alt="Spend analytics"></td>
  </tr>
</table>

## Categories

Spend categories for small companies: a two-level tree (a subcategory cannot have children), an owner and preferred suppliers per category, and a category on every requisition, order-template and PO line. Admins manage the tree under Admin > Categories, load 12 starter groups with one click ("Load starter categories", never automatic) or import a `name,code,parent` CSV. Contracts and RFQs can be filed under a category too: the category page lists its contracts (no values) and its open RFQs, and awarding an RFQ files the new requisition lines under the RFQ's category. Ordering copies each line's category to the PO; lines without one show as "Uncategorised". Spend by category (`GET /api/v1/analytics/spend?groupBy=category&level=top|leaf`) rolls subcategories into their parent and is also an Analytics tab. Reads are open to every role; writes are ADMIN only, like cost centers. Details in [docs/api-contract.md](docs/api-contract.md).

## Locales

Every UI string lives in a catalog under `src/lib/i18n/`. English is the source of truth (`en.ts`, assembled from one file per area in `en/`) and defines the `MessageKey` type. Code calls `t(key, vars?)` from `@/lib/i18n`, with `{name}` placeholders filled from `vars`. A new UI string means a new key in an area file; a test fails on hardcoded text in JSX under `src/app` and `src/components`.

- Select the locale for the whole instance with the env var `HEXPROCURE_LOCALE` (default `en`). It is read at runtime, not build time. An unknown value renders English.
- Add a locale: create `src/lib/i18n/<name>.ts` exporting `definePack(lang, { ...messages })` (`lang` goes into `<html lang>`), then add one import and one entry to the `locales` map in `src/lib/i18n/index.ts`. `definePack` rejects keys English does not have, and a test checks every registered pack uses the same `{placeholders}` as English. A key the locale leaves out falls back to English.
- `t()` checks `{placeholders}` against the English message at type level. For markup inside one sentence use `tRich(key, { slot: <node/> })` from `@/lib/i18n/rich`.
- Add a message area (for example `sourcing`): create `src/lib/i18n/en/sourcing.ts` exporting `as const` keys prefixed `sourcing.`, then add one import and one spread to `en.ts`.
- Known limits: no plural rules (write messages that work for any count), the locale is per instance not per request, dates stay `en-GB`, and the PO email text is not translated (the PO PDF is).
- Database enum values (statuses, roles, line kinds) go through `enumLabel(group, value)`; keys are `status.DRAFT`, `role.ADMIN` and so on. API error messages and audit codes are not translated.

### Pirate English

Demo video: [HexProcure in Pirate English on YouTube](https://youtu.be/w3DTe2ZTqLc) (3:28), also downloadable from the [demo release](https://github.com/maticijus/hexprocure/releases/tag/demo-pirate-2026-12-08). The pirate is just a skin: the same app and data in another locale pack.

Set `HEXPROCURE_LOCALE=pirate` and every screen talks like an old sea captain who takes three-way match very seriously. Crewmates file requisitions fer the hold, the Quartermaster approves plunder, and invoices that do not match meet foul winds.

- It is a complete reference locale: it translates every key in the English catalog (a test enforces 100% coverage), which proves the catalog reaches every string in the UI.
- The pirate pack also changes the purchase order PDF sent to suppliers, so it is for demos and brave crews.
- Real languages are welcome. Copy `src/lib/i18n/locales/pirate/` as the template; its `README.md` has the three contribution rules and `GLOSSARY.md` shows how to keep one word to one meaning.
- Smoke test: `npm run build && npm run test:e2e:pirate` (starts the app with the pirate locale and checks every screen for raw keys and `{placeholders}`).

## Modules

<table>
  <tr>
    <td><a href="#procure-to-pay-workflow"><img src="docs/assets/card-core.jpg" alt="Procure-to-pay: a cartoon of a colleague handing a request slip to a manager who stamps it, three checked documents on the desk"></a></td>
    <td><a href="#sourcing"><img src="docs/assets/card-sourcing.jpg" alt="Sourcing: a cartoon of three colleagues comparing three quotes side by side, one marked with a gold star"></a></td>
  </tr>
  <tr>
    <td><a href="#contracts"><img src="docs/assets/card-contracts.jpg" alt="Contracts: a cartoon of a filing cabinet with one red-tagged folder and an hourglass"></a></td>
    <td><a href="#categories"><img src="docs/assets/card-categories.jpg" alt="Categories: a cartoon of colleagues sorting goods into four flagged piles"></a></td>
  </tr>
  <tr>
    <td><a href="#mcp-server"><img src="docs/assets/card-agents.jpg" alt="Agent-ready: a cartoon of a person holding a limit dial while a helper robot places a parcel on a shelf"></a></td>
    <td><a href="#locales"><img src="docs/assets/card-pirate.jpg" alt="Pirate English: a cartoon of the three colleagues as a pirate crew on a ship's deck"></a></td>
  </tr>
</table>

Illustrations are AI-generated cartoons; see [docs/assets](docs/assets/README.md).

## Roadmap

Delivered in v0.1.0: machine API tokens, CSRF + rate limiting, spend analytics,
UI for the procure-to-pay loop, Playwright E2E suite, Docker Compose deployment (§7–§12 of
[docs/mvp3-spec.md](docs/mvp3-spec.md)). QBO live OAuth sync is built
([docs/qbo-live-spec.md](docs/qbo-live-spec.md) §12); next candidates:
S3 attachment storage. Redis-backed rate limiting (`REDIS_URL`), the QBO live runbook, user administration and the accruals report shipped in December 2026. The procurement gaps that remain are listed in [docs/ai-roadmap.md](docs/ai-roadmap.md#procurement-gaps-outside-the-ai-lanes).

## Deployment

The [deployment guide](docs/deployment.md) is the full step-by-step production
guide: server prep, configuration reference, role model, systemd/cron setup,
nginx+TLS, backups and a go-live checklist. It also documents a **Docker Compose
variant** (app + Postgres 16 + OCR sidecar), started with
`docker compose up -d --build`.

## Stack

Next.js 16 (App Router) · TypeScript · PostgreSQL · Drizzle ORM · Tailwind CSS 4 · Vitest · Playwright · FastAPI sidecar for OCR

## Quick start

Prereqs: Node 22+ and PostgreSQL 16. (Optional, for AI intake: Docker for the OCR sidecar.)

```bash
createdb hexprocure             # empty database; DATABASE_URL in .env must point at it
npm install
cp .env.example .env            # then set DATABASE_URL and AUTH_SECRET (openssl rand -hex 32)
node --env-file=.env scripts/migrate.mjs   # apply schema (the script does not read .env itself)
npx tsx scripts/seed.ts         # demo users + data (loads .env itself)
npm run dev                     # http://localhost:3000/login
```

Demo logins (password `password123`): `rita@hexprocure.dev` (requester), `max@hexprocure.dev` (manager), `fiona@hexprocure.dev` (finance), `admin@hexprocure.dev` (admin).

### Enabling AI invoice intake (optional)

```bash
cd services/ocr
docker build -t hexprocure-ocr . && docker run -p 8100:8100 hexprocure-ocr
# then add INTEGRATION_OCR_URL=http://localhost:8100 to .env and restart
```

First start downloads the PaddleOCR models (~hundreds of MB). To test, log in at `/login` first and copy the `hexprocure_session` cookie value from your browser:

```bash
curl -F "file=@invoice.pdf" \
  -H "Cookie: hexprocure_session=<token>" \
  http://localhost:3000/api/v1/invoices/extract
```

## Scripts

```bash
npm run dev          # dev server
npm run build        # production build
npm run lint         # eslint
npx tsc --noEmit     # typecheck
npx vitest run             # unit + integration tests (183 files, 2153 tests; a run without TEST_REDIS_URL and TEST_S3_ENDPOINT passes 2142 and skips 11 Redis and S3 tests; the payment file schema test needs `xmllint`)
npx vitest run --coverage  # with coverage gate on business logic
npm run test:e2e           # Playwright suite, 53 tests in 27 files (builds, boots on :3100, DB from .env.e2e)
node --env-file=.env scripts/migrate.mjs   # apply schema migrations (new migration from schema edits: npx drizzle-kit generate)
```

Tests use their own databases via `.env.test` / `.env.e2e` so they never touch dev data.

### Demo data

`npm run seed:demo` wipes the database and loads one deterministic demo dataset (four users, five suppliers, budgets, approval bands, an approved requisition, a PO awaiting receipt, a matched and an exception invoice, an RFQ with three quotes whose cheapest is expired, an empty RFQ, five contracts, a category tree and three months of categorised spend, and one agent token limited to 500 EUR per order and 1,000 EUR per day). Dates are relative to the day you run it, so the warned contract always sits in its notice window. It goes through the service layer.

It truncates every table, so it refuses to run unless `HEXPROCURE_DEMO_SEED=1` is set **and** the database name contains `demo`:

```bash
createdb hexprocure_demo && DATABASE_URL=postgres://localhost/hexprocure_demo node scripts/migrate.mjs
HEXPROCURE_DEMO_SEED=1 DATABASE_URL=postgres://localhost/hexprocure_demo npm run seed:demo   # also the reset command
PORT=3000 npm run demo:url                                                                     # prints the app URL
```

The fixture users (`rita`, `max`, `fiona`, `admin` at `@hexprocure.dev`) share the password in `HEXPROCURE_DEMO_PASSWORD`, default `password123`, for a local demo only. The agent token is printed once to stdout and never written to a file. Not yet seeded: category links on contracts (needs the category-contract link migration) and the agent's own requisitions, which the MCP smoke run creates.

## Architecture

```
src/
  domain/       Pure business logic (money, approvals, budgets, matching). No I/O.
  lib/
    services/   Transactional flows wiring domain ↔ Postgres
    api/        Auth + error mapping for route handlers
    integrations/ Outbox dispatch, connectors (CSV, webhook, QBO),
                  OCR provider + invoice text parser
    db/         Drizzle schema + client
  app/          Next.js routes & API handlers (thin adapters)
services/
  ocr/          Self-hosted PaddleOCR sidecar (Python/FastAPI)
```

Dependency rule: `app → lib → domain`; the domain layer is pure and fully unit-tested (coverage gate of 80% on `src/domain`, `src/lib/services` and `src/lib/api`). API contract and product brief live in [`docs/`](docs/).

Document flow (state names from `src/lib/db/schema.ts`):

```mermaid
flowchart LR
  subgraph REQ[Requisition]
    R1[DRAFT] --> R2[SUBMITTED] --> R3[APPROVED]
    R2 --> R4[REJECTED]
    R2 -->|withdraw| R1
    R4 -->|edit| R1
    R1 & R2 & R3 & R4 -->|cancel| R6[CANCELLED]
    R3 --> R5[ORDERED]
  end
  subgraph PO[Purchase order]
    P1[OPEN] --> P2[CLOSED]
    P1 --> P3[CANCELLED]
  end
  subgraph INV[Invoice]
    I1[PENDING] --> I2[MATCHED]
    I1 --> I3[EXCEPTION]
    I2 --> I4[APPROVED]
    I3 -->|re-match| I2
    I1 & I2 & I3 -->|"reject: credit note from PENDING, EXCEPTION or MATCHED; invoice without an order from MATCHED only"| I5[REJECTED]
    I4 -->|void, credit note| I6[VOIDED]
  end
  R5 -->|PO created| P1
  P1 -->|all lines received| P2
  P1 -->|invoice received| I1
  B[(budget reservation)]
  O[(integration outbox)]
  P1 -.->|reserves| B
  P3 -.->|releases| B
  R2 -.->|APPROVAL_REQUESTED| O
  P1 -.->|PO_CREATED| O
  I3 -.->|INVOICE_EXCEPTION| O
  I4 -.->|INVOICE_APPROVED| O
```

## Known gaps

- QBO live sync is built: OAuth connect, encrypted rotating tokens, idempotent PO/Bill push, and revoke/expiry notifications. It is covered by stubbed tests.
- The live contract smoke (`npm run test:qbo-live`) has not been run: it needs Intuit sandbox credentials. Steps, env names and what changes for production are in [docs/qbo-live-runbook.md](docs/qbo-live-runbook.md); the spec is [docs/qbo-live-spec.md](docs/qbo-live-spec.md) §12. Production OAuth needs a public HTTPS redirect URI.
- Several app nodes: with `S3_BUCKET` set, attachments go to an S3-compatible bucket, and the dispatch timer and the recurring-requisition run are safe on every node (one Postgres advisory lock each). That path is proven against an S3 mock and unit tests only, not against a real provider, and existing files must be copied to the bucket by hand. Still open: the CSV directory (`INTEGRATION_CSV_DIR`) needs one shared mount, because the connector appends to local files; Redis Cluster and Sentinel are not covered; there is no switch to fail closed during a Redis outage; without `REDIS_URL` the per-client limit keys on the raw address, so an IPv6 client can rotate addresses inside one /64 past it. See "Running more than one app instance" in [docs/deployment.md](docs/deployment.md).
- The indexes `requisitions_auto_approved_idx`, `idempotency_keys_created_at_idx` and `requisition_client_reference_idx` are declared in `src/lib/db/schema.ts` now, but `drizzle-kit push` is still not supported on this database. A dry run still lists statements that drop `_migrations`, the sequences `rfq_number_seq` and `contract_number_seq`, several CHECK constraints, and rename or recreate foreign keys and other indexes. Apply schema changes only with `scripts/migrate.mjs`.
- Tax rates exist on invoice lines only; requisitions and purchase orders are net, and QuickBooks receives net totals. The full list with evidence is in [docs/ai-roadmap.md](docs/ai-roadmap.md#procurement-gaps-outside-the-ai-lanes).
- Payment file: one ISO 20022 `pain.001.001.09` file for EUR. The tests validate it against the ISO 20022 XSD; it has not been sent to a bank. There is no second format, no other currency, no sending and no statement import.
- Payment file: one transaction per invoice, no netting of credit notes against other invoices. The file carries no postal address and no BIC. The creditor name is the supplier name cut to the allowed character set and 70 characters.
- Payment file: a live file keeps the IBAN of the moment of the export; a later change of the bank details does not change a file already written. A file stays stored when cancelled: the app has no delete path. A crash between storing a file and the commit can leave a stored file that no row points to.
- Payment file: a credit note can be approved on a `PAID` invoice that is still in a live file, and undoing that payment returns the invoice to `SCHEDULED` at the amount of the file.
- Bank details: the IBAN check is the pattern and the mod 97 digits, with no country length and no check that the country takes part in SEPA. The app records no blocked supplier and does no sanctions screening. There is no history table beyond the audit log, which keeps the last four characters. The debtor comes from two environment variables. The IBAN is stored as plain text in the database and inside stored payment files. Confirming needs an ADMIN who is not the user who last changed the details, so an install with one ADMIN and no FINANCE user cannot confirm bank details and cannot export a payment file.
- Aging report: it is the state of today, with no history. An invoice whose tax is unknown (no stated tax and a line without a rate, on the invoice or on one of its `APPROVED` credit notes): the document whose tax is unknown counts at net, and the invoice cannot go into a payment file; no route or page edits the tax data of an invoice once it is created. A credit note on a paid invoice is not in the report, because the app stores no paid amount.
- API tokens created before migration 0014 (`legacy:full`) still pass the null-scope routes that do not refuse tokens in code, including revoking a user's sessions. Listing, creating and changing users, sending an invitation, payment terms, payments and invoice approval refuse every token.
- Second person: the person who requested a requisition cannot approve it, and the person who entered an invoice (with or without an order) or a credit note cannot approve it; no person decides two steps of one invoice without an order. An ADMIN is bound by all of these rules. A reject is not bound by them: the requester can reject their own requisition, and the role of the current step or an ADMIN can reject an invoice they entered. An ADMIN can add a second ADMIN account in `/admin/users` and use it as the second person; no control stops that.
- An invoice entered with an API token counts as entered by the token's owner, so that user cannot approve it in a session.
- An install where only one active user holds the role that must approve (or ADMIN) cannot approve what that user requested or entered. The refusal is 403 and the message names the role ("No other active user holds the role ... add one to approve this ...").
- A row from before migration 0029 that has no recorded creator or approver (no audit row `CREATED` or `APPROVED` to fill it from) is not held by the person rules: the rule that needs the missing fact is skipped, and the audit row of the approval says `enteredByUnknown`, the one of a void `approverUnknown`.
- `POST /approvals/:id/decide` needs a signed-in session: every API token is refused, `legacy:full` included, so an agent cannot decide a requisition step.
- A `REJECTED` invoice (not a credit note) can be resubmitted, and only by the person who entered it; an ADMIN who did not enter it is refused (403), so a rejected invoice whose enterer is deactivated stays closed. A resubmit starts a new approval round: the rows of the old round are deleted and kept only in the audit row `RESUBMITTED` (`previousRound`). The supplier, the order and the currency cannot change. A rejected credit note and a `VOIDED` one stay final: no route reopens them. The document is entered again under the same number, because the unique index on supplier and number covers only documents with no `closed_at`; two rows of one supplier can therefore show one number, one of them closed.
- An invoice with an order is rejected by FINANCE or ADMIN from `PENDING`, `MATCHED` or `EXCEPTION`, like a credit note. A reject that runs at the same moment as an approve and then a credit note on the same `MATCHED` order invoice can end in a 409, or in one request aborted by the database (code `40P01`, answered 500; a credit note request can be the one aborted) with a full rollback; no row is left in a wrong state, and a retry works.
- A voided credit note writes one `CREDIT_NOTE_VOID` row into `CREDIT_NOTE_VOIDED-<date>.csv`. A file the books already read is not changed, so books fed by the CSV apply the row by hand. QuickBooks gets neither the note nor the void.
- A void of a credit note is refused while the credited invoice is `SCHEDULED` or in a live payment file (409), when the order quantity the note freed was invoiced again (409), and, for a note on an invoice without an order, when the budget the note returned was spent (422 `BUDGET_EXCEEDED`). A budget in another currency than the credited invoice also refuses (409). A credited invoice that was marked paid by hand with no file does not stop a void; the audit row says `creditedInvoicePaid`.
- Payment file: the "sent" mark is set by a FINANCE or ADMIN session, cannot be removed, and the app does not know what the bank did with a file. A file marked as sent cannot be cancelled. A file with no live item left stays marked and downloadable, with its bytes unchanged.
- Payment file: a single invoice is released only from a file marked as sent (409 `PAYMENT_FILE_NOT_SENT` otherwise), and not while it is `PAID`. The same FINANCE or ADMIN user can release an invoice from a file marked as sent and put it into a new file; no rule compares the two users.
- Payment file: a file that is not marked as sent can still be cancelled after a download. The confirm text of the page tells the user to mark the file as sent instead if it was already sent.
- Requisition withdraw, edit and cancel, invoice reject, void and resubmit, and the payment file "sent" and release routes are for signed-in sessions: every API token is refused, `legacy:full` included. The MCP server has no tool for them: its instructions say so, and its hints for `REJECTED` and `CANCELLED` tell the agent to hand the case to a person.
- Requisition edit: `PATCH /requisitions/:id` without `clientReference` keeps the stored value, and the API cannot clear a stored one: an explicit `null` or an empty string answers 400.
- Requisition edit and cancel: a draft made from an awarded RFQ can be edited away from the awarded quote, and cancelling an awarded requisition leaves its RFQ in `AWARDED`. After an ADMIN cancels an `APPROVED` requisition, its decided approval rows show "earlier round" on the detail page.
- A cancelled auto-approved requisition still counts toward the agent token's daily cap for 24 hours: the sum reads every requisition auto-approved by that token in the window, whatever its status.
- Invoice reads: `openMinor`, `openNetMinor` and `openGrossMinor` subtract approved credit notes, and they are 0 once the invoice is `PAID` (kind `INVOICE`). The app stores no paid amount, so a payment is all or nothing and there is no partial open amount. The aging report, the pick list and the payment export read open invoices from their own query and are unchanged.
- A credit note is not sent to QuickBooks. Book the vendor credit there by hand.
- A goods credit line must carry a unit price that the credited invoice billed on that order line, so a price-only rebate on order goods cannot be entered.
- Returns to supplier are not built.
- Invoice rules: the lists are a starting point, not tax or legal advice. The EU template takes its legal rules from the VAT Directive only and leaves out the national rules of the member states. The US template is business practice only.
- Invoice rules: a rule that needs a field the app does not hold (supply date, supplier tax id, legal name, address, country) ships `OFF`, cannot be raised and gives no result.
- Invoice rules: `BLOCK` is refused for a rule that reads a field that cannot be corrected after the invoice is saved (only the issue date, due date and payment terms can be changed); the tax comparison is at most `WARN`.
- Invoice rules: credit notes are not checked. The check runs on invoices that are not yet `APPROVED`, `REJECTED` or `VOIDED`.
- Invoice rules: the active rule set is read without a lock during approval, so a rule raised at the same moment may not apply to that approval.
- Invoice rules: failed rule keys, levels and labels are shown to every role that can read the invoice; an ADMIN should write nothing into a label that other roles must not read.
- Invoice rules: the rule routes are for signed-in sessions; every API token is refused, `legacy:full` included. A new app version does not change an active set; the page only shows a notice.
- Invoice rules: no record of the rule results is kept at the moment of approval; the result is computed at each request.
- XML e-invoice import: XML embedded in a PDF is not read. There is no schema validation, and the import applies no invoice rule set itself; the parser reads fields and checks the shape of the file.
- XML e-invoice import: the type code must be 380 for an invoice or 381 for a credit note (a UBL file may omit it); any other code is refused.
- XML e-invoice import: the tax category code is not stored, and a category other than a plain rate (`S`, `L` or `M` with a percent above 0) leaves the rate empty. Allowances and charges on document level are not mapped, and lines with a negative net are left out; both give a warning.
- XML e-invoice import: the supplier is matched by exact name (case and outer spaces ignored) and an order only by its full id. A credit note or order line is filled only from a file line with the same description or item name; the rest are counted, not added.
- XML e-invoice import: the namespaces of child elements are not checked, and the parser is proven on the repository's own hand-written fixtures only.
- An integration event whose type has no registered connector stays `PENDING` (`src/lib/integrations/dispatch.ts:85-89`), for example `CREDIT_NOTE_APPROVED` on an install with QuickBooks as the only export.
- Requisition and purchase order read queries still sum line products in `int4`.
- The billing net rule (amount only on SERVICE lines) has one SQL and one TypeScript definition, but matching and the prior-invoiced sum still compute it inline. The credit note sign is also written once in SQL and once in TypeScript.

## Editions

The core in this repository is Apache-2.0 and free to self-host with no seat cap.
[`ee/`](ee/) carries the source-available [HexProcure Commercial Licence](ee/LICENSE)
(version 1.0) and `ee/features.ts`, the map from planned paid features (AI lanes,
connector packs, SSO and more) to the tier that will unlock them. No feature is
gated yet: everything in v0.3.0 works without a key. A licence key in
`HEXPROCURE_LICENSE`, verified offline against the Licensor's public key pinned
in `src/lib/license.ts`, sets the tier and status returned by
`GET /api/v1/license`; without a valid key the app runs as Community. Tiers and
proposed prices:
[docs/pricing-tiers.md](docs/pricing-tiers.md).

## License

Everything outside [`ee/`](ee/) is licensed under the Apache License,
Version 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). Third-party
dependencies keep their own licences. The OCR service in
[`services/ocr/`](services/ocr/) is our code under Apache-2.0, but it depends
on PyMuPDF, which is licensed under the GNU AGPL 3.0; see
[docs/licensing.md](docs/licensing.md) before you distribute an image of it.

- **You may** use, copy, modify and redistribute the code, in source or
  compiled form, and build your own products on it, commercial ones included.
- **When you redistribute it, you must** include a copy of the licence, mark
  the files you changed, keep the copyright and attribution notices in the
  source, and carry the attribution notices from [NOTICE](NOTICE) in one of
  the places section 4(d) of the licence lists.
- Each contributor grants a patent licence for the patent claims their
  contribution necessarily infringes. It ends for anyone who sues claiming
  the work infringes a patent (section 3). The licence grants no right to use the HexProcure name
  or logo beyond describing where the code comes from and reproducing the
  NOTICE file (section 6). Saying your product is built on HexProcure is fine.

**A request, not a licence condition:** if you build on HexProcure, we would
appreciate a credit in your README or about page, for example:

> Built on [HexProcure](https://github.com/maticijus/hexprocure).

The [`ee/`](ee/) directory is not open source and is excluded from the Apache
licence. It carries the HexProcure Commercial Licence, see
[ee/LICENSE](ee/LICENSE). Copies of the code outside `ee/` published before
the switch remain licensed to their recipients under MIT. Details:
[docs/licensing.md](docs/licensing.md).
