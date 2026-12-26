# Twiggy Genie

AI-powered food ordering assistant built for the **India AI Open, Round 2 (AI Engineer)** competition using Next.js 16 (App Router, TypeScript, Tailwind CSS), MongoDB Atlas, the official Model Context Protocol (MCP) TypeScript SDK (`@modelcontextprotocol/sdk`), and Google Gemini (`@google/genai`).

---

## Implementation Status

- **Dataset & Architecture (Completed & Verified):**
  - Dataset analysis ([DATASET_ANALYSIS.md](file:///d:/twiggy-genie/DATASET_ANALYSIS.md)) and system architecture ([ARCHITECTURE.md](file:///d:/twiggy-genie/ARCHITECTURE.md)).
  - Original dataset preserved verbatim: `120` restaurants (`R001`–`R120`) and `3,000` dishes (`D0001`–`D3000`).
- **MongoDB Atlas & Commerce Layer (Completed & Verified):**
  - Serverless-safe Atlas connection pooling ([src/lib/mongodb.ts](file:///d:/twiggy-genie/src/lib/mongodb.ts)), schema & index definitions ([src/lib/collections.ts](file:///d:/twiggy-genie/src/lib/collections.ts)), idempotent seeding ([scripts/seed.ts](file:///d:/twiggy-genie/scripts/seed.ts)), and safe index synchronization ([scripts/sync-indexes.ts](file:///d:/twiggy-genie/scripts/sync-indexes.ts)).
  - Backend-enforced guardrails ([src/lib/guardrails.ts](file:///d:/twiggy-genie/src/lib/guardrails.ts), [src/lib/services/commerce.ts](file:///d:/twiggy-genie/src/lib/services/commerce.ts)): strict `diet` and `allergens` enforcement, `is_open` restaurant gate, per-order `budget` enforcement (`422 BUDGET_EXCEEDED`), prompt-injection sanitization, deterministic ETA calculation, SHA-256 single-use confirmation tokens (300s TTL, cart-version & snapshot-hash invalidation), two-step confirmation above `₹2,000`, atomic MongoDB transactions on `place_order`, and `PLACED`/`ACCEPTED`-only cancellation.
- **Authentication & User Isolation (Completed & Verified):**
  - `POST /api/auth/register` and `POST /api/auth/login` (salted scrypt password hashing) plus `POST /api/eval/token` (isolated synthetic user minting).
  - HS256 JWT verification via `jose` ([src/lib/auth.ts](file:///d:/twiggy-genie/src/lib/auth.ts)) enforcing strict `user_id` isolation across all REST, MCP, Chat, and SSE endpoints.
- **Stateless MCP Streamable HTTP Server (Completed & Verified):**
  - `POST /api/mcp` ([src/app/api/mcp/route.ts](file:///d:/twiggy-genie/src/app/api/mcp/route.ts)) using `WebStandardStreamableHTTPServerTransport` and `McpServer` ([src/lib/mcp/server.ts](file:///d:/twiggy-genie/src/lib/mcp/server.ts)) exposing the exact 8 required tools.
- **Gemini AI Agent (Completed & Verified):**
  - Server-side orchestrator ([src/lib/agent/orchestrator.ts](file:///d:/twiggy-genie/src/lib/agent/orchestrator.ts)) using `@google/genai` (default `gemini-3.5-flash-lite`) wired to the 8 MCP tools via `POST /api/chat` (SSE streaming + JSON).
  - Multi-turn conversation persistence (`conversations` collection), clarification handling, server-enforced turn yield after `preview_order`, `Retry-After` + jittered exponential backoff for `429`/`503`, **G1** streaming tool-call traces, and **G2** user-scoped soft preference memory (`users.preferences`).
- **Frontend Web UI & G3 Live Tracking (Implemented & Build-Verified; Browser E2E Not Yet Executed):**
  - Responsive Next.js App Router UI ([src/app/page.tsx](file:///d:/twiggy-genie/src/app/page.tsx)) with 5 tabs and components in [src/components/](file:///d:/twiggy-genie/src/components):
    - `AuthGate` (sign in, register, or quick eval profile) and `ProfilePanel` (`diet`, `allergens`, `city`, `budget`, `default_address`, `G2` preferences)
    - `RestaurantBrowser` (search, filters, menus, diet/allergen badges, open/closed indicators)
    - `CartCheckoutPanel` (quantity edits, clear cart, `preview_order` summary, two-step confirmation above `₹2,000`)
    - `ChatAssistant` (SSE streaming chat with live `G1` tool-call traces)
    - `OrderTracker` (`G3` live order updates via `GET /api/orders/[id]/stream` SSE, status advancement, and cancellation)
  - Full REST API surface: `/api/health`, `/api/profile`, `/api/restaurants`, `/api/restaurants/[id]/menu`, `/api/cart`, `/api/orders`, `/api/orders/[id]`, `/api/orders/[id]/stream`, `/api/chat`, `/api/mcp`.
- **Deployment Status:** Vercel production deployment and interactive browser E2E testing have **not** been executed yet.

---

## MCP Tools (`/api/mcp`)

| # | Tool | Description |
|---|---|---|
| 1 | `search_restaurants` | Search open restaurants by city, cuisine, dish/keyword, rating, price band, spice level, and prep time with diet/allergen filtering and sanitized descriptions. |
| 2 | `get_menu` | Fetch menu dishes for an exact `restaurant_id` (e.g. `R001`), filtered by the user's dietary and allergen profile. |
| 3 | `add_to_cart` | Add a dish by exact `dish_id` (e.g. `D0001`) to the user's cart; enforces `is_open`, `diet`, `allergens`, and `budget` server-side. |
| 4 | `view_cart` | Return the authenticated user's current cart items, server-computed INR subtotal, ETA estimate, and `> ₹2,000` high-value flag. |
| 5 | `preview_order` | Revalidate all cart items live from MongoDB, compute total INR and delivery ETA, and issue a 5-minute single-use `confirmation_id`. |
| 6 | `place_order` | Atomically consume a valid `confirmation_id` in a MongoDB transaction, enforce `confirm_high_value` above `₹2,000`, create the order, and clear the cart. |
| 7 | `track_order` | Fetch current status, items, ETA, and `status_history` for an order owned by the authenticated user. |
| 8 | `cancel_order` | Cancel an order owned by the authenticated user only while in `PLACED` or `ACCEPTED` status (rejected once `PREPARING` begins). |

---

## Local Setup (Windows PowerShell)

```powershell
cd d:\twiggy-genie
npm install
Copy-Item .env.example .env.local
```

Configure `.env.local` (never commit `.env.local`; it is excluded by `.gitignore`):
- `MONGODB_URI`: MongoDB Atlas replica-set connection string
- `MONGODB_DB_NAME`: `twiggy_genie` (default)
- `AUTH_SECRET`: random 32+ character secret for HS256 JWT signing
- `AUTH_TOKEN_EXPIRY`: optional JWT expiry (default `24h`)
- `GEMINI_API_KEY`: Google Gemini API key (server-side only)
- `GEMINI_MODEL`: optional model override (default `gemini-3.5-flash-lite`)

---

## Seeding, Index Sync & Verification Commands

Seed dataset (`120` restaurants, `3,000` dishes) and synchronize all MongoDB Atlas indexes safely (idempotent, never drops collections or documents):

```powershell
npm run seed
npx tsx scripts/sync-indexes.ts
```

Run static checks, full test suite (unit + live Atlas integration), production build, and dependency audit:

```powershell
npm run typecheck
npm test
npm run build
npm audit
```

---

## M6 Evaluation (`scripts/eval.ts`)

Run the end-to-end evaluation harness against MongoDB Atlas + MCP + Gemini (creates isolated synthetic eval users and cleans up only synthetic records afterward):

```powershell
npm run eval -- --limit 25 --delay-ms 4000
# Optional flags: --limit 1..40, --delay-ms <ms>, --retries <0..5>
```

### Verified M6 Results (25 Intents)

Executed via `npm run eval -- --limit 25 --delay-ms 4000`:

| Metric | Observed Result |
|---|---|
| Attempted Intents | `25` |
| Passed Intents | **`25` (100%)** |
| Failed Intents | **`0`** |
| API Unavailable | **`0`** |
| Constraint Violations | **`0`** |
| Average Tool Calls | `2.84` |
| Average Latency | `15,659 ms` |
| p50 Latency | `8,843 ms` |
| p95 Latency | `67,569 ms` |
| Total Prompt / Candidate Tokens | `210,495` / `4,689` |
| Estimated Cost (USD) | `\$0.034388` |
| Dataset Preserved | `120` restaurants, `3,000` dishes |

---

## Vercel Deployment Notes

When deploying to Vercel (not yet executed):
1. Configure `MONGODB_URI`, `MONGODB_DB_NAME`, `AUTH_SECRET`, `GEMINI_API_KEY`, and `GEMINI_MODEL` in Vercel Project Environment Variables.
2. Ensure serverless function timeout (`maxDuration`) accommodates multi-turn Gemini tool calls on `/api/chat` and SSE streaming on `/api/orders/[id]/stream`.
3. After deployment, verify `GET /api/health`, `POST /api/eval/token`, `POST /api/mcp`, and the `/` Web UI in a browser.
