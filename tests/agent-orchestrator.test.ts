import assert from "node:assert/strict";
import test from "node:test";
import type { Db } from "mongodb";
import { POST as chatPost } from "../src/app/api/chat/route";
import {
  GeminiServiceError,
  extractRetryAfterMs,
  generateWithRetry,
  isDailyQuotaExhausted,
  isExplicitAffirmativeConfirmation,
  runAgentTurn,
  type GeminiClient,
  type GeminiGenerateResult,
} from "../src/lib/agent/orchestrator";
import { sanitizeTraceArgs } from "../src/lib/agent/tools";
import { COLLECTION_NAMES } from "../src/lib/constants";
import { loadAndValidateDataset } from "../src/lib/dataset";
import type { ChatStreamEvent } from "../src/lib/models/chat";
import { buildEvalUserDocument } from "../src/lib/models/user";
import { getUserPreferences } from "../src/lib/services/memory";

type Doc = Record<string, unknown>;

function matchesFilter(doc: Doc, filter: Doc): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    const val = doc[key];
    if (
      cond !== null &&
      typeof cond === "object" &&
      !Array.isArray(cond) &&
      !(cond instanceof Date)
    ) {
      const ops = cond as Record<string, unknown>;
      if ("$in" in ops && !(ops.$in as unknown[]).includes(val)) return false;
      if (
        "$nin" in ops &&
        Array.isArray(val) &&
        val.some((x) => (ops.$nin as unknown[]).includes(x))
      ) {
        return false;
      }
      if ("$lte" in ops && !(typeof val === "number" && val <= (ops.$lte as number))) return false;
      if ("$gte" in ops && !(typeof val === "number" && val >= (ops.$gte as number))) return false;
      if ("$gt" in ops) {
        const cmp = ops.$gt;
        if (val instanceof Date && cmp instanceof Date) {
          if (!(val.getTime() > cmp.getTime())) return false;
        } else if (!(typeof val === "number" && val > (cmp as number))) {
          return false;
        }
      }
      if ("$regex" in ops) {
        const re = new RegExp(ops.$regex as string, (ops.$options as string) ?? "");
        if (typeof val !== "string" || !re.test(val)) return false;
      }
    } else if (val instanceof Date && cond instanceof Date) {
      if (val.getTime() !== cond.getTime()) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

class InMemoryCollection {
  readonly docs: Doc[] = [];

  find(filter: Doc = {}) {
    let results = this.docs.filter((d) => matchesFilter(d, filter));
    return {
      sort: (spec: Record<string, 1 | -1>) => {
        results = [...results].sort((a, b) => {
          for (const [k, dir] of Object.entries(spec)) {
            const av = a[k] as number | string;
            const bv = b[k] as number | string;
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
          }
          return 0;
        });
        return { toArray: async () => results.map((d) => structuredClone(d)) };
      },
      toArray: async () => results.map((d) => structuredClone(d)),
    };
  }

  async findOne(filter: Doc): Promise<Doc | null> {
    const found = this.docs.find((d) => matchesFilter(d, filter));
    return found ? structuredClone(found) : null;
  }

  async insertOne(doc: Doc) {
    this.docs.push(structuredClone(doc));
    return { acknowledged: true, insertedId: doc._id };
  }

  async updateOne(filter: Doc, update: Doc) {
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx === -1) return { matchedCount: 0, modifiedCount: 0 };
    const target = this.docs[idx]!;
    if (update.$set) Object.assign(target, structuredClone(update.$set));
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc as Record<string, number>)) {
        target[k] = ((target[k] as number) ?? 0) + delta;
      }
    }
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async updateMany(filter: Doc, update: Doc) {
    let modified = 0;
    for (const d of this.docs) {
      if (matchesFilter(d, filter)) {
        if (update.$set) Object.assign(d, structuredClone(update.$set));
        modified += 1;
      }
    }
    return { matchedCount: modified, modifiedCount: modified };
  }

  async findOneAndUpdate(filter: Doc, update: Doc): Promise<Doc | null> {
    const idx = this.docs.findIndex((d) => matchesFilter(d, filter));
    if (idx === -1) return null;
    const target = this.docs[idx]!;
    if (update.$set) Object.assign(target, structuredClone(update.$set));
    if (update.$push) {
      for (const [k, item] of Object.entries(update.$push as Record<string, unknown>)) {
        const arr = (target[k] as unknown[]) ?? [];
        arr.push(structuredClone(item));
        target[k] = arr;
      }
    }
    return structuredClone(target);
  }
}

