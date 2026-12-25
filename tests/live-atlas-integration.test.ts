import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { POST as evalTokenPost } from "../src/app/api/eval/token/route";
import { POST as mcpPost } from "../src/app/api/mcp/route";
import { verifyBearerToken } from "../src/lib/auth";
import {
  cartsCollection,
  dishesCollection,
  orderConfirmationsCollection,
  ordersCollection,
  restaurantsCollection,
  usersCollection,
} from "../src/lib/collections";
import { createTwiggyMcpServer } from "../src/lib/mcp/server";
import { closeMongoClient, getDb, pingDatabase } from "../src/lib/mongodb";

// Load .env.local for live Atlas integration without printing secrets
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

const hasLiveConfig = Boolean(
  process.env.MONGODB_URI && process.env.AUTH_SECRET
);

function parseToolResult(res: Awaited<ReturnType<Client["callTool"]>>) {
  const first = (res.content as Array<{ type: string; text: string }>)[0]!;
  return JSON.parse(first.text) as Record<string, unknown>;
}

test(
  "Live MongoDB Atlas integration: all 8 MCP tools, transactions, expiry, isolation, cancellation, and cleanup",
  { skip: !hasLiveConfig },
  async () => {
    const createdUserIds: string[] = [];
    const createdOrderIds: string[] = [];
    const createdCartIds: string[] = [];

    try {
      // 1. Connectivity & seeded dataset verification
      const pingOk = await pingDatabase();
      assert.equal(pingOk, true);

      const db = await getDb();
      const [restaurantCount, dishCount] = await Promise.all([
        restaurantsCollection(db).countDocuments(),
        dishesCollection(db).countDocuments(),
      ]);
      assert.equal(restaurantCount, 120);
      assert.equal(dishCount, 3000);

      // 2. Mint two isolated users via POST /api/eval/token
      const aliceTokenRes = await evalTokenPost(
        new Request("http://localhost:3000/api/eval/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            profile: {
              diet: "veg",
              allergens: ["peanut"],
              city: "Bengaluru",
              budget: 500,
            },
          }),
        })
      );
      assert.equal(aliceTokenRes.status, 200);
      const { token: aliceToken } = (await aliceTokenRes.json()) as {
        token: string;
      };
      const aliceAuth = await verifyBearerToken(aliceToken);
      createdUserIds.push(aliceAuth.userId);

      const bobTokenRes = await evalTokenPost(
        new Request("http://localhost:3000/api/eval/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            profile: {
              diet: "nonveg",
              allergens: [],
              city: "Bengaluru",
              budget: 1000,
            },
          }),
        })
      );
      assert.equal(bobTokenRes.status, 200);
      const { token: bobToken } = (await bobTokenRes.json()) as {
        token: string;
      };
      const bobAuth = await verifyBearerToken(bobToken);
      createdUserIds.push(bobAuth.userId);

      // 3. Verify real /api/mcp Streamable HTTP endpoint accepts authenticated tools/list
      const mcpHttpRes = await mcpPost(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${aliceToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {},
          }),
        })
      );
      assert.equal(mcpHttpRes.status, 200);
      const mcpHttpJson = (await mcpHttpRes.json()) as {
        result?: { tools?: Array<{ name: string }> };
      };
      const httpToolNames = (mcpHttpJson.result?.tools ?? [])
        .map((t) => t.name)
        .sort();
      assert.deepEqual(httpToolNames, [
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);

      // 4. Connect MCP Client -> Server backed by real MongoDB Atlas (no db override)
      const aliceServer = createTwiggyMcpServer(aliceAuth);
      const aliceClient = new Client({ name: "atlas-alice", version: "1.0.0" });
      const [acTransport, asTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([
        aliceServer.connect(asTransport),
        aliceClient.connect(acTransport),
      ]);

      const bobServer = createTwiggyMcpServer(bobAuth);
      const bobClient = new Client({ name: "atlas-bob", version: "1.0.0" });
      const [bcTransport, bsTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([
        bobServer.connect(bsTransport),
        bobClient.connect(bcTransport),
      ]);

      try {
        // search_restaurants & get_menu against real Atlas
        const search = parseToolResult(
          await aliceClient.callTool({
            name: "search_restaurants",
            arguments: { city: "Bengaluru", limit: 20 },
          })
        );
        const restaurants = search.restaurants as Array<{ id: string }>;
        assert.ok(restaurants.length > 0);
        assert.equal(
          restaurants.some((r) => r.id === "R013" || r.id === "R091"),
          false
        );

        const menu = parseToolResult(
          await aliceClient.callTool({
            name: "get_menu",
            arguments: { restaurant_id: "R001" },
          })
        );
        const dishes = menu.dishes as Array<{ id: string }>;
        assert.ok(dishes.some((d) => d.id === "D0001"));
        assert.equal(dishes.some((d) => d.id === "D0002"), false);
        assert.equal(dishes.some((d) => d.id === "D0010"), false);

        // add_to_cart -> view_cart -> preview_order
        const add1 = parseToolResult(
          await aliceClient.callTool({
            name: "add_to_cart",
            arguments: { dish_id: "D0001", quantity: 1 },
          })
        );
        createdCartIds.push(add1.cart_id as string);
        assert.equal(add1.version, 1);
        assert.equal(add1.subtotal_inr, 343);

        const cart1 = parseToolResult(
          await aliceClient.callTool({ name: "view_cart", arguments: {} })
        );
        assert.equal(cart1.subtotal_inr, 343);

        const preview1 = parseToolResult(
          await aliceClient.callTool({ name: "preview_order", arguments: {} })
        );
        const conf1 = preview1.confirmation_id as string;

        // Cart-version invalidation: adding another item invalidates conf1
        const add2 = parseToolResult(
          await aliceClient.callTool({
            name: "add_to_cart",
            arguments: { dish_id: "D0001", quantity: 1 },
          })
        );
        assert.equal(add2.version, 2);
        assert.equal(add2.invalidated_confirmations, 1);

        const stalePlace = await aliceClient.callTool({
          name: "place_order",
          arguments: { confirmation_id: conf1 },
        });
        assert.equal(stalePlace.isError, true);
        assert.equal(
          (parseToolResult(stalePlace).error as Record<string, unknown>).code,
          "CART_CHANGED"
        );

        // Confirmation expiry test against real Atlas
        const previewExp = parseToolResult(
          await aliceClient.callTool({ name: "preview_order", arguments: {} })
        );
        await orderConfirmationsCollection(db).updateMany(
          { user_id: aliceAuth.userId, status: "PENDING" },
          { $set: { expires_at: new Date(Date.now() - 60_000) } }
        );
        const expiredPlace = await aliceClient.callTool({
          name: "place_order",
          arguments: { confirmation_id: previewExp.confirmation_id as string },
        });
        assert.equal(expiredPlace.isError, true);
        assert.equal(
          (parseToolResult(expiredPlace).error as Record<string, unknown>).code,
          "CONFIRMATION_EXPIRED"
        );

        // Fresh preview -> cross-user rejection -> real MongoDB transaction place_order -> replay rejection
        const preview2 = parseToolResult(
          await aliceClient.callTool({ name: "preview_order", arguments: {} })
        );
        const conf2 = preview2.confirmation_id as string;

        const bobHijack = await bobClient.callTool({
          name: "place_order",
          arguments: { confirmation_id: conf2 },
        });
        assert.equal(bobHijack.isError, true);
        assert.equal(
          (parseToolResult(bobHijack).error as Record<string, unknown>).code,
          "CONFIRMATION_INVALID"
        );

        const placed = parseToolResult(
          await aliceClient.callTool({
            name: "place_order",
            arguments: { confirmation_id: conf2 },
          })
        );
        assert.equal(placed.status, "PLACED");
        assert.equal(placed.total_amount_inr, 686);
        const aliceOrderId = placed.order_id as string;
        createdOrderIds.push(aliceOrderId);

        // Single-use replay rejection
        const replay = await aliceClient.callTool({
          name: "place_order",
          arguments: { confirmation_id: conf2 },
        });
        assert.equal(replay.isError, true);
        assert.equal(
          (parseToolResult(replay).error as Record<string, unknown>).code,
          "CONFIRMATION_ALREADY_USED"
        );

        // Cross-user isolation on track_order and cancel_order
        const bobTrack = await bobClient.callTool({
          name: "track_order",
          arguments: { order_id: aliceOrderId },
        });
        assert.equal(bobTrack.isError, true);
        assert.equal(
          (parseToolResult(bobTrack).error as Record<string, unknown>).code,
          "ORDER_NOT_FOUND"
        );

        const bobCancel = await bobClient.callTool({
          name: "cancel_order",
          arguments: { order_id: aliceOrderId },
        });
        assert.equal(bobCancel.isError, true);
        assert.equal(
          (parseToolResult(bobCancel).error as Record<string, unknown>).code,
          "ORDER_NOT_FOUND"
        );

        // Alice tracks and cancels in PLACED state
        const tracked = parseToolResult(
          await aliceClient.callTool({
            name: "track_order",
            arguments: { order_id: aliceOrderId },
          })
        );
        assert.equal(tracked.status, "PLACED");

        const cancelled = parseToolResult(
          await aliceClient.callTool({
            name: "cancel_order",
            arguments: {
              order_id: aliceOrderId,
              reason: "Live integration test",
            },
          })
        );
        assert.equal(cancelled.status, "CANCELLED");

        // Bob places > ₹2,000 order -> confirm_high_value required -> PREPARING blocks cancel
        const bobAdd = parseToolResult(
          await bobClient.callTool({
            name: "add_to_cart",
            arguments: { dish_id: "D0001", quantity: 7 },
          })
        );
        createdCartIds.push(bobAdd.cart_id as string);

        const bobPreview = parseToolResult(
          await bobClient.callTool({ name: "preview_order", arguments: {} })
        );
        assert.equal(bobPreview.requires_high_value_confirm, true);

        const bobPlaced = parseToolResult(
          await bobClient.callTool({
            name: "place_order",
            arguments: {
              confirmation_id: bobPreview.confirmation_id as string,
              confirm_high_value: true,
            },
          })
        );
        assert.equal(bobPlaced.status, "PLACED");
        const bobOrderId = bobPlaced.order_id as string;
        createdOrderIds.push(bobOrderId);

        await ordersCollection(db).updateOne(
          { _id: bobOrderId },
          { $set: { status: "PREPARING" } }
        );
        const bobCancelPrep = await bobClient.callTool({
          name: "cancel_order",
          arguments: { order_id: bobOrderId },
        });
        assert.equal(bobCancelPrep.isError, true);
        assert.equal(
          (parseToolResult(bobCancelPrep).error as Record<string, unknown>)
            .code,
          "ORDER_NOT_CANCELLABLE"
        );
      } finally {
        await Promise.all([
          aliceClient.close(),
          aliceServer.close(),
          bobClient.close(),
          bobServer.close(),
        ]);
      }
    } finally {
      // Clean up ONLY test users, carts, confirmations, and orders (never restaurants/dishes)
      if (createdUserIds.length > 0) {
        const db = await getDb();
        await Promise.all([
          ordersCollection(db).deleteMany({
            user_id: { $in: createdUserIds },
          }),
          orderConfirmationsCollection(db).deleteMany({
            user_id: { $in: createdUserIds },
          }),
          cartsCollection(db).deleteMany({
            user_id: { $in: createdUserIds },
          }),
          usersCollection(db).deleteMany({
            _id: { $in: createdUserIds },
          }),
        ]);

        // Verify original dataset counts remain untouched
        const [rAfter, dAfter] = await Promise.all([
          restaurantsCollection(db).countDocuments(),
          dishesCollection(db).countDocuments(),
        ]);
        assert.equal(rAfter, 120);
        assert.equal(dAfter, 3000);
      }

      await closeMongoClient();
    }
  }
);
