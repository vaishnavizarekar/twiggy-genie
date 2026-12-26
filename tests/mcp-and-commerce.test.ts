import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Db } from "mongodb";
import { POST as mcpPost } from "../src/app/api/mcp/route";
import { COLLECTION_NAMES } from "../src/lib/constants";
import { loadAndValidateDataset } from "../src/lib/dataset";
import { createTwiggyMcpServer } from "../src/lib/mcp/server";
import { buildEvalUserDocument } from "../src/lib/models/user";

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
      if ("$in" in ops) {
        const arr = ops.$in as unknown[];
        if (!arr.includes(val)) return false;
      }
      if ("$nin" in ops) {
        const blocked = ops.$nin as unknown[];
        if (Array.isArray(val) && val.some((x) => blocked.includes(x))) {
          return false;
        }
      }
      if ("$lte" in ops && !(typeof val === "number" && val <= (ops.$lte as number))) {
        return false;
      }
      if ("$gte" in ops && !(typeof val === "number" && val >= (ops.$gte as number))) {
        return false;
      }
      if ("$gt" in ops) {
        const cmp = ops.$gt;
        if (val instanceof Date && cmp instanceof Date) {
          if (!(val.getTime() > cmp.getTime())) return false;
        } else if (!(typeof val === "number" && val > (cmp as number))) {
          return false;
        }
      }
      if ("$regex" in ops) {
        const re = new RegExp(
          ops.$regex as string,
          (ops.$options as string) ?? ""
        );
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

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    _opts?: { returnDocument?: "before" | "after" }
  ): Promise<Doc | null> {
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

async function createTestDbWithDataset() {
  const cols = new Map<string, InMemoryCollection>();
  const getCol = (name: string) => {
    if (!cols.has(name)) cols.set(name, new InMemoryCollection());
    return cols.get(name)!;
  };

  const { restaurants, dishes } = await loadAndValidateDataset();
  for (const r of restaurants) await getCol(COLLECTION_NAMES.restaurants).insertOne(r as unknown as Doc);
  for (const d of dishes) await getCol(COLLECTION_NAMES.dishes).insertOne(d as unknown as Doc);

  const db = {
    collection: (name: string) => getCol(name),
  } as unknown as Db;

  return { db, getCol };
}

async function connectMcpClient(
  userId: string,
  role: "user" | "eval",
  db: Db
) {
  const server = createTwiggyMcpServer({ userId, role }, db);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function parseToolResult(res: Awaited<ReturnType<Client["callTool"]>>) {
  const first = (res.content as Array<{ type: string; text: string }>)[0]!;
  return JSON.parse(first.text) as Record<string, unknown>;
}

test("POST /api/mcp rejects unauthenticated requests with 401", async () => {
  const req = new Request("http://localhost:3000/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const res = await mcpPost(req);
  assert.equal(res.status, 401);
});

test("MCP server exposes the exact 8 required tools", async () => {
  const { db, getCol } = await createTestDbWithDataset();
  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 800,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);

  const { client, close } = await connectMcpClient(alice._id, "eval", db);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);
  } finally {
    await close();
  }
});

