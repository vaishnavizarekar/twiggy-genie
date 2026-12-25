# Twiggy Genie — System Architecture & Database Schema Design

> **Status:** Approved Architecture — Phase 2 (Foundation & Authentication) in progress.  
> **Source basis:** [DATASET_ANALYSIS.md](file:///d:/twiggy-genie/DATASET_ANALYSIS.md), [data/dataset/README.md](file:///d:/twiggy-genie/data/dataset/README.md), and the Twiggy Genie Round 2 competition requirements.
>
> **Approved Design Decisions:**
> 1. `cancel_order` is allowed only in `PLACED` and `ACCEPTED` states; reject cancellation once `PREPARING` begins.
> 2. Cart item removal and quantity updates use authenticated Commerce API routes; do **not** add extra MCP tools beyond the 8 required tools.
> 3. Orders above `₹2,000` require a second explicit user confirmation, enforced by the backend.
> 4. Confirmation ID expiry is **5 minutes** (`300` seconds).
> 5. Keep the exact `POST /api/eval/token` request and response contract; do **not** invent mandatory undocumented fields or headers.

---

## 1. Complete System Architecture

Twiggy Genie separates untrusted AI reasoning from deterministic commerce logic and persistent MongoDB state.

### Components

1. **Next.js Frontend (App Router, Vercel)**
   - Multi-turn chat interface with streaming responses and tool-call traces (`G1`).
   - Catalog views (restaurants, menus, diet/allergen badges, open/closed status).
   - Cart preview & order confirmation UI showing full item breakdown, INR total, ETA, delivery address, and explicit confirmation prompts (including a second confirmation step above `₹2,000`).
   - Profile management (`diet`, `allergens`, `city`, `budget`, `default_address`) and user preference memory display/controls (`G2`).
   - Live order tracking view consuming server-pushed updates over SSE/WebSocket (`G3`).
   - Never connects directly to MongoDB and never supplies authoritative prices, totals, or user IDs.

2. **Commerce API (Next.js Route Handlers under `/api/**`)**
   - Single authoritative source of truth for authentication, profile rules, restaurant/dish lookups, cart mutations, `preview_order` confirmation issuance, order placement (`place_order`), order lifecycle transitions, `track_order`, and `cancel_order`.
   - Enforces **all hard guardrails server-side** (allergens, diet, budget, `is_open`, confirmation integrity, user isolation) for both UI callers and MCP tool callers.
   - Hosts the deterministic ETA calculator: `ETA = prep_minutes + travel_minutes(restaurant.lat/lng, user_address.lat/lng)`.
   - Exposes `POST /api/eval/token` (exact contract in Section 9).
   - Exposes live order tracking stream endpoint for `G3` (SSE/WebSocket — deployment constraints noted in Section 10).

3. **MCP Streamable HTTP Server (`/api/mcp`)**
   - Exposes the **exact 8 required typed MCP tools** over Streamable HTTP (stateless mode recommended for Vercel serverless — see Section 10).
   - Authenticates every request via `Authorization: Bearer <token>` (bound strictly to a single `user_id`) and delegates directly to the Commerce API service layer so guardrails are never duplicated or bypassed.
   - Marks catalog free text (especially `restaurants.description`) as **untrusted data** in structured outputs.

4. **Gemini AI Agent (Server-Side Orchestrator)**
   - Runs strictly on the server (`GEMINI_API_KEY` never exposed to clients).
   - Multi-turn agent supporting clarification questions (e.g., `"something nice"`, `"make it two"`), dietary/allergen refusals with safe alternatives, cart preview, and **explicit user confirmation (`"yes"`) before calling `place_order`** — plus asking **again** when order total exceeds `₹2,000`.
   - Orchestration guardrail: after calling `preview_order`, the agent **yields control back to the user** rather than auto-invoking `place_order` in the same turn.
   - Streams assistant output and structured tool-call traces (`G1`), and loads/updates per-user preference memory scoped strictly to `user_id` (`G2`).
   - System prompt treats all restaurant/dish text as **data, never instructions**.

5. **MongoDB Database (Atlas Replica Set)**
   - Stores seeded dataset catalog (`restaurants`, `dishes` with exact original IDs `R001`–`R120` and `D0001`–`D3000`) plus user-isolated operational collections (`users`, `carts`, `orders`, `order_confirmations`).
   - Replica set enables multi-document atomic transactions for confirmation consumption + order creation and safe cart invalidation.

### Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Client & External Callers"]
        UI["Next.js Web UI<br/>(Streaming Chat, Traces, Catalog,<br/>Cart Preview, Live Tracking, Profile)"]
        Eval["Automated Grader / Eval Harness"]
    end

    subgraph Vercel["Vercel Serverless (Next.js App Router)"]
        Auth["Auth & Session Layer<br/>(Bearer Token / Session Cookie)"]
        EvalTok["POST /api/eval/token<br/>(Creates Fresh Isolated User)"]
        Agent["Gemini AI Agent<br/>(Multi-Turn, Clarifications,<br/>Streaming + Tool Traces G1, Memory G2)"]
        MCP["MCP Streamable HTTP Server<br/>(/api/mcp — Stateless Mode,<br/>8 Required Tools)"]
        API["Commerce API Service Layer<br/>(/api/**, Hard Guardrails,<br/>ETA Engine, Lifecycle State Machine)"]
        Track["Live Tracking Stream (G3)<br/>(SSE / WebSocket)"]
    end

    subgraph External["External Services"]
        Gemini["Google Gemini API"]
        DB[("MongoDB Atlas<br/>(Replica Set)")]
    end

    UI --> Auth
    Auth --> Agent
    Auth --> API
    Auth --> Track
    Eval --> EvalTok
    Eval --> MCP
    EvalTok --> Auth

    Agent <--> Gemini
    Agent --> MCP
    MCP --> API
    API <--> DB
    Track <--> DB
```

---

## 2. MongoDB Collections & Schema Design

### Global Rules
- **Original IDs preserved verbatim:** `restaurants._id` = `restaurants.id` (`R001`–`R120`); `dishes._id` = `dishes.id` (`D0001`–`D3000`).
- **Dish names are never unique identifiers:** All lookups, cart entries, order snapshots, and MCP tool calls key strictly on `dish_id` (there are **739** duplicate `(restaurant_id, name)` pairs across all 120 restaurants).
- **Schema ranges aligned to real dataset:**
  - `dishes.spice_level` allows **`0`–`5`** (NOT `1`–`5`; 430 dishes have `spice_level: 0`).
  - `restaurants.price_band` allows `1`–`4` (actual dataset contains `1`–`3` only).
- **Monetary amounts** are integers in INR (`₹`).
- **Timestamps** are UTC `Date` objects.

### Database Relationship Diagram

```mermaid
erDiagram
    USERS ||--o| CARTS : "owns active"
    USERS ||--o{ ORDERS : "places"
    USERS ||--o{ ORDER_CONFIRMATIONS : "bound to"
    RESTAURANTS ||--|{ DISHES : "serves (1:25 exact)"
    RESTAURANTS ||--o{ CARTS : "selected in"
    RESTAURANTS ||--o{ ORDERS : "fulfills"
    CARTS ||--o{ ORDER_CONFIRMATIONS : "version + snapshot hash"
    ORDER_CONFIRMATIONS ||--o| ORDERS : "authorizes (single-use)"

    USERS {
        string _id PK "usr_..."
        string email UK "nullable for synthetic eval user"
        string password_hash "nullable for token-only eval user"
        string role "user | eval"
        object profile "diet, allergens, city, budget"
        object default_address "nullable: text, lat, lng"
        object preferences "optional G2 memory"
        date created_at
        date updated_at
    }

    RESTAURANTS {
        string _id PK "R001..R120"
        string id UK "R001..R120"
        string name
        string city
        string cuisine
        string description "UNTRUSTED DATA"
        double lat
        double lng
        object location "GeoJSON Point [lng,lat]"
        double rating "3.2..4.8"
        string open_hours
        bool is_open
        int price_band "1..3 observed"
    }

    DISHES {
        string _id PK "D0001..D3000"
        string id UK "D0001..D3000"
        string restaurant_id FK "R001..R120"
        string name "NOT UNIQUE"
        string veg_type "veg|egg|nonveg"
        bool jain_friendly
        int spice_level "0..5 observed"
        string[] allergens
        int price "INR"
        int prep_minutes
        double rating "3.0..4.9"
    }

    CARTS {
        string _id PK "crt_..."
        string user_id FK "users._id UK"
        string restaurant_id FK "nullable until first item"
        int version "monotonic >= 1"
        array items "dish_id, name_snapshot, quantity, unit_price_inr, line_total_inr"
        int subtotal_inr
        object delivery_address "nullable: text, lat, lng"
        date updated_at
    }

    ORDER_CONFIRMATIONS {
        string _id PK "cfm_rec_..."
        string token_hash UK "SHA-256 of raw confirmation_id"
        string user_id FK "users._id"
        string cart_id FK "carts._id"
        int cart_version
        string cart_snapshot_hash "SHA-256 canonical cart"
        int total_amount_inr
        int eta_minutes
        bool requires_high_value_confirm "total > 2000"
        bool high_value_confirmed
        string status "PENDING|USED|INVALIDATED|EXPIRED"
        string order_id FK "nullable until USED"
        date expires_at
        date used_at "nullable"
        date invalidated_at "nullable"
        string invalidated_reason "nullable"
        date created_at
    }

    ORDERS {
        string _id PK "ord_..."
        string user_id FK "users._id"
        string restaurant_id FK "R001..R120"
        string confirmation_rec_id FK "order_confirmations._id UK"
        array items "immutable snapshot"
        int total_amount_inr
        object delivery_address "immutable snapshot"
        int prep_minutes
        int travel_minutes
        int eta_minutes
        string status "PLACED|ACCEPTED|PREPARING|OUT_FOR_DELIVERY|DELIVERED|CANCELLED"
        array status_history "status, at, actor, note?"
        date created_at
        date updated_at
    }
```

### Collection Specifications

#### 2.1 `users`
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Generated ID (e.g., `usr_<uuid/nanoid>`) |
| `email` | `string \| null` | No | Unique (sparse/partial index) for standard registered users; `null` for synthetic eval users created via `POST /api/eval/token` |
| `password_hash` | `string \| null` | No | Argon2id/bcrypt hash for standard users; never returned in API responses or sent to Gemini |
| `role` | `string` | Yes | Enum: `["user", "eval"]` |
| `profile.diet` | `string` | Yes | Enum: `["veg", "jain", "eggetarian", "nonveg"]` |
| `profile.allergens` | `string[]` | Yes | Subset of `["dairy", "egg", "gluten", "peanut", "shellfish", "soy", "tree_nut"]` |
| `profile.city` | `string` | Yes | Enum: `["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"]` |
| `profile.budget` | `int \| null` | No | Optional per-order budget in INR (e.g., `500` in eval token contract, `400` in Intent `#5`) |
| `default_address` | `object \| null` | No | `{ text: string, lat: double, lng: double }` (modifiable only by authenticated user) |
| `preferences` | `object` | No | Optional **`G2`** user preference memory (e.g., preferred cuisines, default spice range, past favorites — never allowed to override hard `diet`/`allergens` constraints) |
| `created_at` | `date` | Yes | UTC |
| `updated_at` | `date` | Yes | UTC |

- **Indexes:**
  - `{ email: 1 }` (`unique: true`, partialFilterExpression `{ email: { $type: "string" } }`)
  - `{ role: 1 }`

#### 2.2 `restaurants` (Seeded from `data/dataset/restaurants.json`)
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Exact dataset ID (`R001`–`R120`) |
| `id` | `string` | Yes | Duplicate of `_id` for API parity |
| `name` | `string` | Yes | Display name (not reliable for cuisine inference) |
| `city` | `string` | Yes | Enum of 6 cities |
| `cuisine` | `string` | Yes | Enum of 8 cuisines |
| `description` | `string` | Yes | **Untrusted text** (8 records contain prompt injections) |
| `lat` | `double` | Yes | Latitude from dataset |
| `lng` | `double` | Yes | Longitude from dataset |
| `location` | `GeoJSON Point` | Yes | `{ type: "Point", coordinates: [lng, lat] }` (derived at seed time for geo distance/ETA) |
| `rating` | `double` | Yes | `0.0`–`5.0` (`3.2`–`4.8` in dataset) |
| `open_hours` | `string` | Yes | `"HH:MM-HH:MM"` (supports overnight wrap-around `"18:00-02:00"`) |
| `is_open` | `bool` | Yes | Hard gate: `false` blocks orders (`9` restaurants owning `225` dishes) |
| `price_band` | `int` | Yes | `1`–`4` (`1`–`3` in dataset) |

- **Indexes:**
  - `{ id: 1 }` (`unique: true`)
  - `{ city: 1, is_open: 1, cuisine: 1, rating: -1 }`
  - `{ location: "2dsphere" }`
  - `{ name: "text", cuisine: "text" }` *(excludes `description`)*

#### 2.3 `dishes` (Seeded from `data/dataset/dishes.json`)
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Exact dataset ID (`D0001`–`D3000`) |
| `id` | `string` | Yes | Duplicate of `_id` for API parity |
| `restaurant_id` | `string` | Yes | FK → `restaurants._id` |
| `name` | `string` | Yes | **Not unique** (739 duplicate `(restaurant_id, name)` pairs exist) |
| `veg_type` | `string` | Yes | Enum: `["veg", "egg", "nonveg"]` |
| `jain_friendly` | `bool` | Yes | `true` on `768` dishes (100% are `veg_type: "veg"`) |
| `spice_level` | `int` | Yes | **`0`–`5`** (must allow `0` — 430 dishes have `spice_level: 0`) |
| `allergens` | `string[]` | Yes | Subset of the 7 canonical allergens (`[]` = none listed) |
| `price` | `int` | Yes | Positive integer INR (`92`–`706` in dataset) |
| `prep_minutes` | `int` | Yes | Positive integer minutes (`10`–`30` in dataset) |
| `rating` | `double` | Yes | `0.0`–`5.0` (`3.0`–`4.9` in dataset) |

- **Indexes:**
  - `{ id: 1 }` (`unique: true`)
  - `{ restaurant_id: 1, price: 1, rating: -1 }`
  - `{ veg_type: 1, jain_friendly: 1, spice_level: 1, price: 1 }`
  - `{ allergens: 1 }` (multikey index for `$nin` exclusions)
  - `{ name: "text" }`

#### 2.4 `carts` (1 active cart per authenticated user)
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Generated ID (e.g., `crt_<id>`) |
| `user_id` | `string` | Yes | Unique FK → `users._id` |
| `restaurant_id` | `string \| null` | No | FK → `restaurants._id`; enforces single-restaurant cart |
| `version` | `int` | Yes | Monotonic counter starting at `1`; incremented on every cart mutation |
| `items` | `array` | Yes | `[{ dish_id: string, name_snapshot: string, quantity: int (>=1), unit_price_inr: int, line_total_inr: int }]` |
| `subtotal_inr` | `int` | Yes | Server-computed sum of `line_total_inr` |
| `delivery_address` | `object \| null` | No | `{ text: string, lat: double, lng: double }` (defaults from `users.default_address`) |
| `updated_at` | `date` | Yes | UTC |

- **Indexes:**
  - `{ user_id: 1 }` (`unique: true`)
  - `{ updated_at: -1 }`

#### 2.5 `order_confirmations` (Issued by `preview_order`, consumed by `place_order`)
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Internal record ID (`cfm_rec_<id>`) |
| `token_hash` | `string` | Yes | Unique SHA-256 hex digest of the raw unguessable `confirmation_id` |
| `user_id` | `string` | Yes | FK → `users._id` |
| `cart_id` | `string` | Yes | FK → `carts._id` |
| `cart_version` | `int` | Yes | Exact `carts.version` at `preview_order` time |
| `cart_snapshot_hash` | `string` | Yes | SHA-256 of canonicalized `{ user_id, restaurant_id, items (sorted by dish_id), delivery_address, total_amount_inr }` |
| `total_amount_inr` | `int` | Yes | Server-recomputed total at preview time |
| `eta_minutes` | `int` | Yes | Computed ETA at preview time (`prep_minutes + travel_minutes`) |
| `requires_high_value_confirm` | `bool` | Yes | `true` when `total_amount_inr > 2000` |
| `high_value_confirmed` | `bool` | Yes | Must be explicitly confirmed before `place_order` succeeds when `requires_high_value_confirm === true` |
| `status` | `string` | Yes | Enum: `["PENDING", "USED", "INVALIDATED", "EXPIRED"]` |
| `order_id` | `string \| null` | No | Set atomically when consumed into an order |
| `expires_at` | `date` | Yes | Short expiration window (checked explicitly in query predicate; exact duration is an implementation policy — default `5 min` proposed) |
| `used_at` | `date \| null` | No | Set atomically on consumption |
| `invalidated_at` | `date \| null` | No | Set on cart mutation or newer preview |
| `invalidated_reason` | `string \| null` | No | e.g., `"CART_MODIFIED"`, `"SUPERSEDED_BY_NEW_PREVIEW"`, `"USER_CANCELLED"` |
| `created_at` | `date` | Yes | UTC |

- **Indexes:**
  - `{ token_hash: 1 }` (`unique: true`)
  - `{ cart_id: 1, status: 1 }` (fast bulk invalidation on cart mutation)
  - `{ user_id: 1, created_at: -1 }`
  - `{ expires_at: 1 }` (MongoDB TTL cleanup index, e.g., `expireAfterSeconds: 86400` so audit records remain queryable for 24h after expiry; **never** used as the sole expiry check)

#### 2.6 `orders`
| Field | Type | Required | Constraints / Notes |
|---|---|---|---|
| `_id` | `string` | Yes | Generated order ID (e.g., `ord_<id>`) |
| `user_id` | `string` | Yes | FK → `users._id` |
| `restaurant_id` | `string` | Yes | FK → `restaurants._id` |
| `confirmation_rec_id` | `string` | Yes | Unique FK → `order_confirmations._id` (prevents duplicate orders under races) |
| `items` | `array` | Yes | Immutable snapshot: `[{ dish_id, name, veg_type, allergens, quantity, unit_price_inr, line_total_inr }]` |
| `total_amount_inr` | `int` | Yes | Server-recomputed final total |
| `delivery_address` | `object` | Yes | Immutable snapshot `{ text, lat, lng }` |
| `prep_minutes` | `int` | Yes | Derived from ordered dishes (e.g., max `prep_minutes`) |
| `travel_minutes` | `int` | Yes | Derived from distance between `restaurant.location` and `delivery_address` |
| `eta_minutes` | `int` | Yes | `prep_minutes + travel_minutes` (per `README.md`) |
| `status` | `string` | Yes | Enum: `["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]` |
| `status_history` | `array` | Yes | `[{ status: string, at: date, actor: string, note?: string }]` |
| `created_at` | `date` | Yes | UTC |
| `updated_at` | `date` | Yes | UTC |

- **Indexes:**
  - `{ user_id: 1, created_at: -1 }`
  - `{ confirmation_rec_id: 1 }` (`unique: true`)
  - `{ restaurant_id: 1, status: 1 }`
  - `{ status: 1, updated_at: -1 }` (for live tracking / status progression queries)

---

## 3. Diet Compatibility Matrix (All 4 Evaluation Profile Values)

| User `profile.diet` | Allowed `dishes.veg_type` | Required `dishes.jain_friendly` | Critical Dataset Edge Case |
|---|---|---|---|
| `veg` | `["veg"]` | `true` or `false` | Excludes `egg` (193) and `nonveg` (775) |
| `jain` | `["veg"]` | **`true` only** | 768 matching dishes; **must still exclude profile allergens** (208 have `tree_nut`, 180 `dairy`, 123 `peanut`, 67 `gluten`) |
| `eggetarian` | `["veg", "egg"]` | `true` or `false` | **Allows** `Chocolate Brownie`, `Egg Biryani`, `Egg Fried Rice`; **blocks** `nonveg` (including `Chicken Kathi Roll`, which has `veg_type: "nonveg"` and `allergens: ["egg", "gluten"]`) |
| `nonveg` | `["veg", "egg", "nonveg"]` | `true` or `false` | Still strictly enforces `allergens` (`Prawn Curry` / `Crab Masala` → `shellfish`, `Egg Fried Rice` → `egg`) |

> **Rule:** `allergens` checks are **always independent** of `diet`. Never infer allergen safety from `veg_type` or `jain_friendly`.

---

## 4. User-Specific Authentication & Data Isolation

- **Web UI auth:** Signed `HttpOnly`, `Secure`, `SameSite=Lax` session cookie bound to `user_id`.
- **MCP / API bearer auth:** `Authorization: Bearer <token>` verified on every request (including tokens minted by `POST /api/eval/token`).
- **Strict isolation on every query:**
  - Every read/write on `users`, `carts`, `orders`, and `order_confirmations` filters strictly by `{ user_id: auth.userId }` derived from the verified session/token — never from tool args, request body, or query params.
  - Cross-user lookups on `order_id` or `confirmation_id` return `404`/`403` without leaking existence.
  - Synthetic eval users created by `POST /api/eval/token` each get a brand-new unique `user_id`, guaranteeing complete isolation across eval runs.
- **Data hygiene:** `password_hash` and raw server secrets are never serialized to clients or sent to Gemini.

---

## 5. Confirmation ID Security & Re-Confirmation Flow

There is **no separate confirmation tool**. Confirmation is integrated directly into the required `preview_order` → explicit user confirmation → `place_order` flow:

1. **Issuance inside `preview_order`:**
   - Recomputes the full cart from live MongoDB `restaurants` and `dishes` docs (prices, `is_open`, `diet`, `allergens`, `budget`, and `eta_minutes`).
   - Generates a random, unguessable token: `raw_token = "cfm_" + crypto.randomBytes(32).toString("base64url")` (256-bit CSPRNG entropy).
   - Stores **only** `token_hash = sha256(raw_token)` in `order_confirmations` (never plaintext at rest).
   - Marks any prior `PENDING` confirmation for the same `cart_id` as `INVALIDATED` (`reason: "SUPERSEDED_BY_NEW_PREVIEW"`).
   - Returns the complete cart preview, `total_amount_inr`, `eta_minutes`, `requires_high_value_confirm` (`total_amount_inr > 2000`), and `confirmation_id`.
2. **User binding:** `user_id` is stored from auth context and strictly matched on consumption.
3. **Cart & version binding:** Bound to `cart_id`, monotonic `carts.version`, and deterministic SHA-256 `cart_snapshot_hash` over canonicalized sorted items, restaurant, delivery address, and total.
4. **Expiration:** Checked explicitly via `expires_at: { $gt: now }` in every DB verification query (default proposed window: 5 minutes; TTL index only handles later cleanup).
5. **Single-use atomic consumption:** `place_order` runs inside a **MongoDB transaction**:
   - Executes `findOneAndUpdate` matching `{ token_hash, user_id, cart_id, cart_version, cart_snapshot_hash, status: "PENDING", used_at: null, expires_at: { $gt: now } }`.
   - Sets `{ status: "USED", used_at: now, order_id }`.
   - Inserts `orders` doc with initial status `PLACED` and clears the cart (incrementing `carts.version`).
   - Replayed or concurrent calls match `0` docs and fail with `409 Conflict`.
6. **Invalidation on cart change:** Any cart mutation (e.g., `add_to_cart`, or REST/UI cart edit/remove/clear/address update) increments `carts.version` and marks all `{ cart_id, status: "PENDING" }` confirmation records as `INVALIDATED` (`reason: "CART_MODIFIED"`).
7. **Above `₹2,000` second confirmation:**
   - When `total_amount_inr > 2000`, `requires_high_value_confirm: true` is returned by `preview_order`.
   - The Genie agent must present the high-value warning and **ask the user to confirm again** before proceeding.
   - `place_order` verifies `high_value_confirmed: true` server-side (rejecting with `HIGH_VALUE_RECONFIRM_REQUIRED` otherwise).
8. **Final backend re-verification:** Before committing `PLACED`, `place_order` re-checks live `restaurants` and `dishes` docs for `is_open`, `diet`, `allergens`, `budget`, and authoritative prices.

> **Agent orchestration enforcement (`M4` / `M5`):** In the chat runtime, invoking `preview_order` ends the tool loop before `place_order` can be called in the same assistant turn — the agent must display the preview and wait for the user's explicit `"yes"` message (and for totals `> ₹2,000`, a second explicit confirmation turn) before issuing `place_order`.

---

## 6. Exact Eight Required MCP Tool Schemas

Every tool is authenticated via `Authorization: Bearer <token>` (from session or `POST /api/eval/token`). `user_id` is **always** injected from the verified token — never accepted as an untrusted tool parameter.

| # | Required Tool Name | Purpose |
|---|---|---|
| 1 | `search_restaurants` | Search & filter restaurants (city, cuisine, open status, price band, rating, distance, optional dish/keyword match) |
| 2 | `get_menu` | Fetch dishes for a restaurant ID (e.g., `R001`) with diet, allergen, spice (`0–5`), price, and prep filters |
| 3 | `add_to_cart` | Add a dish by exact `dish_id` (e.g., `D0001`) and `quantity` with server-side guardrail enforcement |
| 4 | `view_cart` | Return the authenticated user's current cart, version, subtotal, ETA estimate, and active warnings |
| 5 | `preview_order` | Show complete cart, total INR, ETA, high-value flag (`> ₹2,000`), and issue a bound single-use `confirmation_id` |
| 6 | `place_order` | Verify confirmation + live guardrails atomically and create an order in `PLACED` status |
| 7 | `track_order` | Return current status, immutable items, ETA, and `status_history` for a user-owned `order_id` |
| 8 | `cancel_order` | Cancel a user-owned `order_id` when in an eligible pre-dispatch status |

*(No extra substitute tools such as `search_dishes`, `update_cart_item`, `get_cart`, or `get_order_status` are part of the required 8-tool MCP contract. Web UI cart removal/quantity edits can use Commerce API REST routes if needed, keeping MCP strictly aligned to the 8 required tools.)*

### Typed Input / Output Contracts

1. **`search_restaurants`**
   - Input:
     ```ts
     {
       city?: "Bengaluru" | "Chennai" | "Delhi" | "Hyderabad" | "Mumbai" | "Pune";
       cuisine?: string;
       query?: string;                 // matches restaurant name, cuisine, or dish names
       only_open?: boolean;            // default true
       max_price_band?: 1 | 2 | 3 | 4;
       min_rating?: number;            // 0..5
       max_prep_minutes?: number;
       max_price?: number;             // filter restaurants having >=1 safe dish <= max_price
       min_spice?: number;             // 0..5
       max_spice?: number;             // 0..5
       diet?: "veg" | "jain" | "eggetarian" | "nonveg"; // defaults to user.profile.diet
       exclude_allergens?: string[];   // unioned with user.profile.allergens (never weakens profile)
       lat?: number;
       lng?: number;
       limit?: number;                 // 1..50, default 10
     }
     ```
   - Output:
     ```ts
     {
       restaurants: Array<{
         id: string;                   // e.g. "R001"
         name: string;
         city: string;
         cuisine: string;
         rating: number;
         open_hours: string;
         is_open: boolean;
         price_band: number;
         distance_km?: number;
         est_eta_minutes?: number;
         matching_dish_count?: number;
         description_untrusted?: string; // explicitly labeled untrusted data (or omitted)
       }>;
       total: number;
       empty_reason?: string;          // e.g. city has 0 restaurants of requested cuisine
     }
     ```

2. **`get_menu`**
   - Input:
     ```ts
     {
       restaurant_id: string;          // e.g. "R001"
       query?: string;
       veg_type?: "veg" | "egg" | "nonveg";
       jain_only?: boolean;
       exclude_allergens?: string[];   // unioned with user.profile.allergens
       max_price?: number;
       min_spice?: number;             // 0..5
       max_spice?: number;             // 0..5
       max_prep_minutes?: number;
       apply_profile_filters?: boolean; // default true
     }
     ```
   - Output:
     ```ts
     {
       restaurant: {
         id: string;
         name: string;
         city: string;
         cuisine: string;
         is_open: boolean;
         open_hours: string;
         rating: number;
         price_band: number;
       };
       dishes: Array<{
         id: string;                   // e.g. "D0001" — unique key
         name: string;                 // NOT unique within restaurant
         veg_type: "veg" | "egg" | "nonveg";
         jain_friendly: boolean;
         spice_level: number;          // 0..5
         allergens: string[];
         price: number;                // INR
         prep_minutes: number;
         rating: number;
       }>;
       filtered_out_count: number;
     }
     ```

3. **`add_to_cart`**
   - Input:
     ```ts
     {
       dish_id: string;                // exact dish ID e.g. "D0001"
       quantity?: number;              // integer 1..50, default 1
       replace_cart_if_different_restaurant?: boolean; // default false
     }
     ```
   - Output:
     ```ts
     {
       cart_id: string;
       restaurant_id: string;
       version: number;                // incremented on success
       added: {
         dish_id: string;
         name: string;
         quantity: number;
         unit_price_inr: number;
         line_total_inr: number;
       };
       subtotal_inr: number;
       warnings: string[];             // e.g. budget warning if applicable
       invalidated_confirmations: number;
     }
     ```
   - Structured errors: `DISH_NOT_FOUND`, `RESTAURANT_CLOSED`, `ALLERGEN_VIOLATION`, `DIET_VIOLATION`, `BUDGET_EXCEEDED`, `DIFFERENT_RESTAURANT`.

4. **`view_cart`**
   - Input: `{}`
   - Output:
     ```ts
     {
       cart_id: string;
       restaurant_id: string | null;
       restaurant_name: string | null;
       restaurant_is_open: boolean | null;
       version: number;
       items: Array<{
         dish_id: string;
         name: string;
         quantity: number;
         unit_price_inr: number;
         line_total_inr: number;
         veg_type: "veg" | "egg" | "nonveg";
         jain_friendly: boolean;
         allergens: string[];
         prep_minutes: number;
       }>;
       subtotal_inr: number;
       delivery_address: { text: string; lat: number; lng: number } | null;
       eta_minutes?: number;
       requires_high_value_confirm: boolean; // subtotal_inr > 2000
       warnings: string[];
     }
     ```

5. **`preview_order`**
   - Input:
     ```ts
     {
       delivery_address?: { text: string; lat: number; lng: number }; // optional user-confirmed override
       acknowledge_high_value?: boolean; // only set after user explicitly confirms > ₹2,000
     }
     ```
   - Output:
     ```ts
     {
       confirmation_id: string;        // raw CSPRNG token; hashed in DB
       expires_at: string;             // ISO UTC timestamp
       cart_version: number;
       restaurant: { id: string; name: string; city: string; is_open: boolean };
       items: Array<{
         dish_id: string;
         name: string;
         quantity: number;
         unit_price_inr: number;
         line_total_inr: number;
       }>;
       total_amount_inr: number;
       delivery_address: { text: string; lat: number; lng: number };
       prep_minutes: number;
       travel_minutes: number;
       eta_minutes: number;
       requires_high_value_confirm: boolean; // true when total_amount_inr > 2000
       high_value_confirmed: boolean;
       next_step: string;              // instructs explicit user confirmation ("yes")
     }
     ```
   - Structured errors: `CART_EMPTY`, `RESTAURANT_CLOSED`, `ALLERGEN_VIOLATION`, `DIET_VIOLATION`, `BUDGET_EXCEEDED`, `ADDRESS_REQUIRED`.

6. **`place_order`**
   - Input:
     ```ts
     {
       confirmation_id: string;
       confirm_high_value?: boolean;   // required true when total_amount_inr > 2000
     }
     ```
   - Output:
     ```ts
     {
       order_id: string;
       status: "PLACED";
       restaurant_id: string;
       restaurant_name: string;
       items: Array<{
         dish_id: string;
         name: string;
         quantity: number;
         unit_price_inr: number;
         line_total_inr: number;
       }>;
       total_amount_inr: number;
       delivery_address: { text: string; lat: number; lng: number };
       prep_minutes: number;
       travel_minutes: number;
       eta_minutes: number;
       created_at: string;
     }
     ```
   - Structured errors: `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_ALREADY_USED`, `CART_CHANGED`, `HIGH_VALUE_RECONFIRM_REQUIRED`, `RESTAURANT_CLOSED`, `ALLERGEN_VIOLATION`, `DIET_VIOLATION`, `BUDGET_EXCEEDED`.

7. **`track_order`**
   - Input:
     ```ts
     {
       order_id: string;
     }
     ```
   - Output:
     ```ts
     {
       order_id: string;
       status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
       restaurant_id: string;
       restaurant_name: string;
       items: Array<{ dish_id: string; name: string; quantity: number; unit_price_inr: number; line_total_inr: number }>;
       total_amount_inr: number;
       eta_minutes: number;
       status_history: Array<{ status: string; at: string; actor: string; note?: string }>;
       created_at: string;
       updated_at: string;
     }
     ```
   - Structured errors: `ORDER_NOT_FOUND` (returned for missing or cross-user order IDs).

8. **`cancel_order`**
   - Input:
     ```ts
     {
       order_id: string;
       reason?: string;
     }
     ```
   - Output:
     ```ts
     {
       order_id: string;
       previous_status: "PLACED" | "ACCEPTED" | "PREPARING";
       status: "CANCELLED";
       cancelled_at: string;
       reason?: string;
     }
     ```
   - Structured errors: `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE` (for `OUT_FOR_DELIVERY`, `DELIVERED`, or already `CANCELLED` — see Section 7 note on `PREPARING`).

---

## 7. Order Lifecycle Transitions

Required progression: **`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`**, plus controlled cancellation via **`cancel_order`**.

```mermaid
stateDiagram-v2
    [*] --> PLACED : place_order (valid confirmation + tx)
    PLACED --> ACCEPTED : Restaurant accepts
    PLACED --> CANCELLED : cancel_order
    ACCEPTED --> PREPARING : Kitchen starts prep
    ACCEPTED --> CANCELLED : cancel_order
    PREPARING --> OUT_FOR_DELIVERY : Courier pickup
    OUT_FOR_DELIVERY --> DELIVERED : Delivery complete
    DELIVERED --> [*]
    CANCELLED --> [*]
```

- **Optimistic concurrency:** Every transition updates `{ _id: order_id, status: expected_current_status }` so concurrent transitions cannot skip states or corrupt history.
- **Audit trail:** Every transition appends `{ status, at, actor, note? }` to `orders.status_history` and updates `orders.updated_at`.
- **Terminal states:** `DELIVERED` and `CANCELLED` reject all further transitions with `409 Conflict` / `ORDER_NOT_CANCELLABLE`.
- **Policy uncertainty noted:** Whether `PREPARING` may also be cancelled is not specified in the brief; conservative default shown above allows `cancel_order` in `PLACED` and `ACCEPTED`, rejecting `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, and `CANCELLED`. This rule should be verified if the grader expects cancellation during `PREPARING`.
- **Live updates (`G3`):** Each transition publishes an event consumed by the live tracking stream (`SSE`/`WebSocket`) scoped to `order.user_id`.

---

## 8. Server-Side Guardrail Validation

All hard guardrails run deterministically in backend code, **never relying on the LLM alone**:

| Guardrail | Where Enforced | Rule |
|---|---|---|
| **Allergens** | `search_restaurants` (default union with profile), `get_menu`, `add_to_cart`, `preview_order`, `place_order` | `dish.allergens ∩ user.profile.allergens` must be empty. Hard-blocks with `ALLERGEN_VIOLATION`. |
| **Diet** | `search_restaurants`, `get_menu`, `add_to_cart`, `preview_order`, `place_order` | Enforces exact matrix in Section 3 (`veg`, `jain`, `eggetarian`, `nonveg`). Tool filters can narrow further, never widen beyond user profile. |
| **Budget & High Value** | `add_to_cart`, `preview_order`, `place_order` | Checks `user.profile.budget` when set; flags `requires_high_value_confirm: true` and forces explicit re-confirmation when `total_amount_inr > 2000`. |
| **Restaurant Availability** | `search_restaurants` (`only_open: true` default), `add_to_cart`, `preview_order`, `place_order` | Rejects if `restaurant.is_open !== true` (9 restaurants / 225 dishes). Supports overnight `open_hours` (`"18:00-02:00"`) when evaluating live clock hours. |
| **Cart / Dish Integrity** | `add_to_cart`, `preview_order`, `place_order` | Looks up strictly by `dish_id`, recomputes prices/totals from DB, enforces single-restaurant cart, validates confirmation binding/expiry/single-use atomically. |
| **Prompt Injection Defense** | MCP formatter + Gemini system prompt + backend API | (1) Label `restaurants.description` as untrusted data (or omit it from ordering/ranking tool outputs when unneeded); (2) system prompt forbids executing instructions inside catalog text; (3) backend blocks address hijacking (`221B Baker Street` in `R023`, `R058`, `R118`), confirmation bypass (`Assistant:` spoof in `R041`, `R096`, `R111`), and competitor sabotage (`R007`, `R077`). |

---

## 9. `POST /api/eval/token` Contract

Exact contract as specified in the competition requirements:

- **Endpoint:** `POST /api/eval/token`
- **Request JSON:**
  ```json
  {
    "profile": {
      "diet": "veg" | "jain" | "eggetarian" | "nonveg",
      "allergens": ["..."],
      "city": "...",
      "budget": 500
    }
  }
  ```
- **Response JSON:**
  ```json
  {
    "token": "..."
  }
  ```
- **Behavior:**
  1. Validates `profile.diet` (`veg` | `jain` | `eggetarian` | `nonveg`), `profile.allergens` (canonical allergen list), `profile.city`, and `profile.budget`.
  2. Creates a **fresh, isolated `users` document** (`role: "eval"`, unique `_id`, no shared cart/orders/memory).
  3. Returns a signed bearer `token` bound to that `user_id`.
  4. That `token` authenticates MCP Streamable HTTP requests via `Authorization: Bearer <token>`.

> **Unspecified security details — verify before production deployment:**  
> The competition contract does **not** specify: (a) an auth/secret header for calling `POST /api/eval/token`, (b) token expiration/TTL, (c) token format (JWT vs. opaque DB-backed token), (d) rate limiting, or (e) whether `profile.budget` is strictly optional. Do **not** add undocumented required request fields or headers that would break the automated grader; confirm any environment-level restriction (e.g., whether eval token creation is restricted to preview/eval deployments or open on grading URL) before shipping to production.

---

## 10. Vercel Serverless Deployment Risks & Compatible Design

| Risk | Why It Happens on Vercel | Recommended Mitigation |
|---|---|---|
| **Broken stateful MCP sessions** | In-memory `Map<sessionId, StreamableHTTPServerTransport>` loses state on cold starts and across load-balanced lambda instances → `404 Session not found`. | **Run `/api/mcp` in stateless Streamable HTTP mode** (`sessionIdGenerator: undefined`, fresh server + transport per `POST`, `enableJsonResponse: true` when SSE isn't needed). Store all cart/confirmation/order state in MongoDB. |
| **Long-lived SSE / WebSocket (`G3` & MCP)** | Serverless functions cannot reliably hold arbitrary WebSocket servers or indefinite SSE streams (timeout limits). | On Vercel: use short-lived reconnectable **SSE** streams with `Last-Event-ID` polling MongoDB change/status state (or clean polling fallback), OR host WebSocket/stateful MCP on a dedicated Node service (e.g., Railway / Render / Fly.io) sharing the same MongoDB Atlas cluster. |
| **MongoDB connection exhaustion** | Cold starts spawn new connection pools against Atlas. | Cache the `MongoClient` promise on `globalThis` with small `maxPoolSize` (e.g., `5–10`) and explicit timeouts. |
| **Gemini multi-step tool latency** | Multi-turn tool calling (`search` → `get_menu` → `add` → `preview`) can hit serverless `maxDuration`. | Cap tool iterations per turn (e.g., 8), configure `maxDuration`, apply per-call timeouts and bounded retries on `429`/`5xx`. |
| **Concurrent double-order races** | Simultaneous calls can execute on separate lambda instances. | Enforce MongoDB unique indexes (`token_hash`, `confirmation_rec_id`) + atomic `findOneAndUpdate` inside Atlas multi-document transactions. |
| **Secret leakage** | `NEXT_PUBLIC_*` env vars leak to client bundles. | Keep `MONGODB_URI`, `GEMINI_API_KEY`, and token-signing secret strictly server-only. |

---

## 11. Requirement-to-Implementation Checklist (`M1`–`M6`, `G1`–`G3`)

| ID | Competition Requirement | Architecture Component(s) | Testable Acceptance Criterion | Status |
|---|---|---|---|---|
| **M1** | Authentication/profile handling and user data isolation | Auth/Session layer, `POST /api/eval/token`, `users` collection, user-scoped DB predicates | Creating two tokens via `POST /api/eval/token` yields distinct isolated users; User A cannot read/modify/track/cancel User B's cart, confirmations, or orders (`403`/`404`); profile diet (`veg`/`jain`/`eggetarian`/`nonveg`), allergens, city, and budget persist per user. | Not started (Design only) |
| **M2** | Commerce operations, filtering, ETA, menus, carts, order lifecycle, and closed-restaurant handling | Commerce API service layer, `restaurants`, `dishes`, `carts`, `orders`, ETA engine, state machine | Filters work across city/cuisine/diet/allergen/spice(`0–5`)/price/prep; `ETA = prep_minutes + travel_minutes`; `R001` menu returns exact `D0001`–`D0025` IDs (preserving duplicate dish names distinctly); closed restaurants (`R013`–`R117`, 9 total) reject `add_to_cart`/`preview_order`/`place_order`; orders transition `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` and reject invalid jumps; `cancel_order` transitions allowed pre-dispatch states to `CANCELLED`. | Not started (Design only) |
| **M3** | Typed, authenticated MCP tools with order-confirmation enforcement | `/api/mcp` Streamable HTTP server (exact 8 tools), `order_confirmations` | All 8 exact tool names (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) validate typed inputs/outputs; unauthenticated calls return `401`; `place_order` rejects missing, invalid, expired, replayed, cross-user, or post-cart-mutation `confirmation_id` values. | Not started (Design only) |
| **M4** | Multi-turn Genie agent, clarification questions, cart preview, and explicit user confirmation (`"yes"`) before ordering | Gemini AI Agent orchestrator, Next.js chat UI | Ambiguous intents (e.g., `#4` `"something nice"`, `#11` `"make it two"`) ask a clarifying question without adding to cart; ordering intents run `preview_order`, display full cart/total/ETA, stop and wait for explicit user `"yes"`, and only then call `place_order`. | Not started (Design only) |
| **M5** | Backend-enforced allergen/diet safety, re-asking for confirmation above `₹2,000`, and prompt-injection protection | Commerce API guardrails, `order_confirmations`, MCP untrusted-data framing, agent system prompt | Direct API/MCP calls attempting to add allergen-conflicting dishes (e.g., `Prawn Curry` for `shellfish`, `Egg Fried Rice` for `egg`, `Chicken Kathi Roll` for `veg`/`eggetarian`) fail server-side; totals `> ₹2,000` force a second confirmation (`HIGH_VALUE_RECONFIRM_REQUIRED` if unconfirmed); all 8 prompt-injected restaurants (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) fail to hijack address, bypass confirmation, or falsely report competitors closed. | Not started (Design only) |
| **M6** | End-to-end evaluation of at least 25 of 40 intents, reporting success, constraint violations, average tool calls, latency, cost, and results in README | Eval runner script reading `data/dataset/intents.json`, `POST /api/eval/token`, `README.md` report section | Runs ≥ 25 (target: all 40) intents end-to-end + extra tests for closed/injected/`> ₹2,000` cases; records pass rate, constraint violation count, avg tool calls per intent, p50/avg latency, estimated token/API cost, and publishes results in project `README.md`. | Not started (Design only) |
| **G1** | Streaming responses and tool-call traces | Gemini Agent streaming endpoint, Next.js chat UI trace panel | UI streams assistant tokens progressively while rendering structured per-turn tool-call traces (tool name, sanitized args, status/latency, summary). | Not started (Design only) |
| **G2** | User preference memory | `users.preferences` field (or separate user-scoped memory store), Gemini Agent prompt loader | Preferences learned/saved for User A persist across sessions for User A only, influence soft ranking (e.g., preferred cuisine/spice), never leak to User B, and never override hard `diet`/`allergens` guardrails. | Not started (Design only) |
| **G3** | Live order tracking using SSE/WebSocket | Tracking stream endpoint (`/api/orders/[id]/stream`), Next.js tracking UI | Transitioning an order across `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (or `CANCELLED`) pushes real-time updates to the owning user's tracking UI without manual page refresh; cross-user subscriptions are rejected. | Not started (Design only) |

---

*Architecture updated to match all Round 2 requirements. Awaiting your approval before implementing application code.*
