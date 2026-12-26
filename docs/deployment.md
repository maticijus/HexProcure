# Deployment Guide

Step-by-step production deployment for HexProcure on a single Linux server,
plus the full configuration reference and role model.

Target: Ubuntu 22.04/24.04 · any Debian-family VPS works. Everything also runs
under Docker Compose if you prefer containers (§9).

---

## 1. What runs in production

| Process | Purpose | Required? |
|---|---|---|
| **hexprocure** (Next.js, port 3000) | App + API | yes |
| **PostgreSQL 16** | All data | yes |
| **OCR sidecar** (FastAPI, port 8100) | AI invoice intake | optional |
| **Cron/timers** | `integrations/dispatch` + `order-templates/run` | recommended |
| **nginx + TLS** | Reverse proxy, certificates | recommended |

## 2. Server preparation

```bash
# as root
apt update && apt upgrade -y
apt install -y curl git nginx postgresql postgresql-contrib ufw

# firewall
ufw allow OpenSSH && ufw allow 'Nginx Full' && ufw --force enable

# Node 22 LTS
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt install -y nodejs

# dedicated app user (no sudo)
adduser --system --group --home /opt/hexprocure hexprocure
```

Create the database:

```bash
sudo -u postgres psql <<'SQL'
CREATE USER hexprocure WITH PASSWORD 'STRONG-PASSWORD-HERE';
CREATE DATABASE hexprocure OWNER hexprocure;
SQL
```

## 3. Application setup

```bash
sudo -u hexprocure -H bash
cd /opt/hexprocure
git clone https://github.com/maticijus/hexprocure.git app && cd app
npm ci
npm run build
```

### 3.1 Configuration: `/opt/hexprocure/app/.env` (chmod 600)

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | ✅ | `postgresql://hexprocure:PASSWORD@localhost:5432/hexprocure` |
| `AUTH_SECRET` | ✅ | Session signing secret. `openssl rand -hex 32`. Rotating it logs everyone out. Min 32 chars, placeholders rejected at startup. |
| `SMTP_URL` | ⚠️ rec. | e.g. `smtp://user:pass@smtp.provider.com:587`. Without it notifications are logged, not sent. |
| `SMTP_FROM` | w/ SMTP | Sender address, e.g. `procurement@yourcompany.com` |
| `APP_BASE_URL` | for reset and invitation mail | Origin of the links in password reset and invitation mails, for example `https://procure.yourcompany.com`. It is never read from request headers. Without it (or without `SMTP_URL`) no reset token is created and the invitation route answers 409. |
| `ALLOW_SELF_REGISTRATION` | first admin | In production, `POST /api/v1/auth/register` is refused unless this is exactly `true`. Set it for §3.3, then remove it. |
| `HEXPROCURE_FIRST_ADMIN_EMAIL` | first admin | With the next variable set, the app creates one ADMIN with this email at startup, only while the `users` table is empty. The email cannot be changed later. `scripts/install.sh` (§9) writes both; without Compose they replace §3.3 steps 1 and 2. |
| `HEXPROCURE_FIRST_ADMIN_PASSWORD` | first admin | Password of that account, 8 to 200 characters. Remove both variables after the first sign-in. |
| `TRUST_PROXY` | behind nginx | Set to `true` only behind a proxy that appends the real client IP as the last `X-Forwarded-For` hop (see §6). The proxy headers (`X-Forwarded-For`, then `X-Real-IP`) are read only when this is `true`. Otherwise every client shares one rate-limit bucket. |
| `HEXPROCURE_TIMEZONE` | optional | IANA time zone name (for example `Europe/Prague`) that decides what "today" is for contract status, notice deadlines and expiry alerts. Default `UTC`. An invalid name stops the app at startup. |
| `CONTRACT_ALERT_DAYS` | optional | Days before a contract notice deadline at which it counts as expiring (1 to 3650, default 60; an invalid value falls back to 60 with a warning). |
| `INTEGRATION_DISPATCH_INTERVAL_MS` | optional | Run the outbox drain inside the app every N ms (see §5.1; the dispatch cron call is then optional). Unset = off. Safe on several nodes: only one run drains at a time. |
| `EINVOICE_READ_LIMIT_MS` | optional | Longest time one e-invoice XML or PDF read may run, in milliseconds (default 5000). A whole number from 1 to 2147483647; anything else gives 5000. The wait in the queue is not counted. |
| `INTEGRATION_OCR_URL` | optional | OCR sidecar, e.g. `http://localhost:8100`. Unset = invoice intake disabled (501). |
| `DATA_DIR` | optional | Attachment storage root when `S3_BUCKET` is unset (default `.data/uploads`). Put it OUTSIDE the repo dir if you deploy by re-cloning. |
| `S3_BUCKET` | optional | Set = attachments are stored in this S3-compatible bucket instead of `DATA_DIR`. Unset = local disk, as before. |
| `S3_REGION` | with `S3_BUCKET` | Required when `S3_BUCKET` is set. |
| `S3_ENDPOINT` | optional | Endpoint URL for an S3-compatible service other than AWS. |
| `S3_FORCE_PATH_STYLE` | optional | `true` for services that need path-style addressing (MinIO-like). |
| `S3_PREFIX` | optional | Plain string put in front of every object key; include the trailing slash (`attachments/`). |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | optional | Set both or neither. Neither = the AWS SDK default credential chain. |
| `PAYMENT_DEBTOR_NAME` | for payment files | Name of the paying account written into every payment file. Without it the app starts and `POST /api/v1/payment-files` answers 409 `INVALID_STATE` with `details.rule` `DEBTOR_NOT_CONFIGURED`. |
| `PAYMENT_DEBTOR_IBAN` | for payment files | IBAN of the paying account. It must pass the pattern and mod 97 check. It is written into every payment file. |
| `INTEGRATION_CSV_DIR` | optional | Directory the CSV connector appends to: one file per UTC day and event type (`PO_CREATED-2026-10-21.csv`), header written once. Unset = CSV connector off. Compose sets it to the `csvexports` volume. Columns, in order: `event_id`, `record_type`, `reference`, `line_number`, `description`, `quantity`, `unit_price_minor`, `supplier`, `cost_center`, `currency`, `total_minor`, `issued_on`, `invoice_number`, `purchase_order`, `tax_minor`, `gross_minor`, `credited_invoice`. `tax_minor` and `gross_minor` are filled on `INVOICE_HEADER` and `CREDIT_NOTE_HEADER` rows only and are empty when a line rate is unknown. A file started before the upgrade keeps its old header until the next UTC day, while new rows already carry every column above. `credited_invoice` is filled on `CREDIT_NOTE_HEADER` rows, whose amounts are positive. Every row carries the outbox `event_id`, so an importer can dedupe a replayed file. Delivery is tracked per connector, so a retry after another connector failed does not append the rows again. |
| `INTEGRATION_WEBHOOK_URL` | optional | Push events to an external endpoint |
| `INTEGRATION_WEBHOOK_SECRET` | optional | HMAC key receivers verify (`X-HexProcure-Signature`) |
| `REDIS_URL` | optional | `redis://` or `rediss://` URL. Unset = rate limits are held in memory, per app process. Set = one rate-limit budget shared by every app node. If Redis is unreachable each node falls back to its own in-memory limits and retries every 30 seconds. See §6 and "Running more than one app instance". |
| `INTEGRATION_ENC_KEY` | for QuickBooks | AES-256-GCM key for OAuth tokens (`openssl rand -base64 32`) |
| `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` | for QuickBooks | Intuit app credentials. `QBO_SANDBOX` defaults to sandbox; set `false` for live. |
| `INTEGRATION_REDIRECT_URI` | for QuickBooks | Must match Intuit app registration |