async function createTestDb() {
  const cols = new Map<string, InMemoryCollection>();
  const getCol = (name: string) => {
    if (!cols.has(name)) cols.set(name, new InMemoryCollection());
    return cols.get(name)!;
  };
  const { restaurants, dishes } = await loadAndValidateDataset();
  for (const r of restaurants) await getCol(COLLECTION_NAMES.restaurants).insertOne(r as unknown as Doc);
  for (const d of dishes) await getCol(COLLECTION_NAMES.dishes).insertOne(d as unknown as Doc);
  return {
    db: { collection: (name: string) => getCol(name) } as unknown as Db,
    getCol,
  };
}

function scriptedGemini(
  steps: Array<() => GeminiGenerateResult>
): GeminiClient {
  let idx = 0;
  return {
    async generate() {
      const fn = steps[idx++];
      if (!fn) {
        return {
          text: "Done.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        };
      }
      return fn();
    },
  };
}

test("POST /api/chat rejects unauthenticated requests with 401", async () => {
  const req = new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: "hi" }),
  });
  const res = await chatPost(req);
  assert.equal(res.status, 401);
});

test("isExplicitAffirmativeConfirmation and sanitizeTraceArgs enforce strict safety", () => {
  assert.equal(isExplicitAffirmativeConfirmation("yes"), true);
  assert.equal(isExplicitAffirmativeConfirmation("Yes, confirm!"), true);
  assert.equal(isExplicitAffirmativeConfirmation("no"), false);
  assert.equal(isExplicitAffirmativeConfirmation("wait, cancel"), false);
  assert.equal(isExplicitAffirmativeConfirmation("order dosa"), false);

  const sanitized = sanitizeTraceArgs({
    confirmation_id: "cfm_super_secret_token_12345",
    dish_id: "D0001",
  });
  assert.equal(sanitized.confirmation_id, "cfm_su***");
  assert.equal(sanitized.dish_id, "D0001");
});

test("orchestrator blocks same-turn place_order after preview_order, streams G1 traces, and places only after explicit 'yes'", async () => {
  const { db, getCol } = await createTestDb();
  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 500,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);

  // Turn 1: Gemini tries to add_to_cart, preview_order, AND sneakily call place_order in the same turn
  const turn1Gemini = scriptedGemini([
    () => ({
      text: "",
      functionCalls: [{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 1 } }],
      usage: { prompt_tokens: 100, candidates_tokens: 20, total_tokens: 120 },
    }),
    () => ({
      text: "",
      functionCalls: [{ name: "preview_order", args: {} }],
      usage: { prompt_tokens: 120, candidates_tokens: 15, total_tokens: 135 },
    }),
    () => ({
      text: "",
      functionCalls: [
        { name: "place_order", args: { confirmation_id: "cfm_fake" } },
      ],
      usage: { prompt_tokens: 130, candidates_tokens: 15, total_tokens: 145 },
    }),
    () => ({
      text: "Here is your preview for Mysore Masala Dosa (₹343). Say yes to confirm.",
      functionCalls: [],
      usage: { prompt_tokens: 140, candidates_tokens: 25, total_tokens: 165 },
    }),
  ]);

  const events: ChatStreamEvent[] = [];
  const turn1 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    {
      message: "Order Mysore Masala Dosa from R001",
      db,
      geminiClient: turn1Gemini,
      onEvent: (e) => events.push(e),
    }
  );

  // Same-turn place_order was blocked!
  const blockedTrace = turn1.traces.find((t) => t.tool === "place_order");
  assert.ok(blockedTrace);
  assert.equal(blockedTrace.ok, false);
  assert.equal(blockedTrace.error_code, "CONFIRMATION_TURN_REQUIRED");
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 0);
  assert.ok(turn1.pending_confirmation);
  assert.ok(events.some((e) => e.type === "trace"));
  assert.ok(events.some((e) => e.type === "delta"));
  assert.ok(events.some((e) => e.type === "done"));

  // Turn 2 (ambiguous / non-affirmative): place_order still blocked
  const turn2 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    {
      conversationId: turn1.conversation_id,
      message: "Wait, what is the ETA?",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: "anything" } }],
          usage: { prompt_tokens: 50, candidates_tokens: 10, total_tokens: 60 },
        }),
        () => ({
          text: "Please confirm with yes to place the order.",
          functionCalls: [],
          usage: { prompt_tokens: 60, candidates_tokens: 10, total_tokens: 70 },
        }),
      ]),
    }
  );
  assert.equal(turn2.traces[0]?.error_code, "EXPLICIT_CONFIRMATION_REQUIRED");
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 0);

  // Turn 3 (explicit "yes"): place_order succeeds using server-bound confirmation
  const turn3 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    {
      conversationId: turn1.conversation_id,
      message: "yes",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: "ignored_llm_guess" } }],
          usage: { prompt_tokens: 50, candidates_tokens: 10, total_tokens: 60 },
        }),
        () => ({
          text: "Order placed!",
          functionCalls: [],
          usage: { prompt_tokens: 60, candidates_tokens: 10, total_tokens: 70 },
        }),
      ]),
    }
  );
  assert.equal(turn3.traces[0]?.ok, true);
  assert.equal(turn3.pending_confirmation, null);
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 1);
});

