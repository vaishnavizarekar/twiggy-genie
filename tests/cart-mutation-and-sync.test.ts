import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import { GET as cartGet } from "../src/app/api/cart/route";
import { POST as evalTokenPost } from "../src/app/api/eval/token/route";
import { runAgentTurn } from "../src/lib/agent/orchestrator";
import { verifyBearerToken } from "../src/lib/auth";
import {
  cartsCollection,
  conversationsCollection,
  dishesCollection,
  orderConfirmationsCollection,
  ordersCollection,
  restaurantsCollection,
  usersCollection,
} from "../src/lib/collections";
import { closeMongoClient, getDb } from "../src/lib/mongodb";
import {
  addToCart,
  previewOrder,
  viewCart,
} from "../src/lib/services/commerce";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

const hasLiveConfig = Boolean(
  process.env.MONGODB_URI && process.env.AUTH_SECRET
);

test(
  "Live MongoDB Atlas cart mutation regression suite (all 10 scenarios)",
  { skip: !hasLiveConfig },
  async () => {
    const db = await getDb();
    const createdUserIds: string[] = [];

    try {
      // Create isolated test user matching reproduction profile: Pune, nonveg, avoids peanut, gluten, shellfish
      const tokRes = await evalTokenPost(
        new Request("http://localhost:3000/api/eval/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            profile: {
              diet: "nonveg",
              allergens: ["peanut", "gluten", "shellfish"],
              city: "Pune",
              budget: 2000,
            },
          }),
        })
      );
      assert.equal(tokRes.status, 200);
      const { token } = (await tokRes.json()) as { token: string };
      const auth = await verifyBearerToken(token);
      createdUserIds.push(auth.userId);

      // Seed synthetic multi-item cart using R017 (Pune North Indian): D0416 (Butter Chicken (Special) ₹286) & D0403 (Rogan Josh ₹343)
      await addToCart(auth, { dish_id: "D0416", quantity: 2 }, db);
      await addToCart(auth, { dish_id: "D0403", quantity: 1 }, db);

      // Issue a pending confirmation to test invalidation on mutations
      const previewBefore = await previewOrder(auth, {}, db);
      assert.equal(previewBefore.total_amount_inr, 915);

      const cartDocBefore = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      console.log(
        "[Atlas Cart BEFORE]",
        JSON.stringify({
          version: cartDocBefore?.version,
          subtotal_inr: cartDocBefore?.subtotal_inr,
          items: cartDocBefore?.items.map((i) => ({
            dish_id: i.dish_id,
            name: i.name_snapshot,
            qty: i.quantity,
          })),
        })
      );

      // 8. Verify chat cart summary / view_cart matches REST GET /api/cart
      const restCartBefore = (await (
        await cartGet(
          new Request("http://localhost:3000/api/cart", {
            headers: { authorization: `Bearer ${token}` },
          })
        )
      ).json()) as { subtotal_inr: number; items: Array<{ quantity: number }> };
      const svcCartBefore = await viewCart(auth, db);
      assert.equal(restCartBefore.subtotal_inr, svcCartBefore.subtotal_inr);
      assert.equal(restCartBefore.subtotal_inr, 915);

      // 7. Ambiguous "remove item from my cart" asks clarifying question & NEVER adds a different dish
      const tAmbiguous = await runAgentTurn(auth, {
        message: "remove item from my cart",
        db,
      });
      assert.equal(
        tAmbiguous.traces.some((t) => t.tool === "add_to_cart"),
        false
      );
      assert.ok(tAmbiguous.reply.includes("Butter Chicken (Special)"));
      assert.ok(tAmbiguous.reply.includes("Rogan Josh"));

      // 2. Decrement quantity by one: "remove one Butter Chicken" (2 -> 1)
      const tDecrement = await runAgentTurn(auth, {
        conversationId: tAmbiguous.conversation_id,
        message: "remove one Butter Chicken",
        db,
      });
      assert.equal(tDecrement.traces[0]?.tool, "commerce_update_cart");
      assert.equal(tDecrement.traces[0]?.ok, true);
      // 10. Pending confirmation was invalidated
      const confAfterDec = await orderConfirmationsCollection(db).findOne({
        user_id: auth.userId,
        cart_version: cartDocBefore!.version,
      });
      assert.equal(confAfterDec?.status, "INVALIDATED");

      const cartAfterDec = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      assert.equal(cartAfterDec?.items.length, 2);
      assert.equal(
        cartAfterDec?.items.find((i) => i.dish_id === "D0416")?.quantity,
        1
      );
      assert.equal(cartAfterDec?.subtotal_inr, 629); // 286 + 343

      // 1. Remove one item from multi-item cart: "remove Rogan Josh"
      const tRemoveRogan = await runAgentTurn(auth, {
        conversationId: tAmbiguous.conversation_id,
        message: "remove Rogan Josh",
        db,
      });
      assert.equal(tRemoveRogan.traces[0]?.tool, "commerce_update_cart");
      const cartAfterRogan = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      assert.equal(cartAfterRogan?.items.length, 1);
      assert.equal(cartAfterRogan?.items[0]?.dish_id, "D0416");
      assert.equal(cartAfterRogan?.subtotal_inr, 286);

      // 3. Remove the last item: "remove Butter Chicken" -> cart becomes empty
      const tRemoveLast = await runAgentTurn(auth, {
        conversationId: tAmbiguous.conversation_id,
        message: "remove Butter Chicken",
        db,
      });
      assert.equal(tRemoveLast.traces[0]?.tool, "commerce_update_cart");
      const cartAfterLast = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      assert.equal(cartAfterLast?.items.length, 0);
      assert.equal(cartAfterLast?.subtotal_inr, 0);

      // Re-populate multi-item cart and issue new confirmation to test clear
      await addToCart(auth, { dish_id: "D0416", quantity: 2 }, db);
      await addToCart(auth, { dish_id: "D0403", quantity: 1 }, db);
      await previewOrder(auth, {}, db);

      // 4 & 5. Clear multi-item cart ("clear") and verify DB is empty + REST GET matches
      const tClear = await runAgentTurn(auth, {
        conversationId: tAmbiguous.conversation_id,
        message: "clear",
        db,
      });
      // 9. Trace emitted for UI refresh
      assert.equal(tClear.traces[0]?.tool, "commerce_clear_cart");
      assert.equal(tClear.traces[0]?.ok, true);
      assert.equal(
        tClear.traces.some((t) => t.tool === "add_to_cart"),
        false
      );

      const cartDocAfterClear = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      console.log(
        "[Atlas Cart AFTER CLEAR]",
        JSON.stringify({
          version: cartDocAfterClear?.version,
          subtotal_inr: cartDocAfterClear?.subtotal_inr,
          items: cartDocAfterClear?.items,
        })
      );
      assert.equal(cartDocAfterClear?.items.length, 0);
      assert.equal(cartDocAfterClear?.subtotal_inr, 0);

      const restCartAfterClear = (await (
        await cartGet(
          new Request("http://localhost:3000/api/cart", {
            headers: { authorization: `Bearer ${token}` },
          })
        )
      ).json()) as { subtotal_inr: number; items: unknown[] };
      assert.equal(restCartAfterClear.items.length, 0);
      assert.equal(restCartAfterClear.subtotal_inr, 0);

      // 6. Repeated clear is safe and keeps DB empty
      const tClearAgain = await runAgentTurn(auth, {
        conversationId: tAmbiguous.conversation_id,
        message: "clear my cart",
        db,
      });
      assert.equal(tClearAgain.traces[0]?.tool, "commerce_clear_cart");
      assert.equal(tClearAgain.traces[0]?.ok, true);
      const cartAfterRepeatClear = await cartsCollection(db).findOne({
        user_id: auth.userId,
      });
      assert.equal(cartAfterRepeatClear?.items.length, 0);
    } finally {
      if (createdUserIds.length > 0) {
        await Promise.all([
          conversationsCollection(db).deleteMany({
            user_id: { $in: createdUserIds },
          }),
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
        const [rCount, dCount] = await Promise.all([
          restaurantsCollection(db).countDocuments(),
          dishesCollection(db).countDocuments(),
        ]);
        assert.equal(rCount, 120);
        assert.equal(dCount, 3000);
      }
      await closeMongoClient();
    }
  }
);
