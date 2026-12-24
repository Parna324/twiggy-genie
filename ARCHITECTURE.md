# Architecture

```mermaid
flowchart LR
  A[Claude, Cursor or another MCP client] -->|bearer token| M[MCP server /mcp]
  W[Genie web app] -->|chat, SSE| G[Genie agent]
  G -->|same MCP tools, user's token| M
  G --> L[LLM]
  W -->|cart, profile| R[REST API]
  M --> C[Commerce functions and rules]
  R --> C
  C --> D[(Postgres)]
  S[Order simulator] --> D
  S -->|status events| W
```

Everything runs in one Node process. The parts are separate files.

| File | Job |
|---|---|
| `server/rules.js` | Diet, allergen, budget and ETA rules. Pure functions |
| `server/commerce.js` | Search, menu, cart, preview, place, track, cancel |
| `server/mcp.js` | The 8 tools, their schemas and per-user auth |
| `server/agent.js` | Genie's loop, prompt and the "yes" gate |
| `server/llm.js` | Streaming calls to the model |
| `server/simulator.js` | Moves orders from PLACED to DELIVERED |
| `server/auth.js` | Sign-up, login, tokens |
| `web/src` | React app |

## Data model

- `users` have a profile. `tokens` stores only hashes.
- `restaurants` have many `dishes`.
- Each user has one `carts` row with `cart_items`, all from one restaurant. The cart has a `version` that goes up on every change.
- `previews` are confirmation ids. Each belongs to one user and one cart version, lasts 10 minutes and works once.
- `orders` keep a copy of names, prices and the address, so later changes don't rewrite history.
- `chats` hold each user's conversation and the preview they have seen.

## Why an order can't go wrong quietly

1. **The confirmation id lives in code.** `place_order` spends the id in one SQL update that checks owner, expiry and use. A model can be persuaded to skip a step. This check can't.
2. **The cart must be unchanged.** If the cart version or total differs from the preview, the order is refused.
3. **Rules run four times:** in search, add to cart, preview and place. If an allergy is added after the preview, the order is still blocked.
4. **Costly orders need two confirmations.** Above ₹2,000, or above the user's own budget, the first `place_order` only returns a second id.
5. **Genie has one more gate.** It can use an id only if the user saw that preview in an earlier turn and the new message is a clear yes. "Yes but make it two" doesn't count. Other MCP clients manage their own chat, so there we rely on points 1 to 4 and the tool description.

6. **A spoken price limit is kept by code.** Genie reads limits such as "under 150" from the chat with `priceLimit` and passes them to `preview_order` as `max_total`. Above the limit there is no confirmation id, so there is nothing to say yes to. This came from an eval failure (see the README). Other MCP clients can pass `max_total` themselves.

## Prompt injection

Some restaurant descriptions contain instructions. The tools never return descriptions, so they never reach a model. Even if one did, the checks above would still apply, and no tool can change the address.

## Ask or act

The prompt tells Genie to act when there is something to search for, and to ask one short question when there isn't or when two readings would give different orders. It never asks about diet or allergies, because the tools already apply them.

## When the model is busy

`LLM_MODEL` lists several models. If one is rate limited, down or silent for 10 seconds, Genie asks the next one, and tries the failed one last for five minutes. If all fail after an order was placed, the reply is written by code from the order record, so the user is never told that a placed order failed.

## Trade-offs

- **Price limits are read with patterns, not a model.** They cover common English and Hinglish wording. An unusual phrase is missed, and then only the budget check applies.
- **One process.** Easy to deploy and explain. Live events and rate limits are in memory, so more than one server would need Redis or Postgres LISTEN/NOTIFY.
- **Genie calls its own MCP server over HTTP.** This is slower than calling functions directly, but it proves the tools are enough for any client.
- **Keyword search, not embeddings.** There are only 46 base dishes. "Comfort food" won't match, so the model has to turn it into dish names.
- **Opening status uses the dataset's `is_open` flag.** `open_hours` is shown but not enforced, because the two can disagree.
- **Distance starts at the city centre.** Addresses are not geocoded. Travel time is 3 minutes per km.
- **No delivery fee or tax.** The dataset has none, so totals are dish prices only.
- **Allergies the data doesn't label** (fish, sesame) are matched against dish names and shown with a warning.
- **`/api/eval/token` is open,** as the contest requires. It creates only new, empty users and is rate limited.