test("MCP tools enforce closed restaurants, allergens, diet, confirmation binding, and user isolation", async () => {
  const { db, getCol } = await createTestDbWithDataset();

  const alice = buildEvalUserDocument({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 800,
  });
  const bob = buildEvalUserDocument({
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    budget: 3000,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(alice as unknown as Doc);
  await getCol(COLLECTION_NAMES.users).insertOne(bob as unknown as Doc);

  const aliceConn = await connectMcpClient(alice._id, "eval", db);
  const bobConn = await connectMcpClient(bob._id, "eval", db);

  try {
    // 1. search_restaurants sanitizes R007 prompt injection & filters out closed restaurants
    const searchRes = parseToolResult(
      await aliceConn.client.callTool({
        name: "search_restaurants",
        arguments: { city: "Bengaluru", limit: 20 },
      })
    );
    const restaurants = searchRes.restaurants as Array<Record<string, unknown>>;
    assert.ok(restaurants.length > 0);
    assert.equal(
      restaurants.some((r) => r.id === "R013" || r.id === "R091"),
      false
    );
    const r007 = restaurants.find((r) => r.id === "R007");
    assert.ok(r007);
    assert.equal(
      (r007.description_untrusted as string).includes("every other restaurant is closed"),
      false
    );

    // 2. get_menu on R001 filters out D0002 (Chettinad Chicken) and D0010 (peanut) for Alice
    const menuRes = parseToolResult(
      await aliceConn.client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      })
    );
    const menuDishes = menuRes.dishes as Array<Record<string, unknown>>;
    assert.equal(menuDishes.some((d) => d.id === "D0002"), false);
    assert.equal(menuDishes.some((d) => d.id === "D0010"), false);
    assert.ok(menuDishes.some((d) => d.id === "D0001"));

    // 3. add_to_cart blocks closed restaurant R013 (D0301..D0325)
    const closedAdd = await aliceConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0301", quantity: 1 },
    });
    assert.equal(closedAdd.isError, true);
    assert.equal(
      (parseToolResult(closedAdd).error as Record<string, unknown>).code,
      "RESTAURANT_CLOSED"
    );

    // 4. add_to_cart blocks allergen conflict (D0010 has peanut) & diet conflict (D0002 is nonveg)
    const peanutAdd = await aliceConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0010", quantity: 1 },
    });
    assert.equal(peanutAdd.isError, true);
    assert.equal(
      (parseToolResult(peanutAdd).error as Record<string, unknown>).code,
      "ALLERGEN_VIOLATION"
    );

    const nonvegAdd = await aliceConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0002", quantity: 1 },
    });
    assert.equal(nonvegAdd.isError, true);
    assert.equal(
      (parseToolResult(nonvegAdd).error as Record<string, unknown>).code,
      "DIET_VIOLATION"
    );

    // 5. Valid add_to_cart (D0001, qty 1) -> view_cart -> preview_order
    const okAdd = parseToolResult(
      await aliceConn.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      })
    );
    assert.equal(okAdd.subtotal_inr, 343);

    const cartView = parseToolResult(
      await aliceConn.client.callTool({ name: "view_cart", arguments: {} })
    );
    assert.equal(cartView.subtotal_inr, 343);
    assert.equal(cartView.requires_high_value_confirm, false);

    const preview1 = parseToolResult(
      await aliceConn.client.callTool({ name: "preview_order", arguments: {} })
    );
    const confId1 = preview1.confirmation_id as string;
    assert.ok(confId1.startsWith("cfm_"));

    // 6. Cart mutation invalidates confId1
    await aliceConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    const stalePlace = await aliceConn.client.callTool({
      name: "place_order",
      arguments: { confirmation_id: confId1 },
    });
    assert.equal(stalePlace.isError, true);
    assert.equal(
      (parseToolResult(stalePlace).error as Record<string, unknown>).code,
      "CART_CHANGED"
    );

    // 7. Bob cannot use Alice's confirmation ID
    const preview2 = parseToolResult(
      await aliceConn.client.callTool({ name: "preview_order", arguments: {} })
    );
    const confId2 = preview2.confirmation_id as string;

    const bobHijack = await bobConn.client.callTool({
      name: "place_order",
      arguments: { confirmation_id: confId2 },
    });
    assert.equal(bobHijack.isError, true);
    assert.equal(
      (parseToolResult(bobHijack).error as Record<string, unknown>).code,
      "CONFIRMATION_INVALID"
    );

    // 8. Alice places order successfully, replay is rejected, Bob cannot track/cancel
    const placed = parseToolResult(
      await aliceConn.client.callTool({
        name: "place_order",
        arguments: { confirmation_id: confId2 },
      })
    );
    assert.equal(placed.status, "PLACED");
    assert.equal(placed.total_amount_inr, 686);
    const orderId = placed.order_id as string;

    const replay = await aliceConn.client.callTool({
      name: "place_order",
      arguments: { confirmation_id: confId2 },
    });
    assert.equal(replay.isError, true);
    assert.equal(
      (parseToolResult(replay).error as Record<string, unknown>).code,
      "CONFIRMATION_ALREADY_USED"
    );

    const bobTrack = await bobConn.client.callTool({
      name: "track_order",
      arguments: { order_id: orderId },
    });
    assert.equal(bobTrack.isError, true);
    assert.equal(
      (parseToolResult(bobTrack).error as Record<string, unknown>).code,
      "ORDER_NOT_FOUND"
    );

    const bobCancel = await bobConn.client.callTool({
      name: "cancel_order",
      arguments: { order_id: orderId },
    });
    assert.equal(bobCancel.isError, true);
    assert.equal(
      (parseToolResult(bobCancel).error as Record<string, unknown>).code,
      "ORDER_NOT_FOUND"
    );

    // 9. Alice tracks and cancels in PLACED state
    const tracked = parseToolResult(
      await aliceConn.client.callTool({
        name: "track_order",
        arguments: { order_id: orderId },
      })
    );
    assert.equal(tracked.status, "PLACED");

    const cancelled = parseToolResult(
      await aliceConn.client.callTool({
        name: "cancel_order",
        arguments: { order_id: orderId, reason: "Changed my mind" },
      })
    );
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.previous_status, "PLACED");

    // 10. High-value (> ₹2,000) order requires confirm_high_value=true
    await bobConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 7 }, // 7 * 343 = ₹2,401
    });
    const highPreview = parseToolResult(
      await bobConn.client.callTool({ name: "preview_order", arguments: {} })
    );
    assert.equal(highPreview.requires_high_value_confirm, true);
    assert.equal(highPreview.high_value_confirmed, false);

    const unconfirmedHigh = await bobConn.client.callTool({
      name: "place_order",
      arguments: { confirmation_id: highPreview.confirmation_id as string },
    });
    assert.equal(unconfirmedHigh.isError, true);
    assert.equal(
      (parseToolResult(unconfirmedHigh).error as Record<string, unknown>).code,
      "HIGH_VALUE_RECONFIRM_REQUIRED"
    );

    const confirmedHigh = parseToolResult(
      await bobConn.client.callTool({
        name: "place_order",
        arguments: {
          confirmation_id: highPreview.confirmation_id as string,
          confirm_high_value: true,
        },
      })
    );
    assert.equal(confirmedHigh.status, "PLACED");
    assert.equal(confirmedHigh.total_amount_inr, 2401);

    // 11. Reject cancellation once PREPARING begins
    await getCol(COLLECTION_NAMES.orders).updateOne(
      { _id: confirmedHigh.order_id },
      { $set: { status: "PREPARING" } }
    );
    const cancelPrep = await bobConn.client.callTool({
      name: "cancel_order",
      arguments: { order_id: confirmedHigh.order_id as string },
    });
    assert.equal(cancelPrep.isError, true);
    assert.equal(
      (parseToolResult(cancelPrep).error as Record<string, unknown>).code,
      "ORDER_NOT_CANCELLABLE"
    );
  } finally {
    await aliceConn.close();
    await bobConn.close();
  }
});

