# Twiggy Genie

AI-powered food ordering assistant built for the **India AI Open, Round 2 (AI Engineer)** competition using Next.js 16 (App Router, TypeScript, Tailwind CSS), MongoDB Atlas, the official Model Context Protocol (MCP) TypeScript SDK, and Google Gemini (`@google/genai`).

## Current Implementation Status

- **Phase 1–3 (Completed & Verified):**
  - Dataset analysis ([DATASET_ANALYSIS.md](file:///d:/twiggy-genie/DATASET_ANALYSIS.md)) and approved architecture ([ARCHITECTURE.md](file:///d:/twiggy-genie/ARCHITECTURE.md)).
  - MongoDB Atlas connection, idempotent dataset seeding (`120` restaurants `R001`–`R120`, `3,000` dishes `D0001`–`D3000`), and `POST /api/eval/token` isolated user minting.
  - Stateless MCP Streamable HTTP endpoint (`/api/mcp`) exposing the exact 8 required tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) with backend-enforced diet, allergen, closed-restaurant, confirmation, and cancellation guardrails.
- **Phase 4A (Completed & Verified):**
  - Server-side Gemini AI agent orchestrator (`@google/genai`) wired to the 8 MCP tools via `POST /api/chat` (supporting SSE streaming + JSON).
  - Server-enforced turn yield after `preview_order`, explicit confirmation bound to `user_id` + `cart_id` + `cart_version` + expiry, and two-step confirmation for orders above `₹2,000`.
  - Bounded retries with backoff + timeouts for Gemini `429`/`503`/malformed responses.
  - **G1:** Streaming responses and sanitized tool-call traces.
  - **G2:** User-scoped soft preference memory (`users.preferences`) that never overrides `diet` or `allergens`.
  - **M6:** Automated evaluation runner in [scripts/eval.ts](file:///d:/twiggy-genie/scripts/eval.ts).
- **Phase 4B (Not Started):** Full ordering/tracking Web UI and `G3` live order tracking stream.

## Local Setup (Windows PowerShell)

```powershell
cd d:\twiggy-genie
npm install
Copy-Item .env.example .env.local
```

Configure `.env.local` with:
- `MONGODB_URI` (MongoDB Atlas replica set connection string)
- `MONGODB_DB_NAME=twiggy_genie`
- `AUTH_SECRET` (random 32+ char string)
- `GEMINI_API_KEY` (Google Gemini API key, server-side only)

Seed and run checks:

```powershell
npm run seed
npm run typecheck
npm test
npm run build
```

## M6 Evaluation (`scripts/eval.ts`)

Run at least 25 (or all 40) sample intents end-to-end against MongoDB Atlas and Gemini:

```powershell
npm run eval -- --limit 25
# or all 40 intents:
npm run eval -- --limit 40
```

> **Live M6 Results Status:** **Not yet executed against Gemini API** because `GEMINI_API_KEY` is not configured in `.env.local` yet. No metrics are fabricated; run `npm run eval -- --limit 25` once `GEMINI_API_KEY` is set to record actual pass rate, constraint violations, average tool calls, latency, and estimated token cost.