test("orchestrator enforces two-step confirmation for orders above ₹2,000", async () => {
  const { db, getCol } = await createTestDb();
  const bob = buildEvalUserDocument({
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    budget: 3000,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(bob as unknown as Doc);

  // Turn 1: add 7 x D0001 (₹2,401) + preview_order
  const t1 = await runAgentTurn(
    { userId: bob._id, role: "eval" },
    {
      message: "Order 7 Mysore Masala Dosas",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [{ name: "add_to_cart", args: { dish_id: "D0001", quantity: 7 } }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "",
          functionCalls: [{ name: "preview_order", args: {} }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Total is ₹2,401 (above ₹2,000). Please confirm.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );
  assert.equal(t1.pending_confirmation?.requires_high_value_confirm, true);
  assert.equal(t1.pending_confirmation?.high_value_confirmed, false);

  // Turn 2: First "yes" -> requires SECOND confirmation (even if Gemini retries place_order in same turn!)
  const t2 = await runAgentTurn(
    { userId: bob._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "yes",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: "x" } }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: "x" } }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Since this is over ₹2,000, please confirm one more time.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );
  assert.equal(t2.traces[0]?.error_code, "HIGH_VALUE_RECONFIRM_REQUIRED");
  assert.equal(t2.traces[1]?.error_code, "HIGH_VALUE_RECONFIRM_REQUIRED");
  assert.equal(t2.pending_confirmation?.high_value_confirmed, true);
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 0);

  // Turn 3: Second "yes" -> order placed!
  const t3 = await runAgentTurn(
    { userId: bob._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "yes, confirm",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [{ name: "place_order", args: { confirmation_id: "x" } }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "High-value order placed!",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );
  assert.equal(t3.traces[0]?.ok, true);
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 1);
});

test("G2 preference memory is user-isolated and never overrides diet/allergens", async () => {
  const { db, getCol } = await createTestDb();
  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
  });
  const bob = buildEvalUserDocument({
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);
  await getCol(COLLECTION_NAMES.users).insertOne(bob as unknown as Doc);

  const t1 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    {
      message: "I love South Indian and extra spicy food",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "Noted! Here are spicy South Indian veg options.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );

  const alicePrefs = await getUserPreferences({ userId: alice._id, role: "eval" }, db);
  const bobPrefs = await getUserPreferences({ userId: bob._id, role: "eval" }, db);

  assert.deepEqual(alicePrefs.preferred_cuisines, ["South Indian"]);
  assert.equal(alicePrefs.preferred_spice, "spicy");
  assert.deepEqual(bobPrefs.preferred_cuisines, []);
  assert.equal(bobPrefs.preferred_spice, null);

  // Bob cannot access Alice's conversation_id
  await assert.rejects(
    () =>
      runAgentTurn(
        { userId: bob._id, role: "eval" },
        {
          conversationId: t1.conversation_id,
          message: "hi",
          db,
          geminiClient: scriptedGemini([]),
        }
      ),
    /Conversation was not found/
  );
});

test("generateWithRetry retries transient 503 and fails cleanly on persistent 429/timeout without placing orders", async () => {
  let attempts = 0;
  const recoveringClient: GeminiClient = {
    async generate() {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error("Service Unavailable 503") as Error & { status?: number };
        err.status = 503;
        throw err;
      }
      return {
        text: "Recovered after 503",
        functionCalls: [],
        usage: { prompt_tokens: 5, candidates_tokens: 5, total_tokens: 10 },
      };
    },
  };

  const recovered = await generateWithRetry(
    recoveringClient,
    { systemInstruction: "test", contents: [] },
    { maxRetries: 2, baseDelayMs: 5, timeoutMs: 1000 }
  );
  assert.equal(recovered.text, "Recovered after 503");
  assert.equal(attempts, 2);

  const rateLimitedClient: GeminiClient = {
    async generate() {
      const err = new Error("Too Many Requests 429") as Error & { status?: number };
      err.status = 429;
      throw err;
    },
  };

  await assert.rejects(
    () =>
      generateWithRetry(
        rateLimitedClient,
        { systemInstruction: "test", contents: [] },
        { maxRetries: 1, baseDelayMs: 5, timeoutMs: 1000 }
      ),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === "GEMINI_RATE_LIMITED"
  );

  // Retry-After / retryDelay parsing and daily quota short-circuit
  assert.equal(
    extractRetryAfterMs(new Error('{"retryDelay":"12s"}')),
    12000
  );
  assert.equal(
    extractRetryAfterMs({ headers: new Headers({ "retry-after": "3" }) }),
    3000
  );
  assert.equal(
    isDailyQuotaExhausted(
      new Error("Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier")
    ),
    true
  );

  let dailyAttempts = 0;
  const dailyExhaustedClient: GeminiClient = {
    async generate() {
      dailyAttempts += 1;
      const err = new Error(
        "429 GenerateRequestsPerDayPerProjectPerModel-FreeTier"
      ) as Error & { status?: number };
      err.status = 429;
      throw err;
    },
  };
  await assert.rejects(
    () =>
      generateWithRetry(
        dailyExhaustedClient,
        { systemInstruction: "test", contents: [] },
        { maxRetries: 3, baseDelayMs: 5, timeoutMs: 1000 }
      ),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === "GEMINI_QUOTA_EXHAUSTED"
  );
  assert.equal(dailyAttempts, 1);
});

test("missing GEMINI_API_KEY fails with GEMINI_NOT_CONFIGURED (503) without creating orphan conversations", async () => {
  const { db, getCol } = await createTestDb();
  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);

  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    await assert.rejects(
      () =>
        runAgentTurn(
          { userId: alice._id, role: "eval" },
          { message: "hello", db }
        ),
      (err: unknown) =>
        err instanceof GeminiServiceError &&
        err.status === 503 &&
        err.code === "GEMINI_NOT_CONFIGURED"
    );
    assert.equal(getCol(COLLECTION_NAMES.conversations).docs.length, 0);
  } finally {
    if (prevKey !== undefined) {
      process.env.GEMINI_API_KEY = prevKey;
    }
  }
});