The app reads e-invoice files in a worker thread, which adds one thread and up to 256 MB of JavaScript heap (not a bound on memory) to the app process.

The app writes these log lines about the worker:

- `E-invoice worker ended during a read <code or class>`: the worker stopped while it read a file. The import answers 400 `TIME_LIMIT` and an attached file is stored with no check result. The next read starts a new worker. A read that only runs over the time limit writes no such line.
- `E-invoice import failed EInvoiceWorkerError(<code or class>)` or `E-invoice check failed EInvoiceWorkerError(<code or class>)`: the worker could not start. The import answers 500 `INTERNAL` and an attached file is stored with no check result. The next read tries to start a worker again.

**Never commit `.env`. It contains session-signing and database secrets.**

### 3.2 Database schema

```bash
node --env-file=.env scripts/migrate.mjs   # applies all migrations in drizzle/
```

The script does not read `.env` itself, so pass it with `--env-file=.env` (or export `DATABASE_URL`). `npx drizzle-kit migrate` exits 1 silently with drizzle-kit 0.31.x, so use the script. Use `npx drizzle-kit generate` only to create new migrations after schema changes.

Do NOT run `scripts/seed.ts` in production. It creates demo accounts with a
public password.

Migration `0014_api_token_scopes` takes a short exclusive lock on `api_tokens` and `requisitions` (new columns, constraints and one index). Run it in a quiet window. It backfills every existing API token to the `legacy:full` scope, so existing tokens keep exactly the access they had.

QuickBooks keeps receiving net totals: the bill carries the net `TotalAmt` and the tax is not sent. The CSV export and the `INVOICE_APPROVED` event payload carry tax in addition (`tax_minor`, `gross_minor`, `taxMinor`, `grossMinor`). Credit notes are not sent to QuickBooks.

Migrations 0023 to 0025 each set `lock_timeout` to 5 seconds, which bounds only the wait for a lock, not the work done once it is held. Run them in a quiet window on a large `invoices` table:

- `0023_invoice_tax` adds two nullable columns and two CHECK constraints, each in its own `ALTER TABLE` (`invoice_lines`, `invoices`). Each CHECK scans its table while holding `ACCESS EXCLUSIVE`.
- `0024_auth_tokens` creates the `auth_tokens` table. Its two foreign keys take `SHARE ROW EXCLUSIVE` on `users` for a moment, which blocks writes to `users` while each statement runs; the new table is empty.
- `0025_invoice_payment` adds five columns to `invoices` (a constant default, so no table rewrite) and two CHECK constraints, each in its own `ALTER TABLE`. Each CHECK scans `invoices` while holding `ACCESS EXCLUSIVE`.

Migrations 0026 and 0027 also set `lock_timeout` to 5 seconds. The migration script sends each file as one query, so a lock taken by a statement is held to the end of its file:

- `0026_invoice_without_po` takes `ACCESS EXCLUSIVE` on `invoices`, `invoice_lines` and `budget_reservations`, fills `invoices.currency` with one `UPDATE` over every invoice row and adds foreign keys that also lock `users`, `approval_rules` and `cost_centers` against writes. An older build cannot create invoices afterwards. Run it in a quiet window, in this order: stop the app, migrate, start the new build.
- `0027_credit_notes` takes `ACCESS EXCLUSIVE` on `invoices` for two new columns (no table rewrite), a foreign key, two CHECK scans and one small index build. Run it in a quiet window.

Migration 0028 also sets `lock_timeout` to 5 seconds:

- `0028_payment_files` adds the enum value `SCHEDULED` to `invoice_payment_status`, creates the tables `supplier_bank_details`, `payment_files` and `payment_file_items` (empty) with foreign keys to `users`, `suppliers` and `invoices`, and a unique index on live payment file items per invoice. Apply it with `scripts/migrate.mjs` like the others.

Migration 0029 sets `lock_timeout` to 5 seconds, and the script sends the file as one query, so the locks it takes are held to its end. Run it in a quiet window on a large `invoices` table. Apply it with `scripts/migrate.mjs` like the others:

- `0029_invoice_close` adds the enum values `REJECTED` and `VOIDED` to `invoice_status`; five nullable columns to `invoices` (`created_by_user_id`, `approved_by_user_id`, `closed_by_user_id`, `closed_at`, `close_reason`); two to `payment_file_items` (`released_by_user_id`, `release_reason`); two to `payment_files` (`sent_at`, `sent_by_user_id`); five foreign keys to `users`; and four CHECK constraints (`invoices_closed_check`, `payment_files_sent_pair`, `payment_files_cancelled_pair`, `payment_files_sent_not_cancelled`). `invoices_closed_check` compares `status::text`, because a new enum value cannot be used in the file that adds it.
- It drops the unique index `invoice_supplier_number_uq` and creates it again as a partial index over supplier and number where `closed_at IS NULL`: a rejected or voided document gives its number back.
- Two `UPDATE` statements fill the new people columns from the audit log: `created_by_user_id` from the first audit row `CREATED` of the invoice, and `approved_by_user_id` from the last audit row `APPROVED` of an `APPROVED` invoice. A row with no such audit row (written straight into the table) keeps the column empty; the person rules then skip the rule that needs the missing fact, and the audit row of the approval or void says `enteredByUnknown` or `approverUnknown`.

Migration 0030 also sets `lock_timeout` to 5 seconds:

- `0030_requisition_lifecycle` adds the enum value `CANCELLED` to `requisition_status` and the nullable column `approvals.superseded_at`. Apply it with `scripts/migrate.mjs`, after 0029.

Migration 0031 also sets `lock_timeout` to 5 seconds:

- `0031_invoice_rule_sets` creates one new table, `invoice_rule_sets`, with a unique index that allows one active row. It changes no existing table and no existing row, and the table starts empty (no rule set is active). No step for the operator beyond running `scripts/migrate.mjs` like the others, after 0030.

Migration 0032 also sets `lock_timeout` to 5 seconds:

- `0032_einvoice_columns` adds the nullable column `attachments.einvoice_check` and the nullable column `invoice_lines.tax_category` with a CHECK constraint on the EN 16931 tax category codes. The CHECK scans `invoice_lines` while holding `ACCESS EXCLUSIVE`. Apply it with `scripts/migrate.mjs`, after 0031.

Migration 0033 sets no `lock_timeout`:

- `0033_agent_refusals` creates one empty table, `agent_refusals`, with a foreign key to `api_tokens`. Adding the key locks `api_tokens` against writes for a moment. It changes no existing row. Apply it with `scripts/migrate.mjs`, after 0032.

An install that has not run `0026` to `0033` still has them pending: run them in order, with the app stopped for `0026`.

**Payment files.** A payment file is written to the same store as uploads: `DATA_DIR`, or the bucket when `S3_BUCKET` is set. It is listed in `payment_files.storage_key`, not in `attachments`. The app does not delete a payment file once the export has committed, not even when the file is cancelled, so back it up with the uploads (§8). The schema test `src/lib/payments/pain001-xsd.test.ts` needs `xmllint` (package `libxml2-utils`) on the machine that runs the tests; the CI job installs it. The file has not been sent to a bank. The "sent" mark is set by a person and has no undo; it stops a cancel of the file, and the app does not know what the bank did with a file.

### 3.3 First login & first admin

1. In production, self-registration is off unless `ALLOW_SELF_REGISTRATION=true` is in `.env` (restart the app after setting it). The login page has no registration form, so register through the API; it always creates a `REQUESTER`:

```bash
curl -X POST https://procure.yourcompany.com/api/v1/auth/register \
  -H "content-type: application/json" \
  -H "origin: https://procure.yourcompany.com" \
  -d '{"name":"You","email":"you@yourcompany.com","password":"at-least-8-chars"}'
```

2. Promote yourself from the server:

```bash
sudo -u postgres psql hexprocure \
  -c "UPDATE users SET role='ADMIN' WHERE email='you@yourcompany.com';"
```

   With Docker Compose use `docker compose exec db psql -U hexprocure hexprocure -c "..."` instead. Then log in at `/login`.

3. As ADMIN: configure suppliers, cost centers, budgets and approval rules on the
   admin pages in the sidebar (`/admin/suppliers`, `/admin/cost-centers`,
   `/admin/budgets`, `/admin/approval-rules`). A requisition needs at least one
   supplier, one cost center and an approval rule in its currency; ordering it needs
   a budget for that cost center and month. A typical ruleset: from 0 up to 500 EUR
   approved by a manager, then from 500 EUR with no upper limit approved by Finance.

   To load existing lists in bulk, upload a CSV on the suppliers and cost centers
   pages, or post it to the import endpoints with an ADMIN API token:

```bash
curl -X POST https://procure.yourcompany.com/api/v1/suppliers/import \
  -H "authorization: Bearer $HEXPROCURE_TOKEN" \
  -H "content-type: text/csv" \
  --data-binary @suppliers.csv     # header: name,email

curl -X POST https://procure.yourcompany.com/api/v1/cost-centers/import \
  -H "authorization: Bearer $HEXPROCURE_TOKEN" \
  -H "content-type: text/csv" \
  --data-binary @cost-centers.csv  # header: name
```

   Rows are matched by name, so a file can be uploaded again after edits. The
   response lists `{ created, updated, skipped, errors }` with the line number of
   each rejected row.

   Fallback when the app is not reachable: the tables can still be filled with SQL,
   for example
   `INSERT INTO approval_rules (sequence, min_minor, max_minor, approver_role) VALUES (1, 0, 50000, 'MANAGER'), (2, 50000, NULL, 'FINANCE');`.
   SQL skips the overlap and currency checks the admin pages run.

4. Password reset and invitation links need `SMTP_URL` and `APP_BASE_URL`; set `SMTP_FROM` too. A user opens `/forgot-password`, enters the email and gets a link to `/reset-password` (valid 60 minutes, one use). An ADMIN sends an invitation from `/admin/users` (valid 7 days, one use); the invited user sets a password at `/accept-invite`. A new link voids the older unused one of the same kind. A completed reset ends every session of that user; API tokens keep working. At most 3 reset mails go to one user per rolling hour, and the reset request always answers 200, so it does not reveal whether an email exists. Without `SMTP_URL` or `APP_BASE_URL` the reset request creates no token and logs one fixed line, and sending an invitation answers 409. Links are never logged.

