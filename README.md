# Twiggy Genie

AI-powered food ordering over MCP. npm-workspaces monorepo:

| Path | What |
| --- | --- |
| `apps/server` | Node.js + Express 5 + TypeScript + Zod + Prisma API (auth, eval contract; commerce and MCP to come) |
| `apps/web` | React + Vite + TypeScript + Tailwind CSS: chat, live cart and order tracker |

## Quick start

```bash
cp apps/server/.env.example apps/server/.env   # then set JWT_SECRET
npm run setup      # npm install + create the SQLite DB
npm run dev        # server on :3001, web on :5173 (proxies /api)
```

The web app (`apps/web`) proxies `/api` and `/mcp` to `VITE_API_TARGET`
(default `http://localhost:3001`; see `apps/web/.env.example`). It has sign up /
log in with a profile editor, the streaming Genie chat with tool-call traces,
a live cart, and a live order tracker; on small screens the panels become tabs.

Other scripts: `npm run build`, `npm start`, `npm run typecheck`, `npm test`, `npm run db:migrate`.

## Seeding

Put the dataset in `./data` (JSON, JSONL or CSV; restaurants with nested
menus, or separate restaurant and dish files linked by id or name), then:

```bash
npm run db:seed              # idempotent upsert; keeps users, carts and orders
npm run db:seed -- --reset   # wipe catalog, carts and orders first
```

Diets are normalised to `veg | jain | eggetarian | nonveg` (unknown labels
become `nonveg`, the safe choice), spice to `none | mild | medium | spicy`,
and allergens to lower-case arrays. The seed prints a warning for each record
it had to guess at or skip.

## Core

- `src/core/guardrails.ts`: pure diet, allergen, ₹2,000 and untrusted-text checks (unit tested).
- `src/core/commerce.ts`: `fn(user, args)` operations for search, menu, cart, preview, order, track and cancel.
  Refusals throw `CommerceError` with a stable `code`, e.g. `DIET_CONFLICT` or `HIGH_VALUE_CONFIRMATION_REQUIRED`.
- `src/core/simulator.ts`: advances orders every 10–15 s (`SIMULATOR_MIN_MS` / `SIMULATOR_MAX_MS` to change) and emits on `orderEvents`.

## MCP server

Streamable HTTP at `POST /mcp`: stateless, JSON responses, any CORS origin.
Every request needs `Authorization: Bearer <token>` from `/api/eval/token`,
`/api/auth/login` or `/api/auth/signup`, and tools act for that user. GET and
DELETE return 405.

| Tool | Does |
| --- | --- |
| `search_restaurants` | Restaurants with at least one dish the user can order; filters for city, cuisine, query, diet, spiceLevel, maxPrice, minRating, maxEtaMin, openOnly |
| `get_menu` | Dishes with `dietOk`, `allergenConflicts` and `orderable` for this user |
| `add_to_cart` | Add or change quantity (`quantity`, `delta`, `quantity: 0` removes); `replaceCart` to switch restaurant |
| `view_cart` | Items, subtotal, ₹30 delivery, total, `aboveHighValueThreshold` |
| `preview_order` | Re-checks guardrails; returns a single-use `confirmationId` valid 10 minutes |
| `place_order` | Requires `confirmationId`; `highValueConfirmed: true` for totals above ₹2,000 |
| `track_order` / `cancel_order` | Status and ETA; cancel only while `PLACED` or `ACCEPTED` |

