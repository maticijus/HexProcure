# Replay: an agent under limits

HexProcure lets you give a software agent its own API token with spending limits. The agent reads and writes purchase requests through the MCP server in `services/mcp`. Inside the limits the app approves and orders on its own. Outside them a person decides.

The replay is one command that shows this end to end on demo data. It starts the app, plays the agent through the real MCP server, plays the persons over HTTP, and checks each of 11 steps.

## What it shows

- A token may buy 500 EUR per order and 1,000 EUR per day without a person. "Per day" is a moving window: the last 24 hours, not the calendar day.
- Two requests (400 and 450 EUR) are approved automatically and get a purchase order. 150 EUR are left.
- A request for 600 EUR is over the limit per order. It is not ordered, the result says why (`OVER_ORDER_LIMIT`), and the 150 EUR stay.
- A request for 300 EUR would pass the daily limit. It is not ordered either (`OVER_DAILY_LIMIT`).
- The agent token tries to approve the 300 EUR and gets 403. A manager signs in and approves.
- The audit log separates the actions of the token from the approval by the manager.
- The activity of the token, in the API and on the page, holds what it did, what went to a person and why, and what was refused.

## What it does not show

- No language model takes part. The script decides which tools to call, so the run says nothing about how a model behaves.
- The attempt to approve (step 6) is a direct HTTP call with the token. The MCP server has no tool to approve, so an agent that only has the MCP server cannot even try.
- The app runs in its demo mode, whatever your `.env` holds: no mail, webhook, CSV export, QuickBooks, cloud storage, model or text recognition call. Redis is off too. So the run does not show that an order reaches another system. The demo mode only refuses and hides more; the limits, the approval and the audit log are the same code as without it.
- The owner of the token is an ADMIN. The run does not show a token whose owner has fewer rights.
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
```

Then:

```bash
npm ci && node --env-file=.env scripts/migrate.mjs                # install and create the tables
npm run build && (cd services/mcp && npm ci --ignore-scripts && npm run build)   # the two builds
HEXPROCURE_DEMO_SEED=1 npm run replay:agent                        # the replay
```

`HEXPROCURE_DEMO_SEED=1` confirms that the database may be emptied. Keep it in the command and out of `.env`, so that no later command finds it there. A `DATABASE_URL` that is set in your shell wins over the one in `.env`. The first line of the output names the host and the database.

The server listens on 127.0.0.1, port 3099; set `REPLAY_PORT` for another one. The exit code is 0 when all 11 steps pass. At the first failed step the run stops and exits with 1. The last line then starts with `FAILED` and says what was expected and what came.

Do not start two runs on one database at the same time: each one empties it, and the other one fails.

The token of the agent is created by the seed, kept in memory and handed to the driver in its environment. It is not written to a file or printed.

## Clean up

- Each run leaves two small demo files in `.data/uploads`. If you use the same folder for a real installation, its files are there too, so look before you delete.
- Ctrl-C stops the server. After a hard kill (`kill -9`) of the command it can go on running on 127.0.0.1, with the public demo password. `lsof -i :3099` finds it.
- `docker rm -f -v hexprocure-replay` removes the database container and its data.

## Output of one run

```text
replay: emptying and seeding database "hexprocure_demo" on localhost
ok 1 whoami: the token may buy 500 EUR per order and 1,000 EUR per day without a person
ok 2 400 EUR: auto-approved, ORDERED with a purchase order
ok 3 450 EUR: auto-approved, ORDERED with a purchase order
ok 4 600 EUR: not ordered, waiting for a person, reason OVER_ORDER_LIMIT; whoami: 150 EUR left today
ok 5 300 EUR: not ordered, waiting for a person, reason OVER_DAILY_LIMIT
ok 6 the agent token tried to approve: 403, a token cannot call this endpoint
ok 7 Max signed in and approved the 300 EUR: 200
ok 8 get_request_status: APPROVED
ok 9 audit log: by the token 2 auto-approvals and 2 submits that went to a person (OVER_ORDER_LIMIT, OVER_DAILY_LIMIT); by Max 1 approval, with no token
ok 10 activity API: 1 refused row, POST /approvals/:id/decide, code SCOPE, count 1
ok 11 activity page: 2 auto-approved rows, 2 sent-to-person rows with their reasons, 1 refused row
replay passed: 11 steps
```