5. Register the other users the same way (new accounts are REQUESTER; promote team
   leads to MANAGER, accounting to FINANCE). Once everyone is registered (or invited), remove
   `ALLOW_SELF_REGISTRATION` from `.env` and restart.

## 4. Role model

Assigned via `users.role`. Rows marked "any user" are not role-checked by the API.

| Capability | REQUESTER | MANAGER | FINANCE | ADMIN |
|---|---|---|---|---|
| Create/submit requisitions | ✓ | ✓ | ✓ | ✓ (any user) |
| Approve/reject items whose rule names your role | – | ✓ | ✓ | ✓ (any step) |
| Receive goods / accept services | ✓ | ✓ | ✓ | ✓ (any user) |
| Enter invoices and credit notes | – | – | ✓ | ✓ |
| Match invoices | ✓ | ✓ | ✓ | ✓ (any user) |
| Approve order invoices and credit notes | – | – | ✓ | ✓ |
| Approve a step of an invoice without an order (not the person who entered it, not a person who decided an earlier step) | – | steps naming MANAGER | steps naming FINANCE | any step |
| Reject an invoice without an order | – | steps naming MANAGER | steps naming FINANCE | any step |
| Reject a credit note that is not approved; void an approved one (not its recorded approver) | – | – | ✓ | ✓ |
| Edit, withdraw (the requester only) or cancel a requisition (a draft: the requester or ADMIN; any other: ADMIN) | own | own | own | own; cancel a requisition with no live purchase order and not `ORDERED` or `CANCELLED` |
| Send PO to supplier | – | – | ✓* | ✓ (*UI shows the action to FINANCE and ADMIN only; the API accepts any authenticated user; SMTP must be configured) |
| Aging report (a token with `analytics:read` owned by FINANCE or ADMIN also works) | – | – | ✓ | ✓ |
| Set supplier bank details, export, download, cancel or mark as sent a payment file, release one invoice from a file marked as sent (session only) | – | – | ✓ | ✓ |
| Confirm supplier bank details (not the user who changed them) | – | – | – | ✓ |
| Dispatch integrations | – | – | ✓ | ✓ |
| Run recurring-order generation | – | – | ✓ | ✓ |
| Upload attachments | ✓ | ✓ | ✓ | ✓ |
| Delete attachments | own only | own only | own only | any |
| Promote users / configure rules | – | – | – | ✓ (via DB today) |

Each rule has a `min_minor`, an optional `max_minor` (NULL = open-ended) and an
`approver_role`. An amount matches at most one bounded band (limits inclusive; on a
shared boundary the higher band wins), plus every open-ended rule whose
`min_minor` is at or below the amount, added as later steps. Overlapping bounded
bands or mixed currencies fail when a requisition is submitted. If no rule
matches, submit fails with "No approval rule matches this amount": there is no
automatic escalation. Add an open-ended rule (for example `ADMIN` with a higher
`min_minor`) if you want final sign-off on large POs.

## 5. Process management (systemd)

`/etc/systemd/system/hexprocure.service`:

```ini
[Unit]
Description=HexProcure
After=network.target postgresql.service

[Service]
User=hexprocure
WorkingDirectory=/opt/hexprocure/app
EnvironmentFile=/opt/hexprocure/app/.env
ExecStart=/usr/bin/npm run start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now hexprocure
```

### 5.1 Scheduled jobs (cron as the hexprocure user)

Create a cron token once as an admin. It carries exactly one scope, `jobs:run`, which reaches only the two job routes below and nothing else:

```bash
curl -X POST https://procure.yourcompany.com/api/v1/auth/tokens   -H "content-type: application/json"   -H "origin: https://procure.yourcompany.com"   -H "cookie: hexprocure_session=<admin session cookie from your browser>"   -d '{"name":"cron","scopes":["jobs:run"]}'
# → {"id":"…","name":"cron","plaintext":"hxp_…"}: store it, it is shown only once
```

```cron
# drain integration outbox through every configured connector every 5 minutes
*/5 * * * * curl -s -X POST http://localhost:3000/api/v1/integrations/dispatch -H "Authorization: Bearer hxp_…" >/dev/null
# generate recurring requisitions daily at 06:00
0 6 * * * curl -s -X POST http://localhost:3000/api/v1/order-templates/run -H "Authorization: Bearer hxp_…" >/dev/null
```

Optionally, also set `INTEGRATION_DISPATCH_INTERVAL_MS` (for example `60000`) in `.env` and the app drains the integration outbox itself on that interval. The scheduler builds the connector registry from the environment on every run, so it delivers in a fresh process without any prior call to `POST /api/v1/integrations/dispatch`. The cron call above is then optional; keep it as a fallback or run it less often.

The scheduler runs inside the app process, skips a tick while the previous one is still running, and logs counts only. It is off when the variable is unset. It is safe on several app instances: each run takes one Postgres advisory lock, and a node that finds the lock taken skips the run (the route answers `busy: true` with all counts 0). See "Running more than one app instance".

Each event type can have several connectors, and every connector that handles that event type receives the event. The registry holds the CSV connector if `INTEGRATION_CSV_DIR` is set, the email connector, the QuickBooks connector if `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET` are set, and the webhook connector if `INTEGRATION_WEBHOOK_URL` is set. Delivery is tracked per connector in `integration_events.delivered_connectors`, so a retry calls only the connectors that have not succeeded yet.

The token carries the role of the admin who created it; revoke and rotate from
`GET /api/v1/auth/tokens` and `DELETE /api/v1/auth/tokens/:id` (ADMIN only) without touching cron schedules.

### 5.2 OCR sidecar (optional)

```bash
cd /opt/hexprocure/app/services/ocr
docker build -t hexprocure-ocr .
docker run -d --name hexprocure-ocr --restart unless-stopped -p 127.0.0.1:8100:8100 hexprocure-ocr
# add INTEGRATION_OCR_URL=http://localhost:8100 to .env and restart the app
```

