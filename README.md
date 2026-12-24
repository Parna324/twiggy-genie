# Twiggy Genie

Order food from any AI assistant. Twiggy has a food-ordering backend, a remote MCP server on top of it, and Genie, a web agent that uses the same MCP tools.

**Live link:** https://twiggy-genie-3rzl.onrender.com (free hosting: the first visit after a quiet spell can take about a minute)

**Test login:** `demo@example.com` / `twiggy-demo` (vegetarian, allergic to peanut, Bengaluru). It is shared, so please sign up for your own account to test alone.

## Run it

Needs Node 22.

```
npm install
cp .env.example .env     # add LLM_API_KEY
npm run dev              # http://localhost:3000
```

Without `DATABASE_URL`, data is kept in the `.data` folder using PGlite (Postgres inside Node). Set `DATABASE_URL` to use a real Postgres.

| Command | What it does |
|---|---|
| `npm test` | Tests rules, ordering, MCP and the agent's safety gate. No key needed. |
| `node eval/smoke.js <url>` | Checks a running server through its public MCP endpoint |
| `npm run eval` | Runs the 40 sample intents end to end against a running server and writes `eval/results.json`. Set `EVAL_URL` to test another server |

Set `TEST_DATABASE_URL` to run the tests on a real, empty Postgres database (`node --test --test-force-exit test/agent.test.js`, one file per database).

## Connect an MCP client

The endpoint is `POST /mcp` (Streamable HTTP) with `Authorization: Bearer <token>`.

Get a token in one of two ways:

- Log in to the web app and open Profile, then "Create an access token".
- Create a test user:

```
curl -X POST http://localhost:3000/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, enter the `/mcp` address and add the Authorization header.

**Cursor** (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`), through the `mcp-remote` bridge:

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH}"], "env": { "AUTH": "Bearer YOUR_TOKEN" } } } }
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Feature status

| Item | Status |
|---|---|
| M1 Auth and profile | Built and tested |
| M2 Commerce API and simulator | Built and tested |
| M3 MCP server | Built and tested with the official MCP SDK client |
| M4 Genie agent | Built. Tested with scripted model replies, not yet with a real model |
| M5 Guardrails in code | Built and tested |
| M6 Evals | Script built. No results yet |
| G1 Streaming and tool trace | Built |
| G2 Memory of usual orders | Built |
| G3 Live tracking in chat (SSE) | Built |
| Bonus: voice in and out | Built with the browser's speech API (Chrome, Edge). Not tested with a microphone |
| Bonus: Hinglish | The prompt and the yes-check support it. Not tested with a real model |

## Eval results

Not run yet. Run `npm run eval` and paste the summary here, failures included.

The script plays a simple user who accepts the suggestion and says yes. It checks the cart and order records, not the reply, for allergen, diet, budget, address and confirmation mistakes. It does not judge how tasty or relevant a suggestion is.

## AI usage log

- 24 Dec: Claude (Claude Code) wrote the first version of the code, tests, eval script and documents from the contest brief.
- _Add your own entries here: what you reviewed, changed, rejected and fixed._
