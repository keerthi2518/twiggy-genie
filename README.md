# Twiggy Genie

Order food from any AI assistant over MCP, or from Twiggy's own chat agent.

One Node service serves the commerce API, the MCP server at `/mcp`, and the Genie web app.

Live: https://twiggy-genie-ehgu.onrender.com (MCP endpoint: `/mcp`)

## Run locally

Needs Node 22 or newer. No database install: without `DATABASE_URL` an embedded Postgres (PGlite) is used.

```bash
npm install
cp .env.example .env     # set LLM_API_KEY and LLM_MODEL
npm run build
npm start                # http://localhost:3000, seeds 120 restaurants and 3,000 dishes
npm test
```

## Test login

`demo@twiggy.test` / `TwiggyDemo123` (public demo account: Chennai, vegetarian, peanut allergy).

## Get a test token

```bash
curl -X POST http://localhost:3000/api/eval/token -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Chennai","budget":500}'
```

Signed-in users can also create one on the Profile screen.

## Connect an MCP client

Endpoint: `<server>/mcp` (Streamable HTTP, `Authorization: Bearer <token>`).

MCP Inspector:

```bash
npx @modelcontextprotocol/inspector --cli <server>/mcp --transport http \
  --header "Authorization: Bearer <token>" --method tools/list
```

Cursor (`.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "<server>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Claude Desktop (`claude_desktop_config.json`, through the `mcp-remote` bridge):

```json
{ "mcpServers": { "twiggy": { "command": "npx",
  "args": ["-y", "mcp-remote", "<server>/mcp", "--header", "Authorization: Bearer <token>"] } } }
```

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Commerce API

All need a session cookie or bearer token.

| Method and path | Purpose |
| --- | --- |
| `GET /api/restaurants?cuisine=&veg_only=&max_price=&min_rating=&max_eta_minutes=` | Search |
| `GET /api/restaurants/:id/menu` | Menu |
| `GET` / `POST /api/cart` | View, change cart |
| `POST /api/orders/preview`, `POST /api/orders` | Preview, place |
| `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | History, track, cancel |
| `GET /api/orders/stream` | Live status (SSE) |

## Deploy (Render + Neon)

1. Create a Neon project and copy its connection string.
2. In Render choose New > Blueprint and select this repo (`render.yaml`).
3. Set `DATABASE_URL`, `LLM_API_KEY`, `LLM_MODEL`.

If `DATABASE_URL` cannot be used, the app starts on a temporary in-memory database and `/health` shows `"database":"temporary"`.

Render's free tier sleeps when idle, so the first request after a pause is slow.

## Evals

```bash
npm start                                  # in one terminal
DELAY_MS=5000 npm run eval                 # in another; BASE_URL=<server> to test a deployment
```

Results: [evals/results.md](evals/results.md). The safety checks read the dataset directly and do not reuse the server's guardrail code. "Refuse or alternative" intents are scored leniently: any safe reply passes.

## Feature status

| Item | Status |
| --- | --- |
| M1 auth and profile | Done, tested |
| M2 commerce API and order simulator | Done, tested |
| M3 MCP server | Done, tested with the MCP SDK client and Inspector |
| M4 Genie agent | Code paths tested with a scripted model; quality depends on the LLM, see evals |
| M5 guardrails | Done, tested |
| M6 evals | Script done; see results file |
| G1 streaming and tool trace | Done |
| G2 preference memory | Basic: last 3 orders are given to the agent |
| G3 live tracking | Done (SSE) |
| Bonus: voice | Browser speech APIs; needs a browser that supports them |
| Bonus: Hinglish, group orders, time/weather suggestions | Not built (Hinglish depends on the LLM and is untested) |

## Known limits

- The delivery location is the city centre; street addresses are not geocoded.
- An outside MCP client could call `preview_order` and `place_order` back to back. The server can check the id, not whether a human saw the preview. Genie can, and does.
- Limits typed in chat ("no peanuts") are read by simple English patterns. Profile rules do not depend on this.
- Live updates use an in-process event emitter, so they assume one server instance.

## AI usage log

| Date | Tool | What it did |
| --- | --- | --- |
| 26 Dec | Claude | Generated the first version of the code, tests and docs from the brief and dataset |

Add your own review and changes below.