First start downloads PaddleOCR models (~hundreds of MB). Bound to localhost only.

## 6. Reverse proxy (nginx + TLS)

```nginx
server {
    listen 80;
    server_name procure.yourcompany.com;
    return 301 https://$host$request_uri;
}
server {
    listen 443 ssl http2;
    server_name procure.yourcompany.com;

    ssl_certificate     /etc/letsencrypt/live/procure.yourcompany.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/procure.yourcompany.com/privkey.pem;

    client_max_body_size 10304k;       # the app body cap: 10 MiB plus 64 KiB

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

```bash
certbot --nginx -d procure.yourcompany.com
```

E-invoice import (`POST /api/v1/invoices/import`): the file cap is 5 MiB for XML and 10 MiB for a PDF, and the request body cap is 10 MiB plus 64 KiB (10,551,296 bytes). The route needs a `Content-Length` header and answers 411 without one, so a proxy in front must not forward uploads chunked. A reverse proxy should refuse a body above the cap, because the app reads the whole declared body before it answers, also for a 403 or a missing session. The `client_max_body_size 10304k;` in the example above is that cap.

Cookies are `SameSite=Lax`. The proxy must send `X-Forwarded-Proto` (the nginx example above does): without it the cookies of a proxied HTTPS install have no `Secure` attribute. Over plain HTTP they are set without it. The proxy must send `https` only for requests that reached it over HTTPS. Use one address: after a sign-in over HTTPS a browser does not accept the cookie of the same host over plain HTTP.
Set `TRUST_PROXY=true` in `.env` so rate limits apply per client IP. The app port must not be reachable except through that proxy (bind to `127.0.0.1` or firewall it): with `TRUST_PROXY=true` the app trusts the last `X-Forwarded-For` hop, so a caller who reaches the port directly can pick any value and get a fresh rate-limit budget per request, with or without Redis. Without it every client shares one bucket. With it the client is the right-most `X-Forwarded-For` hop, else `X-Real-IP`, if the value is a valid IP address. Limits per
minute and per client: 10 for login and register (`RATE_LIMIT_AUTH_PER_MIN`),
60 for API writes (`RATE_LIMIT_MUTATION_PER_MIN`), 300 for API reads, GET and
HEAD (`RATE_LIMIT_READ_PER_MIN`). The Playwright suite raises the auth limit
for its own web server only.
By default they are held in memory, per app process: behind N app nodes a client gets up to N times each limit, and a restart resets the counters. Set `REDIS_URL` to share one budget across nodes; the limits are then kept in Redis (use a dedicated instance or database number, with `maxmemory-policy volatile-ttl`). With `REDIS_URL` set, `TRUST_PROXY=true` is required in practice: without it every client is one bucket for the whole cluster and one anonymous client can lock every user out of login. The app logs a warning at startup in that case. Details, outage behaviour and operator notes: [docs/rate-limiting.md](rate-limiting.md).
Set `INTEGRATION_REDIRECT_URI=https://procure.yourcompany.com/api/v1/integrations/qbo/callback`
when enabling QBO.
The production redirect URI and the steps to go live are in [docs/qbo-live-runbook.md](qbo-live-runbook.md).

## Running more than one app instance

Redis (`REDIS_URL`) solves one problem: the rate limits. Every node counts login, API read and API write requests in one shared budget, so a client cannot get N times the limit behind N nodes, and a restart or a deploy does not reset the counters. Code path: `src/proxy.ts` and `src/app/api/v1/auth/login/route.ts` call `src/lib/api/rate-limit.ts`, which uses `src/lib/api/redis-limiter.ts`.

What makes the other parts multi-node:

- **Dispatch scheduler.** Every run of `dispatchPendingEvents` (the `INTEGRATION_DISPATCH_INTERVAL_MS` timer and `POST /api/v1/integrations/dispatch`) starts with `pg_try_advisory_xact_lock` and holds it for the whole run. A node that does not get the lock returns `busy: true`. The recurring-requisition run (`POST /api/v1/order-templates/run`) takes a blocking advisory lock first, so overlapping runs queue and the second one creates no second draft. No migration and no variable is needed.
  - Delivery is at least once per connector. If a node dies mid-run, Postgres frees the lock when it notices the session is gone; the event stays `PENDING`, connectors already recorded in `delivered_connectors` are skipped on the next run, and a connector that delivered but was not yet recorded delivers again. A mail can repeat and a CSV row can repeat with the same `event_id`.
  - Two Postgres settings matter. Set `idle_in_transaction_session_timeout` above the longest whole dispatch run (up to 100 events), not above one delivery: the lock connection sits idle in a transaction for the whole run, and a shorter timeout ends the lock early. Set TCP keepalive (`tcp_keepalives_idle`, `tcp_keepalives_interval`, `tcp_keepalives_count`) so Postgres notices a node that vanished without closing its connection; a hung node holds the lock until its session ends.
- **Uploads.** Set `S3_BUCKET` and `S3_REGION` (see §3.1) and every node reads and writes the same bucket. The object key is `S3_PREFIX` plus the UUID stored in `attachments.storage_key`. Files uploaded before the switch stay on disk: copy each `DATA_DIR/<uuid>` to the bucket as `<S3_PREFIX><uuid>` (no copy tool ships). The S3 path has been run against an S3 mock and unit tests only, not against a real provider; try it on a staging bucket first. Without `S3_BUCKET`, `DATA_DIR` must be shared storage that all nodes mount, or keep one node.

This stays single-node:

- **CSV directory.** The CSV connector appends to files in `INTEGRATION_CSV_DIR` (`src/lib/integrations/csv.ts` appends, `src/lib/integrations/registry.ts` builds the connector from the environment). Only one node appends at a time, but the node changes from run to run, so all nodes need the same shared mount. The S3 store does not cover it.

Redis Cluster and Sentinel are not supported, and there is no switch to fail closed during a Redis outage.

Also set `TRUST_PROXY=true` on every node and give each HexProcure deployment its own Redis database number (`redis://host:6379/2`).

