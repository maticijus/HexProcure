# Automated check of 44 page loads on 2026-12-23

This page records what one automated scan ran and what it reported. It says nothing beyond that and the open point noted under Result.

## Engine and options

- axe-core 4.14.1 through `@axe-core/playwright` 4.14.1, in Playwright Chromium.
- Production build, viewport 1280 x 900, English texts, demo data (`src/lib/demo/demo-seed.ts`) plus one draft requisition.
- Rules selected by the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and `best-practice`. The tags name the standard the rules are sourced from.
- Five more rules enabled by id: `label-content-name-mismatch`, `p-as-heading`, `td-has-header`, `table-fake-caption`, `css-orientation-lock`.
- No rule is switched off and no element is excluded.

## Result

44 page loads, 0 violations, 0 results marked "incomplete".

Open automated findings in this scan: none.

Open point outside the 44 page results, found on 2026-12-23 and not fixed: at 375 px the rule `scrollable-region-focusable` reports `/dashboard` (a scroll area that the keyboard does not reach).

## Pages and roles

The 44 loads are 39 page files. Five of them were loaded a second time under another role.

Signed out: `/login`, `/forgot-password`, `/reset-password#token=...`, `/accept-invite#token=...`. The last two show the password form for any token value; the run used a made-up one, so no token was sent.

ADMIN: `/dashboard`, `/requisitions`, `/requisitions/new`, `/requisitions/:id`, `/requisitions/:id/edit`, `/approvals`, `/purchase-orders`, `/purchase-orders/:id`, `/invoices`, `/invoices/new`, `/invoices/:id`, `/invoices/payments`, `/suppliers`, `/suppliers/:id`, `/contracts`, `/contracts/new`, `/contracts/:id`, `/contracts/:id/edit`, `/sourcing`, `/sourcing/new`, `/sourcing/:id`, `/recurring`, `/analytics`, `/analytics/aging`, `/attachments`, `/categories/:id`, `/admin/users`, `/admin/suppliers`, `/admin/cost-centers`, `/admin/budgets`, `/admin/approval-rules`, `/admin/categories`, `/admin/invoice-rules`, `/admin/agent-tokens`, `/admin/audit-log`.

REQUESTER: `/dashboard`, `/requisitions/new`.

MANAGER: `/approvals`.

FINANCE: `/invoices`, `/invoices/payments`.

`/requisitions/:id` opened a demo requisition with a decided approval; `/requisitions/:id/edit` opened the draft.

Not covered: the root path `/` only redirects and was not loaded.

## Scanned without rows

The demo data leaves some lists empty, so the rows of these pages were not checked:

- `/approvals` (ADMIN and MANAGER): no pending approval.
- `/recurring`: no template.
- `/invoices/payments` (ADMIN and FINANCE): no payment file in the files table.
- `/admin/invoice-rules`: no rule table.
- `/suppliers/:id`: no open purchase order and no RFQ invitation.
- `/categories/:id`: no contract and no open RFQ.

## Rules that ran and passed

A rule is listed when it passed on at least one page. Rules that found nothing to test on any page are not listed.

`aria-allowed-attr`, `aria-allowed-role`, `aria-conditional-attr`, `aria-deprecated-role`, `aria-hidden-body`, `aria-hidden-focus`, `aria-progressbar-name`, `aria-prohibited-attr`, `aria-required-attr`, `aria-roles`, `aria-valid-attr`, `aria-valid-attr-value`, `autocomplete-valid`, `avoid-inline-spacing`, `button-name`, `bypass`, `color-contrast`, `css-orientation-lock`, `document-title`, `empty-heading`, `empty-table-header`, `form-field-multiple-labels`, `heading-order`, `html-has-lang`, `html-lang-valid`, `label`, `label-title-only`, `landmark-main-is-top-level`, `landmark-no-duplicate-banner`, `landmark-no-duplicate-main`, `landmark-one-main`, `landmark-unique`, `link-in-text-block`, `link-name`, `list`, `listitem`, `meta-viewport`, `meta-viewport-large`, `nested-interactive`, `p-as-heading`, `page-has-heading-one`, `region`, `scope-attr-valid`, `scrollable-region-focusable`, `select-name`, `table-duplicate-name`, `table-fake-caption`, `target-size`, `td-has-header`, `td-headers-attr`, `th-has-data-cells`, `valid-lang`.

## What an automated check does not cover

- A keyboard walk: focus order, visible focus, traps.
- Use with a screen reader.
- States behind a click or a submit: opened panels, edit forms reached by a query parameter, form errors, confirm steps.
- Narrow viewports, zoom and text resizing.
- Other languages and other data, including the rows named above.
- Whether a text, label or heading makes sense to a reader.

## How to rerun it

The spec `tests/e2e/a11y.spec.ts` is part of the Playwright suite. It needs `.env.e2e` pointing at a throwaway database whose name starts with `hexprocure_e2e` (the suite refuses any other name): it empties that database, loads the demo data and afterwards restores the plain e2e seed.

```sh
npm run build
npx playwright test a11y
```

The run prints one line per page, the engine version, and the lists of passed and incomplete rules. It fails on any violation. This page is written by hand from that output: update the date and the lists when you rerun it.
