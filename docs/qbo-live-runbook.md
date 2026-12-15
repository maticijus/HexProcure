# QBO live smoke runbook

How to run the QuickBooks Online contract smoke (`tests/live/qbo-live.test.ts`) against a real Intuit sandbox company, and what changes for production. Intuit facts below carry a source URL and the date they were read (2026-12-15). Anything not found in a primary source is marked "not verified".

## 1. Env contract

| Name | Where it comes from | Secret |
|---|---|---|
| `QBO_CLIENT_ID` | Intuit developer portal: app, Keys and credentials, Development | no (treat as private) |
| `QBO_CLIENT_SECRET` | same page, "Show Credentials" | yes |
| `QBO_LIVE_REALM_ID` | Realm ID of the sandbox company, shown by the OAuth 2.0 Playground after "Get authorization code" | no |
| `QBO_LIVE_REFRESH_TOKEN` | Refresh token from the Playground "Get tokens" step | yes |
| `INTEGRATION_ENC_KEY` | You generate it: `openssl rand -base64 32` | yes |
| `QBO_SANDBOX` | Leave unset or `true`. `false` makes the smoke refuse to run | no |
| `QBO_LIVE_REQUIRED` | Set `1` or `true` to turn a skip into a failure (CI, release checks) | no |

`DATABASE_URL` comes from `.env.test`, unless your shell already exports one (the shell wins). The smoke truncates that database, so it refuses to run unless the database name starts with `hexprocure_test`. A dev database URL in the shell fails the run before any query.

## 2. `.env.qbo-live` template

Create `.env.qbo-live` in the repo root. It is gitignored. `vitest.live.config.ts` loads it after `.env.test`; a variable already set in the shell or in `.env.test` wins.

```bash
QBO_CLIENT_ID=
QBO_CLIENT_SECRET=
QBO_LIVE_REALM_ID=
QBO_LIVE_REFRESH_TOKEN=
INTEGRATION_ENC_KEY=
```

Do not paste real values into this file anywhere that is committed or shared.

## 3. Steps from zero

1. Create an Intuit developer account and sign in at https://developer.intuit.com.
2. Create an app and select the QuickBooks Online Accounting scope. Source: https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0 (Step 1).
3. Sandbox company: a developer profile gets one automatically. More: My Hub, Sandboxes, Add (up to 10, valid two years, region cannot be changed). Source: https://developer.intuit.com/app/developer/qbo/docs/develop/sandboxes/manage-your-sandboxes.
4. Client ID and secret: open the app, Keys and credentials, Development, turn on Show Credentials. Same source as step 3.
5. Realm ID and refresh token: open the OAuth 2.0 Playground, pick the sandbox company in "Select app", select the accounting scope, "Get authorization code" (it shows the authorization code and Realm ID), then "Get tokens" (the response holds the refresh token). Source: https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0-playground.
6. Generate `INTEGRATION_ENC_KEY` with `openssl rand -base64 32`.
7. Put the five values in `.env.qbo-live` (section 2).

## 4. Run and read the result

```bash
npm run test:qbo-live
```

| Outcome | What you see | Exit |
|---|---|---|
| Pass | One test passes: token refreshed, vendor resolved, PO pushed once, second dispatch skipped | 0 |
| Skip | `QBO live smoke SKIPPED: missing env <names joined by ", ">`, no database query | 0 |
| Skip made a failure | Same names, with `QBO_LIVE_REQUIRED=1` | non-zero |
| Refusal | `Refusing to run the smoke against live QBO` when `QBO_SANDBOX=false`, no HTTP call | non-zero |
| Refusal | `Refusing to run the smoke: DATABASE_URL must name a hexprocure_test* database`, no query | non-zero |

The smoke never prints a token and code never writes secrets to disk.

## 5. Refresh token rotation

Source read 2026-12-15: https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0 (Steps 12, 15, 17).

What Intuit says:
- Refresh tokens have a rolling expiry of 100 days. Always store the latest `refresh_token` from the most recent response and use it for the next request.
- A refresh response carries a `refresh_token`; the example shows `x_refresh_token_expires_in` 8640000 s (100 days) and `x_refresh_token_hard_expires_in` 157680000 s (five years).
- After 100 days or on expiry the user must authorize again.
- Whether Intuit invalidates the previous refresh token immediately when a new one is issued: not verified. The page does not say.

What this means for the smoke:
- The smoke loads `QBO_LIVE_REFRESH_TOKEN` into the test database as an encrypted connection with an already expired access token, so the first call refreshes. The connector stores any new refresh token in the test database only (`getValidAccessToken` in `src/lib/integrations/qbo-connection.ts`).
- The next run truncates that database, and the smoke does not print or save the new token. Your env value is therefore the old token.
- Before a second run: get a fresh refresh token from the Playground (section 3, step 5) and update `QBO_LIVE_REFRESH_TOKEN`. If the previous run succeeded and a rerun fails with an expired connection or an HTTP 400 on refresh, this is the cause. Do not reuse a token from an earlier run on the assumption that it stays valid.
- Never run two smokes at once with the same token.

## 6. Production OAuth

1. Public HTTPS redirect URI for your deployed host. Intuit's OAuth page says the `redirect_uri` in the authorization request must match the URI you registered, including casing, scheme and trailing slash (same source as section 5, Step 8). That HTTPS is mandatory for production redirect URIs: not verified on the pages read; the production publish steps ask for host domain, launch, disconnect and connect/reconnect URLs.
2. Register that URI exactly in the Intuit app (Keys and credentials, Production).
3. Set `INTEGRATION_REDIRECT_URI=https://<host>/api/v1/integrations/qbo/callback` in the app environment (see `docs/deployment.md`).
4. Set `QBO_SANDBOX=false`. The connector then uses `https://quickbooks.api.intuit.com`. This is a production switch: the smoke refuses it.
5. Use production `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET`, not the development ones.
6. What Intuit requires before production keys work. Source read 2026-12-15: https://developer.intuit.com/app/developer/qbo/docs/go-live/publish-app.
   - Fill in App Details for Production: contact email, End User License Agreement and Privacy Policy URLs, host domain, launch URL, disconnect URL, connect/reconnect URL, up to four categories, regulated industries, hosting regions.
   - Try connect, disconnect and reconnect against a sandbox company first.
   - Review your developer account profile.
   - Complete the App Assessment Questionnaire (Keys and credentials, Production, Compliance). The "Show Credentials" switch for production appears only after it is approved.
   - Review app name and icon under Settings.
   - Time for approval: not verified.