## 7. Post-deploy smoke test (5 minutes)

1. `curl -I https://procure.yourcompany.com/login` → 200
2. Register your account and promote it to ADMIN (§3.3); log in.
3. As ADMIN, open the admin pages and create the test data: `/admin/approval-rules` (ADMIN only), `/admin/cost-centers` (ADMIN only), `/admin/suppliers` and `/admin/budgets` (ADMIN or FINANCE), with a budget for the current month. §3.3 step 3 describes each page and has the SQL fallback for an unreachable app.
4. As a second (REQUESTER) account: create + submit a requisition → approver receives email (check SMTP).
5. Approve → order → verify budget reservation appears; download `/pdf`.
6. Upload an attachment to the requisition; download it back.
7. Trigger dispatch manually → confirm outbox drains (`integration_events.status='DELIVERED'`).
8. If SMTP and `APP_BASE_URL` are set: open `/forgot-password`, request a reset for a test user, open the mailed link, set a new password and log in with it. The reset request always shows the same answer, so check the mailbox, not the page.
9. If OCR enabled: upload a PDF invoice → expect a draft response (first call is slow while models load).

## 8. Backups, updates, rollback

**Backups (daily cron, root):**

```bash
0 2 * * * sudo -u postgres pg_dump hexprocure | gzip > /var/backups/hexprocure-$(date +\%F).sql.gz
# attachments:
0 2 * * * tar czf /var/backups/hexprocure-files-$(date +\%F).tgz /opt/hexprocure/app/.data/uploads
# keep 30 days:
30 2 * * * find /var/backups -name 'hexprocure-*' -mtime +30 -delete
```

**Updating:** the app is stateless except `.env`, `DATA_DIR`, and the database.

```bash
cd /opt/hexprocure/app
sudo -u hexprocure git pull
sudo -u hexprocure npm ci
systemctl stop hexprocure
sudo -u hexprocure node --env-file=.env scripts/migrate.mjs
sudo -u hexprocure npm run build
systemctl start hexprocure
```

**Rollback:** `git checkout <previous-tag-or-sha>`, rebuild, restart.
Migrations are forward-only: restore the DB dump taken before the update if a
migration must be undone. Stop the app during a restore, and leave the two
`HEXPROCURE_FIRST_ADMIN_` variables unset: on a database without users the app would
create an ADMIN that collides with the users of the dump.

## 9. Alternative: Docker Compose

Replaces §2 (server prep), §3 (application setup) and §5 (process management).
You still need §4 (role model), §6 (reverse proxy, point it at
`localhost:3000`), §7 to §8 and §10.

### 9.1 Prerequisites

- git
- Docker Engine and Compose v2, in a version that has
  `docker compose up --wait` (the script checks this)
- Port 3000 free for the app. For another host port set `APP_PORT` in `.env`,
  or in the shell for the install: the script then writes it to `.env`. Behind a
  reverse proxy on the same host use `APP_PORT=127.0.0.1:3000`: the port then
  answers on this host only

### 9.2 Install

```bash
git clone https://github.com/maticijus/hexprocure.git && cd hexprocure
sh scripts/install.sh
```

The script asks for the ADMIN email. **The email is permanent**: no page changes
it later, and `/forgot-password` sends mail to it, so give a real address.
Without a terminal set `HEXPROCURE_FIRST_ADMIN_EMAIL` in the shell; otherwise the
account is `admin@example.com`, which gets no mail. The script:

- writes `AUTH_SECRET`, `HEXPROCURE_FIRST_ADMIN_EMAIL` and
  `HEXPROCURE_FIRST_ADMIN_PASSWORD` to `.env` (mode 600). It generates the
  secret and the password. It keeps every setting you wrote, also your own first
  ADMIN values;
- builds and starts Postgres, the one-shot migration and the app, then waits
  for `/api/health` and for the account;
- prints the URL, the email and the generated password. It prints the password
  once; it also stays in `.env`.

To choose the first password yourself, write `HEXPROCURE_FIRST_ADMIN_PASSWORD` to
`.env` before the install; unlike the email, the script does not read it from the
shell. It must not hold a space, `$`, `#`, a quote or a backslash, because Compose
can change such a value.

It stops with one `install:` line and changes nothing when it cannot read `.env`
for certain, for example with two `AUTH_SECRET` lines or `export AUTH_SECRET=`.

**A second run.** With an `AUTH_SECRET` in `.env` the script prints
`already installed`, sets `.env` to mode 600 and runs
`docker compose up -d --build --wait`. It writes no new sign-in. After a `git pull`
this rebuilds the app and applies new migrations while the old app still runs,
so update with the command in §9.4 instead.

**A database that already has users.** No account is created, and the script
writes no first ADMIN lines.

**The first ADMIN step.** The app creates the ADMIN at startup, only while the
`users` table is empty; deactivated users count. The step runs beside startup and
never holds up the site. If the database does not answer, the app tries
again every few seconds and logs `[first-admin] database error, retrying:` with
the error code. If the email or the password is refused, it logs
`[first-admin] no account created:` with the reason and stops trying: correct
`.env` and run `docker compose up -d`.

After the first sign-in:

1. Change the password (§9.3).
2. Delete the two `HEXPROCURE_FIRST_ADMIN_` lines from `.env` and run
   `docker compose up -d`. Until then the password is in the environment of the
   containers, and an emptied database gets the account again with it.
3. Add a second user on the Users page: another person has to approve what this
   ADMIN enters.

`SMTP_URL`, `APP_BASE_URL` and other settings go into `.env` (§3.1), then run
`docker compose up -d`. Compose sets `DATABASE_URL` itself. For non-default
Postgres credentials set `POSTGRES_USER`, `POSTGRES_PASSWORD` and
`POSTGRES_DB` in `.env` before the first start. Compose also sets
`INTEGRATION_DISPATCH_INTERVAL_MS=60000`, so the dispatch cron line from §5.1
is optional. Keep the recurring-order line and run it on the host against
`localhost:3000` (or your `APP_PORT`).

