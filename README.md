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
| M4 Genie agent | Built and tested with real models on the live link |
| M5 Guardrails in code | Built and tested |
| M6 Evals | Run on the live link. Results below |
| G1 Streaming and tool trace | Built |
| G2 Memory of usual orders | Built |
| G3 Live tracking in chat (SSE) | Built |
| Bonus: voice in and out | Built with the browser's speech API (Chrome, Edge). Not tested with a microphone |
| Bonus: Hinglish | Tested in one five-message live chat, from search to placed order |

## Eval results

Both runs were on 24 Dec against the live link, with free Gemini models. The files hold every conversation.

| | First run: all 40 intents | After fixes: 15 intents |
|---|---|---|
| Task success | 39 of 40 | 15 of 15 |
| Runs that broke a user's limit | 1 | 0 |
| Average tool calls | 5.0 | 4.3 |
| Average time (all turns together) | 20.4 s | 17.7 s |
| Average cost | about $0.009 | not calculated (several models) |
| Models | gemini-3.5-flash-lite | gemini-3.1-flash-lite, gemini-3-flash-preview, gemini-3.5-flash-lite |
| Details | `eval/results-first-run.json` | `eval/results-rerun.json` |

The 40 intents use 13 different sentences with different users and cities. The second run has each sentence at least once, plus the failure. It is not a full rerun: the free daily limit ran out, and the models differ, so don't compare the two columns closely. The runs were free. The cost is what the tokens would cost at Google's paid price ($0.30 in and $2.50 out per million).

**What failed.** Intent 34, "a dessert under 150", ordered a ₹399 thali. No dish in that city fits, so Genie offered something else and then forgot the limit. The model also stopped answering just after the order, and the user was told the AI couldn't be reached.

**What changed**

- Code now reads the limit from the chat, and a preview above it is refused.
- If the model fails after an order is placed, code writes the reply from the order record.
- 10 of the 40 English chats got replies in Hinglish. Changing the prompt did not fix it. Code now picks the language, and the second run had none.
- The eval now accepts "nothing fits" for a price limit, but only if the dataset really has no matching dish. Intent 34 passes this way.

The script plays a simple user who accepts the suggestion and says yes. It checks the cart and order records, not the reply, for allergen, diet, budget, address and confirmation mistakes. It does not judge how tasty or relevant a suggestion is.

## AI usage log

- 24 Dec: Claude (Claude Code) wrote the first version of the code, tests, eval script and documents from the contest brief. It also ran the evals, read the conversations and made the fixes listed above.
- _Add your own entries here: what you reviewed, changed, rejected and fixed._
