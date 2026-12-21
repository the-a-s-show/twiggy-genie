# Twiggy Genie

AI-powered food ordering over MCP. npm-workspaces monorepo:

| Path | What |
| --- | --- |
| `apps/server` | Node.js + Express 5 + TypeScript + Zod + Prisma API (auth, eval contract; commerce and MCP to come) |
| `apps/web` | React + Vite + TypeScript + Tailwind CSS (placeholder Genie UI) |

## Quick start

```bash
cp apps/server/.env.example apps/server/.env   # then set JWT_SECRET
npm run setup      # npm install + create the SQLite DB
npm run dev        # server on :4000, web on :5173 (proxies /api)
```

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
curl -X POST localhost:4000/api/eval/token -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":400}'
# 200 {"token":"<jwt>","user":{...,"lat":12.9716,"lng":77.5946}}
```

Each call creates a fresh user with a random email and an unusable password.
City coordinates come from a built-in table of Indian cities, then from the
centroid of seeded restaurants in that city, otherwise `null`.