**OCR (optional).** Add both lines to `.env`, then run
`docker compose up -d --build`:

```bash
COMPOSE_PROFILES=ocr
INTEGRATION_OCR_URL=http://ocr:8100
```

An install that used OCR before this profile existed needs the same two lines.
Compose no longer sets `INTEGRATION_OCR_URL` itself, so a value already in `.env`
now reaches the app: `http://localhost:8100` from §3.1 does not work inside a
container. If you do not want OCR any more, remove the old container once with
`docker compose --profile ocr rm -sf ocr`.

### 9.3 Change the ADMIN password

The app has no page where a signed-in user changes their own password. With
`SMTP_URL` and `APP_BASE_URL` set and a real address on the account, use
`/forgot-password`. Without mail, run these two blocks one after the other in the
install directory. The first reads the new password without showing it:

```bash
stty -echo; read -r NEW_PASSWORD; stty echo
```

The second stores it and signs the account out everywhere. Set `EMAIL` to the
address of the account:

```bash
printf '%s' "$NEW_PASSWORD" | docker compose exec -T -e EMAIL=you@yourcompany.com app node -e '
const { randomBytes, scryptSync } = require("crypto"), { Client } = require("pg");
const password = require("fs").readFileSync(0, "utf8"), salt = randomBytes(16).toString("hex");
if (password.length < 8 || password.length > 200) throw "The password must have 8 to 200 characters";
const hash = `scrypt:${salt}:${scryptSync(password, salt, 64).toString("hex")}`;
const db = new Client(process.env.DATABASE_URL);
db.connect()
  .then(() => db.query(`WITH u AS (UPDATE users SET password_hash = $1 WHERE email = lower($2) RETURNING id),
    s AS (UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM u))
    SELECT id FROM u`, [hash, process.env.EMAIL]))
  .then((r) => { console.log(r.rowCount ? "Password changed" : "No user has this email"); return db.end(); });
'; unset NEW_PASSWORD
```

It must print `Password changed`.

### 9.4 Data & lifecycle

| Volume | Contents | Survives `down` |
|---|---|---|
| `pgdata` | database | yes |
| `uploads` | attachments (mounted at the default `DATA_DIR`, `/app/.data/uploads`) | yes |

```bash
docker compose logs -f app     # troubleshoot
git pull && docker compose build && docker compose stop app && docker compose up -d   # update
docker compose down            # keeps volumes; add -v to wipe everything
```

Backups: `docker compose exec -T db pg_dump -U hexprocure hexprocure > backup.sql`
(replaces the bare-metal pg_dump in §8). Keep a copy of `.env` with it, in a safe
place: `INTEGRATION_ENC_KEY` decrypts the stored integration tokens.

**Restore on a new host.** Do not run `scripts/install.sh` first: it creates an
ADMIN, and the users of the backup then collide with it or sit beside it. Clone
the repository, copy the old `.env` and `backup.sql` into it, then start only the
database, load the dump into the empty database and start the app:

```bash
docker compose up -d --wait db &&
docker compose exec -T db psql -U hexprocure -d hexprocure -v ON_ERROR_STOP=1 --single-transaction -q < backup.sql &&
docker compose up -d --build --wait
```

If `psql` reports an error, nothing was loaded and the app is not started; the usual
cause is a database that was not empty. The app must stay stopped during a restore.
With users in the database it creates no first ADMIN. These steps restore the
database only: copy the attachments in the `uploads` volume separately, otherwise
they are missing.

## 10. Security checklist before go-live