test("orchestrator passes multi-turn conversation history to Gemini on subsequent turns", async () => {
  const { db, getCol } = await createTestDb();
  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);

  const seenContentsLengths: number[] = [];
  let sawFirstTurnInHistory = false;

  const client: GeminiClient = {
    async generate(params) {
      seenContentsLengths.push(params.contents.length);
      if (params.contents.length === 3) {
        const texts = params.contents.map((c) =>
          (c.parts?.[0] as { text?: string } | undefined)?.text ?? ""
        );
        sawFirstTurnInHistory =
          texts[0] === "hello" && texts[1] === "Hi! How can I help?";
      }
      return {
        text:
          params.contents.length === 1
            ? "Hi! How can I help?"
            : "Here are spicy veg options.",
        functionCalls: [],
        usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
      };
    },
  };

  const t1 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    { message: "hello", db, geminiClient: client }
  );
  const t2 = await runAgentTurn(
    { userId: alice._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "recommend spicy veg food",
      db,
      geminiClient: client,
    }
  );

  assert.deepEqual(seenContentsLengths, [1, 3]);
  assert.equal(sawFirstTurnInHistory, true);
  assert.equal(t2.reply, "Here are spicy veg options.");
});

test("regression: Butter Chicken (Special) 1 item + 'yes' blocks redundant preview/add_to_cart, places 1 order, and repeated 'yes' creates no duplicate", async () => {
  const { db, getCol } = await createTestDb();
  const user = buildEvalUserDocument({
    diet: "nonveg",
    allergens: [],
    city: "Pune",
    budget: 2000,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(user as unknown as Doc);

  // Turn 1: Add 1x Butter Chicken (Special) (D0416, ₹286) and preview_order
  const t1 = await runAgentTurn(
    { userId: user._id, role: "eval" },
    {
      message: "add 1 Butter Chicken (Special) and preview",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [
            { name: "add_to_cart", args: { dish_id: "D0416", quantity: 1 } },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "",
          functionCalls: [{ name: "preview_order", args: {} }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Preview: 1x Butter Chicken (Special) ₹286. Reply yes to confirm.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );
  assert.equal(t1.pending_confirmation?.total_amount_inr, 286);

  // Turn 2: User replies "yes". Even if Gemini tries redundant add_to_cart + preview_order before place_order,
  // orchestrator blocks both and places exactly 1 order for 1x Butter Chicken (Special) (₹286).
  const t2 = await runAgentTurn(
    { userId: user._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "yes",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [
            { name: "add_to_cart", args: { dish_id: "D0416", quantity: 1 } },
            { name: "preview_order", args: {} },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "",
          functionCalls: [
            {
              name: "place_order",
              args: { confirmation_id: "USE_PENDING_CONFIRMATION" },
            },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Order placed for 1x Butter Chicken (Special) ₹286.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );

  assert.equal(t2.traces[0]?.error_code, "CART_MUTATION_NOT_REQUESTED");
  assert.equal(t2.traces[1]?.error_code, "CONFIRMATION_ALREADY_ACTIVE");
  assert.equal(t2.traces[2]?.tool, "place_order");
  assert.equal(t2.traces[2]?.ok, true);
  assert.equal(t2.pending_confirmation, null);

  const orders = getCol(COLLECTION_NAMES.orders).docs;
  assert.equal(orders.length, 1);
  assert.equal(orders[0]?.total_amount_inr, 286);
  assert.equal((orders[0]?.items as Array<{ quantity: number }>)[0]?.quantity, 1);

  // Turn 3: Repeated "yes" cannot create a second order even if Gemini calls place_order
  const t3 = await runAgentTurn(
    { userId: user._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "yes",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [
            {
              name: "place_order",
              args: { confirmation_id: "USE_PENDING_CONFIRMATION" },
            },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Your order was already placed.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );
  assert.equal(t3.traces[0]?.error_code, "CONFIRMATION_REQUIRED");
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 1);
});

test("regression: external cart modification between preview and 'yes' invalidates pending confirmation", async () => {
  const { db, getCol } = await createTestDb();
  const user = buildEvalUserDocument({
    diet: "nonveg",
    allergens: [],
    city: "Pune",
    budget: 2000,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(user as unknown as Doc);

  const t1 = await runAgentTurn(
    { userId: user._id, role: "eval" },
    {
      message: "add 1 Butter Chicken (Special) and preview",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [
            { name: "add_to_cart", args: { dish_id: "D0416", quantity: 1 } },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "",
          functionCalls: [{ name: "preview_order", args: {} }],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Preview ready.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );

  // Simulate external cart modification (bumping cart version)
  await getCol(COLLECTION_NAMES.carts).updateOne(
    { user_id: user._id },
    { $inc: { version: 1 } }
  );

  const t2 = await runAgentTurn(
    { userId: user._id, role: "eval" },
    {
      conversationId: t1.conversation_id,
      message: "yes",
      db,
      geminiClient: scriptedGemini([
        () => ({
          text: "",
          functionCalls: [
            {
              name: "place_order",
              args: { confirmation_id: "USE_PENDING_CONFIRMATION" },
            },
          ],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
        () => ({
          text: "Cart changed, please preview again.",
          functionCalls: [],
          usage: { prompt_tokens: 10, candidates_tokens: 5, total_tokens: 15 },
        }),
      ]),
    }
  );

  assert.equal(t2.traces[0]?.error_code, "CONFIRMATION_REQUIRED");
  assert.equal(getCol(COLLECTION_NAMES.orders).docs.length, 0);
});