Inputs are strict (unknown keys are rejected). Refusals and bad arguments return
`{ isError: true, content: [{ type: "text", text: "{\"error\":\"<CODE>\",\"message\":\"...\"}" }] }`,
e.g. `DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `RESTAURANT_CLOSED`, `CONFIRMATION_INVALID`,
`HIGH_VALUE_CONFIRMATION_REQUIRED`, `VALIDATION_ERROR`. Restaurant and dish
descriptions arrive inside `<untrusted_data>…</untrusted_data>`.

```bash
TOKEN=$(curl -s -X POST localhost:3001/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":400}' | jq -r .token)

# curl (no initialize needed)
curl -s -X POST localhost:3001/mcp -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_restaurants","arguments":{"spiceLevel":"spicy","maxPrice":300}}}'

# MCP Inspector (UI: transport "Streamable HTTP", URL http://localhost:3001/mcp, header Authorization)
npx @modelcontextprotocol/inspector --cli http://localhost:3001/mcp --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list

# Claude Code
claude mcp add --transport http twiggy http://localhost:3001/mcp --header "Authorization: Bearer $TOKEN"
```

Claude Desktop (`claude_desktop_config.json`), through the `mcp-remote` bridge:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:3001/mcp", "--header", "Authorization:${AUTH_HEADER}", "--transport", "http-only"],
      "env": { "AUTH_HEADER": "Bearer <token>" }
    }
  }
}
```

## Web API and chat

All need `Authorization: Bearer <token>`.

| Method | Path | |
| --- | --- | --- |
| GET | `/api/cart` | Current cart |
| DELETE | `/api/cart` | Empty the cart |
| GET | `/api/orders` | Recent orders (`?limit=1..50`) |
| GET | `/api/orders/:id/stream` | SSE: `status` on connect (with the full `order`) and on every change, then `done` at `DELIVERED`/`CANCELLED` |
| POST | `/api/chat` | SSE: the Genie agent (Gemini + the 8 MCP tools) |

`POST /api/chat` takes `{ message, history?: [{ role: "user" | "assistant", content }] }`
and streams `token`, `tool_call`, `tool_result`, `cart_updated`, `order_placed`,
`error` and finally `done`. Set `GEMINI_API_KEY` (and optionally `GEMINI_MODEL`,
default `gemini-3.8-flash`) in `apps/server/.env`; without a key it answers
`503 { "error": "LLM_NOT_CONFIGURED" }`.

Besides the prompt rules, the server only runs `place_order` from chat when the
user's latest message is an explicit confirmation and the preview was shown in
an earlier turn; otherwise the model gets `USER_CONFIRMATION_REQUIRED`.

EventSource cannot send headers, so read both streams with `fetch()`:

```bash
curl -N -X POST localhost:3001/api/chat -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"message":"spicy veg under ₹300 in 30 minutes"}'
curl -N localhost:3001/api/orders/<orderId>/stream -H "authorization: Bearer $TOKEN"
```

## Database

Prisma with SQLite (`apps/server/prisma/dev.db`) by default. To use Postgres, set
`provider = "postgresql"` in `apps/server/prisma/schema.prisma` and point
`DATABASE_URL` at your database. Enum-like fields (`diet`, `spiceLevel`,
`status`) are Strings validated by Zod, and list fields (`allergens`, `items`,
`cartSnapshot`) are JSON-encoded Strings, so the schema is identical on both.

## Auth API

All bodies are JSON. Protected routes need `Authorization: Bearer <token>`.

| Method | Path | Auth | Body |
| --- | --- | --- | --- |
| POST | `/api/auth/signup` | public | `email, password (8–72), name`, optional `address, city, diet, allergens, defaultBudget` |
| POST | `/api/auth/login` | public | `email, password` |
| GET | `/api/auth/me` | bearer | |
| PUT | `/api/auth/profile` | bearer | any of `address, city, diet, allergens, defaultBudget` |
| POST | `/api/eval/token` | public | `diet, allergens, city, budget` |

`diet` is one of `veg | jain | eggetarian | nonveg` (case-insensitive).
Allergens are trimmed, lower-cased and de-duplicated. Signup, login and
eval token return `{ token, user }`; the user never includes `passwordHash`.

### Eval contract

```bash
curl -X POST localhost:3001/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":400}'
# 200 {"token":"<jwt>","user":{...,"lat":12.9716,"lng":77.5946}}
```

Each call creates a fresh user with a random email and an unusable password.
City coordinates come from a built-in table of Indian cities, then from the
centroid of seeded restaurants in that city, otherwise `null`.
