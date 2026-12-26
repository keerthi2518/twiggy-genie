# Architecture

```mermaid
flowchart LR
  B[Web app: React] -- "REST, SSE" --> A[Express]
  X[Claude / Cursor / Inspector] -- "MCP + bearer" --> M["/mcp server"]
  A --> G[Genie agent loop]
  G -- "MCP + same token" --> M
  G <--> L[LLM API]
  M --> C[commerce.js + guardrails.js]
  A --> C
  C --> D[(Postgres)]
  S[Order simulator] --> D
  S -- events --> A
```

## Layers

- `commerce.js`: every business rule. REST and MCP both call it, so orders are created in one place only.
- `guardrails.js`: pure functions for diet, allergens, stricter-only limits, and "is this an explicit yes".
- `mcp.js`: typed tool schemas. A new server per request, bound to the authenticated user.
- `agent/genie.js`: the agent loop. It is an MCP client of our own server.
- `agent/llm.js`: streaming client for any OpenAI-compatible API.

## Data model

| Table | Key fields |
| --- | --- |
| users | email, password_hash (bcrypt), address, city, lat/lng, diet, allergens, budget |
| tokens | token_hash (SHA-256), user_id, expires_at |
| restaurants, dishes | the dataset |
| cart_items | (user_id, dish_id), quantity; one restaurant per cart |
| confirmations | id, user_id, cart_hash, total, limits, expires_at, used_at |
| orders | user_id, items (price snapshot), total, status, next_step_at |
| chat_sessions | user_id, state (messages, pending preview, limits) |

## Order safety

`place_order` succeeds only if the confirmation id belongs to the user, is unused and unexpired, the cart and address still hash to the previewed value, and every dish still passes the rules. This runs in a transaction that locks the user row, so two parallel calls cannot both succeed. Above ₹2,000 it also needs `confirm_high_value`.

In Genie the model is not given `place_order` at all. The server calls it only when the message after a preview is an explicit yes (two above ₹2,000).

## Prompt injection

Restaurant descriptions are never returned by any tool, so injected text cannot reach a model. This is stronger than filtering suspicious phrases. No tool can change the address, and the model cannot place orders.

## Ask or act

The model decides, with two rules in its prompt: act when the food is identifiable; ask one question when it is not. A wrong guess is cheap because nothing is ordered without a yes. Code guarantees the preview: if the model changes the cart and forgets to preview, the server does it.

## ETA and lifecycle

ETA = longest prep time in the cart + 3 minutes per km (20 km/h). The next status change time is stored in the database, so orders resume after a restart. Cancel works while PLACED or ACCEPTED.

## Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Plain agent loop, no framework | Every step is visible and testable | Retries and streaming written by hand |
| Postgres with PGlite fallback | Tests and local runs need no database | Two drivers behind one small interface |
| Stateless MCP | Simple, survives restarts | No server-initiated messages |
| Filtering search and menus in JavaScript | One rule function everywhere | Reads all dishes of a city per search; move to SQL at scale |
| Regex for chat limits | Deterministic guardrail | Misses unusual phrasing |
