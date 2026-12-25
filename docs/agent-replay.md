# Replay: an agent under limits

HexProcure lets you give a software agent its own API token with spending limits. The agent reads and writes purchase requests through the MCP server in `services/mcp`. Inside the limits the app approves and orders on its own. Outside them a person decides.

The replay is one command that shows this end to end on demo data. It starts the app, plays the agent through the real MCP server, plays the persons over HTTP, and checks each of 11 steps.

## What it shows

- A token may buy 500 EUR per order and 1,000 EUR per day without a person.
- Two requests (400 and 450 EUR) are approved automatically and get a purchase order.
- A third request (300 EUR) would pass the daily limit. It is not ordered, and the result says why (`OVER_DAILY_LIMIT`).
- The agent token tries to approve and gets 403. A manager signs in and approves.
- The audit log separates the actions of the token from the approval by the manager.
- The activity of the token, in the API and on the page, holds what it did, what went to a person and what was refused.

## What it does not show

- No language model takes part. The script decides which tools to call, so the run says nothing about how a model behaves.
- It covers one token, one manager, one currency and this one path. Concurrent requests, budgets that run out, other roles and other refusals are not part of it.
- The data is demo data on a local server. It is not a security test and not a load test.
- The checks look at the answers of the app, not at the database.

## Run it

You need Node 22 or later, a PostgreSQL 16 and an empty database with `demo` in its name. **The command deletes all data in that database.**

If you have Docker, this starts such a database (if port 5432 is taken, change the first number and the port in `DATABASE_URL`):

```bash
docker run -d --name hexprocure-replay -e POSTGRES_PASSWORD=replay -e POSTGRES_DB=hexprocure_demo -p 127.0.0.1:5432:5432 postgres:16
```

Put these lines in `.env` in the repository root, with your own values:

```bash
DATABASE_URL=postgresql://postgres:replay@localhost:5432/hexprocure_demo   # the database above
AUTH_SECRET=                # at least 32 random characters: openssl rand -hex 32
INTEGRATION_ENC_KEY=        # 32 random bytes in base64: openssl rand -base64 32
HEXPROCURE_DEMO_SEED=1      # confirms that the database may be wiped
```

Then:

```bash
npm ci && node --env-file=.env scripts/migrate.mjs                # install and create the tables
npm run build && (cd services/mcp && npm ci --ignore-scripts && npm run build)   # the two builds
npm run replay:agent                                               # the replay
```

The server listens on port 3099; set `REPLAY_PORT` for another one. The exit code is 0 when all 11 steps pass. At the first failed step the run stops, prints a `FAILED` line with what was expected and what came, and exits with 1.

The token of the agent is created by the seed, kept in memory and handed to the driver in its environment. It is not written to a file or printed.

## Output of one run

```text
ok 1 whoami: the token may buy 500 EUR per order and 1,000 EUR per day without a person
ok 2 400 EUR: auto-approved, ORDERED with a purchase order
ok 3 450 EUR: auto-approved, ORDERED with a purchase order
ok 4 whoami: 150 EUR left today
ok 5 300 EUR: not ordered, waiting for a person, reason OVER_DAILY_LIMIT
ok 6 the agent token tried to approve: 403
ok 7 Max signed in and approved: 200
ok 8 get_request_status: APPROVED
ok 9 audit log: 2 auto-approvals and 1 submit with reason OVER_DAILY_LIMIT by the token, the approval by Max with no token
ok 10 activity API: 1 refused row, code SCOPE, count 1
ok 11 activity page: done, sent-to-person and refused rows
replay passed: 11 steps
```