- [ ] `.env` chmod 600, owned by `hexprocure`, never committed
- [ ] `ALLOW_SELF_REGISTRATION` removed from `.env` after the users exist
- [ ] First ADMIN password changed and both `HEXPROCURE_FIRST_ADMIN_` lines removed from `.env`
- [ ] Strong unique `AUTH_SECRET`; separate `INTEGRATION_ENC_KEY` when QuickBooks is enabled
- [ ] Postgres listens on localhost only (`listen_addresses = 'localhost'`)
- [ ] ufw: only 22/80/443 open; OCR (8100) bound to 127.0.0.1; with Compose the app port is published on all interfaces, so keep `APP_PORT` closed at the network firewall
- [ ] Demo seed data absent; demo users deleted if ever seeded on prod copy
- [ ] Unattended-upgrades enabled; SSH key-only auth
- [ ] Backup restore rehearsed once (a backup you haven't restored is a rumor)

## Demo instance

A throwaway copy with the demo data and four public logins, apart from a normal
install on the same host: its own Compose file (`compose.demo.yaml`), project
(`hexprocure-demo`), database and volumes. It reads no `.env` and creates no
first ADMIN. Never put real data in it: every reset truncates every table.

Start it, and later reset it, with the same command:

```bash
sh scripts/demo-reset.sh
```

The first run writes `.env.demo` with a generated `AUTH_SECRET`; every run sets
its mode to 600. Each run builds the images, stops the app, empties the uploads
volume, reseeds the database and starts the app. If the build fails, the running
demo stays as it was. If the seed fails, the app stays stopped. The app answers
on `127.0.0.1:3100`; set `HEXPROCURE_DEMO_PORT` in `.env.demo` for another port.
Behind a reverse proxy (§6) also set `TRUST_PROXY=true` in `.env.demo`, or all
visitors share one rate limit. Without `REDIS_URL` the limit counts each full
address, so a visitor with an IPv6 network can get past it by changing address:
set `REDIS_URL` too, or limit by network at the proxy.

Only one run works at a time: a second one stops with a message. The lock is the
folder `.env.demo.lock`. If a run was killed, the lock stays; the next run takes
it over after two hours, or you remove the folder.

The script refuses when containers of the project `hexprocure-demo` were made
from another Compose file. That happens when a normal install sits in a folder
named `hexprocure-demo`: rename that folder or give the install its own project
name. A new name does not move the data: the volumes stay `hexprocure-demo_pgdata`
and `hexprocure-demo_uploads`, also when that install is down, the script does not
see them, and the demo would start on them, so back up, restore under the new name
and remove the old volumes first.

Nightly reset from cron. Keep the log outside the checkout: a file that changes
in there makes Docker build the app again on every run.

```cron
15 3 * * * cd /path/to/hexprocure && sh scripts/demo-reset.sh >> "$HOME/hexprocure-demo-reset.log" 2>&1
```

`app` may use 1 CPU and 1 GiB of memory, `db` 1 CPU and 512 MiB, and each keeps
at most 30 MB of logs. The size of the database is not limited: visitors can
still add data until the next reset, so give a public demo its own disk or its
own host. Measured with one address that used seven groups of routes at their
limits: about 23 MB in one minute, which would be 1.4 GB an hour. More addresses
add more.

What `HEXPROCURE_DEMO=1` does:

- shows a banner on every page and the four logins on the login page;
- answers 403 `DEMO_MODE` to: attachment upload, API token creation and
  revocation, self-registration, password reset, invitations, user changes,
  session revocation, OCR extraction, sending a purchase order, QuickBooks
  connect and disconnect, the integration dispatch route, and the run of due
  recurring orders (creating a recurring order stays on);
- turns mail, the webhook, CSV and QuickBooks connectors, OCR, LLM extraction and
  S3 off, whatever `.env.demo` holds;
- answers 413 to a changing API request over 32 KiB (8 KiB for a recurring order),
  and 411 to one that is sent chunked or whose `Content-Length` is not a plain
  number; a request without a body passes. The e-invoice import and the three CSV
  imports keep their own caps (10 MiB and 1 MiB). An imported invoice with more
  than about 120 lines can therefore be read but not saved in the demo, and a
  sourcing event with 30 lines of 500 characters is too large when most of them
  are not ASCII;
- lets the e-invoice import through only while the visitor has made fewer than
  10 calls to `/api/v1/invoices` in the last minute, a CSV import only after fewer
  than 2 calls to the same group (`/api/v1/suppliers`, `/api/v1/cost-centers`,
  `/api/v1/categories`), and the purchase order PDF only after fewer than 5 calls
  to `/api/v1/purchase-orders`.

Everything else stays on, including approval rules and budgets: a visitor can
change them until the next reset.

## Verify a release image

The commands below were run on 2026-12-24 against the test image `0.5.0-rc.1`.
Both passed for that version, and both failed with the pattern of another version.
They were run again on 2026-12-25 against `0.5.0`, with the same result.
The image also started against an empty database and answered the health check.
0.5.0 is the first release with a signed image.

A release built by the release workflow (`.github/workflows/release.yml`) has
three things: the app image `ghcr.io/maticijus/hexprocure:<version>`, a keyless
Sigstore signature on its digest, and an SBOM in two SPDX files. Both files are
attested to the digest and are also attached to the GitHub release. The image is
built for linux/amd64 only. All of this covers the app image only. The OCR
sidecar image is not published, not signed and has no SBOM here.

The release workflow does not wait for `ci.yml` and does not check that the
tagged commit is on main, so tag only a main commit with green checks. A tag
ruleset on `v*` in the repository settings limits who can create, move or delete
such a tag.

The very first push of a new package can be refused with `denied` while GitHub
creates it; running the failed job again worked (seen once, 2026-12-24).

What the two SBOM files list:

- `hexprocure.spdx.json` is made by Syft from the built image. It lists the
  Alpine packages and the npm packages that are in the image as files with their
  own `package.json`. It does not list npm packages that Next.js bundles into
  the server code, for example `drizzle-orm`, `fast-xml-parser` and
  `nodemailer`.
- `hexprocure-npm.spdx.json` is made by `npm sbom` from `package-lock.json`,
  without dev dependencies. It lists production npm packages, bundled or not. It
  is not made from the image, so it also lists optional packages for other
  platforms. npm leaves out a production package that a dev dependency needs
  too, for example `tslib` and `pg-protocol`; look for those in the first file.

This was checked on 2026-12-23 against the files and the server code of a local
build, not against a published image. In that build every npm package found in
the server code was in one of the two files. The browser code was not checked.
If a package is in neither file, look in `package-lock.json` of the release tag
before you conclude that it is not used.

You need [cosign](https://github.com/sigstore/cosign) 3.1.6 or newer and the
[GitHub CLI](https://cli.github.com/) after `gh auth login`. If the registry
refuses an anonymous pull, run `docker login ghcr.io` first with a token that
has `read:packages`.

Replace the version in both places: `0.6.0` in `IMAGE` and `0\.6\.0`, with the
backslashes, in `SIGNER`:

```bash
IMAGE=ghcr.io/maticijus/hexprocure:0.6.0
SIGNER='(?i)^https://github\.com/maticijus/HexProcure/\.github/workflows/release\.yml@refs/tags/v0\.6\.0$'

# 1. the signature
cosign verify "$IMAGE" \
  --certificate-identity-regexp "$SIGNER" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# 2. the attestations of the two SBOM files
gh attestation verify "oci://$IMAGE" \
  --repo maticijus/HexProcure \
  --predicate-type https://spdx.dev/Document/v2.3 \
  --cert-identity-regex "$SIGNER" \
  --format json \
  --jq '.[].verificationResult.statement.predicate.creationInfo.creators[] | select(startswith("Tool:"))'
```

The pattern accepts only a signature made by a run of the tag of that version,
so an image of another version or of a branch does not pass.

A pass exits 0. `cosign` prints `Verification for <image> --`, the list of
checks it did (the claims, the transparency log, the certificate) and a JSON
record. That record holds `critical.image.docker-manifest-digest`: deploy
`ghcr.io/maticijus/hexprocure@<that digest>`, not the tag, to run exactly what
you verified. A rerun of a release run can replace the digest behind a version
tag, which is one more reason to deploy by digest. `gh` prints the tools that
made the attested files: one line starts with `Tool: syft-` and one with
`Tool: npm/cli-`. If one of the two is missing, that SBOM file is not attested,
although `gh` still exits 0. A failure exits non-zero.