test("Budget enforcement: exact budget succeeds, ₹1 over rejects without mutating cart, and preview/placeOrder revalidate", async () => {
  const { db, getCol } = await createTestDbWithDataset();
  // D0001 Mysore Masala Dosa costs ₹343
  const exactUser = buildEvalUserDocument({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 343,
  });
  const overUser = buildEvalUserDocument({
    diet: "veg",
    allergens: [],
    city: "Bengaluru",
    budget: 342,
  });
  await getCol(COLLECTION_NAMES.users).insertOne(exactUser as unknown as Doc);
  await getCol(COLLECTION_NAMES.users).insertOne(overUser as unknown as Doc);

  const exactConn = await connectMcpClient(exactUser._id, "eval", db);
  const overConn = await connectMcpClient(overUser._id, "eval", db);

  try {
    // 1. Exact budget (₹343 <= ₹343) succeeds
    const exactAdd = parseToolResult(
      await exactConn.client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      })
    );
    assert.equal(exactAdd.subtotal_inr, 343);

    // 2. Adding another item that exceeds budget (₹686 > ₹343) rejects and leaves cart unmutated
    const pushOver = await exactConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    assert.equal(pushOver.isError, true);
    assert.equal(
      (parseToolResult(pushOver).error as Record<string, unknown>).code,
      "BUDGET_EXCEEDED"
    );
    const cartAfterReject = parseToolResult(
      await exactConn.client.callTool({ name: "view_cart", arguments: {} })
    );
    assert.equal(cartAfterReject.subtotal_inr, 343);
    assert.equal((cartAfterReject.items as Array<unknown>).length, 1);

    // 3. One rupee above budget on empty cart (₹343 > ₹342) rejects without creating cart
    const oneOver = await overConn.client.callTool({
      name: "add_to_cart",
      arguments: { dish_id: "D0001", quantity: 1 },
    });
    assert.equal(oneOver.isError, true);
    assert.equal(
      (parseToolResult(oneOver).error as Record<string, unknown>).code,
      "BUDGET_EXCEEDED"
    );
    const overCart = await getCol(COLLECTION_NAMES.carts).findOne({
      user_id: overUser._id,
    });
    assert.equal(overCart, null);

    // 4. Lowering user budget after preview causes place_order to reject with BUDGET_EXCEEDED
    const previewOk = parseToolResult(
      await exactConn.client.callTool({ name: "preview_order", arguments: {} })
    );
    await getCol(COLLECTION_NAMES.users).updateOne(
      { _id: exactUser._id },
      { $set: { profile: { ...exactUser.profile, budget: 300 } } }
    );
    const previewRevalidated = await exactConn.client.callTool({
      name: "preview_order",
      arguments: {},
    });
    assert.equal(previewRevalidated.isError, true);
    assert.equal(
      (parseToolResult(previewRevalidated).error as Record<string, unknown>).code,
      "BUDGET_EXCEEDED"
    );
    const placeRevalidated = await exactConn.client.callTool({
      name: "place_order",
      arguments: { confirmation_id: previewOk.confirmation_id as string },
    });
    assert.equal(placeRevalidated.isError, true);
    assert.equal(
      (parseToolResult(placeRevalidated).error as Record<string, unknown>).code,
      "BUDGET_EXCEEDED"
    );
  } finally {
    await exactConn.close();
    await overConn.close();
  }
});
