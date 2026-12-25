import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import { DELETE as cartDelete, GET as cartGet, PATCH as cartPatch, POST as cartPost } from "../src/app/api/cart/route";
import { POST as loginPost } from "../src/app/api/auth/login/route";
import { POST as registerPost } from "../src/app/api/auth/register/route";
import { DELETE as orderDelete, GET as orderGet, PATCH as orderPatch } from "../src/app/api/orders/[id]/route";
import { GET as orderStreamGet } from "../src/app/api/orders/[id]/stream/route";
import { GET as ordersGet, POST as ordersPost } from "../src/app/api/orders/route";
import { GET as profileGet, PATCH as profilePatch } from "../src/app/api/profile/route";
import { GET as menuGet } from "../src/app/api/restaurants/[id]/menu/route";
import { GET as restaurantsGet } from "../src/app/api/restaurants/route";
import { verifyBearerToken } from "../src/lib/auth";
import {
  cartsCollection,
  dishesCollection,
  orderConfirmationsCollection,
  ordersCollection,
  restaurantsCollection,
  usersCollection,
} from "../src/lib/collections";
import { hashPassword, verifyPassword } from "../src/lib/models/user";
import { closeMongoClient, getDb } from "../src/lib/mongodb";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

const hasLiveConfig = Boolean(
  process.env.MONGODB_URI && process.env.AUTH_SECRET
);

test("password hashing uses salted scrypt and timing-safe verification", () => {
  const hash1 = hashPassword("StrongPass123!");
  const hash2 = hashPassword("StrongPass123!");
  assert.notEqual(hash1, hash2); // unique random salt
  assert.equal(verifyPassword("StrongPass123!", hash1), true);
  assert.equal(verifyPassword("WrongPassword!", hash1), false);
  assert.equal(verifyPassword("StrongPass123!", "malformed"), false);
});

test("all Phase 4B Commerce REST and G3 SSE routes reject unauthenticated requests with 401", async () => {
  const checks = [
    profileGet(new Request("http://localhost:3000/api/profile")),
    profilePatch(
      new Request("http://localhost:3000/api/profile", {
        method: "PATCH",
        body: "{}",
      })
    ),
    restaurantsGet(new Request("http://localhost:3000/api/restaurants")),
    menuGet(new Request("http://localhost:3000/api/restaurants/R001/menu"), {
      params: Promise.resolve({ id: "R001" }),
    }),
    cartGet(new Request("http://localhost:3000/api/cart")),
    cartPost(
      new Request("http://localhost:3000/api/cart", {
        method: "POST",
        body: "{}",
      })
    ),
    cartPatch(
      new Request("http://localhost:3000/api/cart", {
        method: "PATCH",
        body: "{}",
      })
    ),
    cartDelete(
      new Request("http://localhost:3000/api/cart", { method: "DELETE" })
    ),
    ordersGet(new Request("http://localhost:3000/api/orders")),
    ordersPost(
      new Request("http://localhost:3000/api/orders", {
        method: "POST",
        body: "{}",
      })
    ),
    orderGet(new Request("http://localhost:3000/api/orders/ord_1"), {
      params: Promise.resolve({ id: "ord_1" }),
    }),
    orderPatch(
      new Request("http://localhost:3000/api/orders/ord_1", {
        method: "PATCH",
        body: "{}",
      }),
      { params: Promise.resolve({ id: "ord_1" }) }
    ),
    orderDelete(
      new Request("http://localhost:3000/api/orders/ord_1", {
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "ord_1" }) }
    ),
    orderStreamGet(
      new Request("http://localhost:3000/api/orders/ord_1/stream"),
      { params: Promise.resolve({ id: "ord_1" }) }
    ),
  ];

  const responses = await Promise.all(checks);
  for (const res of responses) {
    assert.equal(res.status, 401);
  }
});

test(
  "Live Atlas Phase 4B end-to-end: auth, browse, cart edit, checkout, G3 SSE, lifecycle, isolation, cleanup",
  { skip: !hasLiveConfig },
  async () => {
    const createdUserIds: string[] = [];
    const emailA = `phase4b_a_${Date.now()}@example.com`;
    const emailB = `phase4b_b_${Date.now()}@example.com`;

    try {
      // 1. Register Alice & Bob
      const regA = await registerPost(
        new Request("http://localhost:3000/api/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: emailA,
            password: "Password123!",
            profile: { diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 1000 },
          }),
        })
      );
      assert.equal(regA.status, 201);
      const { token: tokenA } = (await regA.json()) as { token: string };
      const authA = await verifyBearerToken(tokenA);
      createdUserIds.push(authA.userId);

      // Login works with correct password and fails with wrong password
      const badLogin = await loginPost(
        new Request("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: emailA, password: "WrongPassword" }),
        })
      );
      assert.equal(badLogin.status, 401);

      const okLogin = await loginPost(
        new Request("http://localhost:3000/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: emailA, password: "Password123!" }),
        })
      );
      assert.equal(okLogin.status, 200);

      const regB = await registerPost(
        new Request("http://localhost:3000/api/auth/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            email: emailB,
            password: "Password123!",
            profile: { diet: "nonveg", allergens: [], city: "Bengaluru" },
          }),
        })
      );
      assert.equal(regB.status, 201);
      const { token: tokenB } = (await regB.json()) as { token: string };
      const authB = await verifyBearerToken(tokenB);
      createdUserIds.push(authB.userId);

      // 2. Profile PATCH
      const pPatch = await profilePatch(
        new Request("http://localhost:3000/api/profile", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            preferences: { preferred_spice: "spicy" },
          }),
        })
      );
      assert.equal(pPatch.status, 200);
      const pData = (await pPatch.json()) as {
        preferences: { preferred_spice: string };
      };
      assert.equal(pData.preferences.preferred_spice, "spicy");

      // 3. Browse restaurants & menu
      const restRes = await restaurantsGet(
        new Request("http://localhost:3000/api/restaurants?city=Bengaluru", {
          headers: { authorization: `Bearer ${tokenA}` },
        })
      );
      assert.equal(restRes.status, 200);

      const menuRes = await menuGet(
        new Request("http://localhost:3000/api/restaurants/R001/menu", {
          headers: { authorization: `Bearer ${tokenA}` },
        }),
        { params: Promise.resolve({ id: "R001" }) }
      );
      assert.equal(menuRes.status, 200);

      // 4. Add to cart -> PATCH quantity -> preview -> place
      const addRes = await cartPost(
        new Request("http://localhost:3000/api/cart", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
        })
      );
      assert.equal(addRes.status, 200);

      const patchRes = await cartPatch(
        new Request("http://localhost:3000/api/cart", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ dish_id: "D0001", quantity: 2 }),
        })
      );
      assert.equal(patchRes.status, 200);
      const patchedCart = (await patchRes.json()) as { subtotal_inr: number };
      assert.equal(patchedCart.subtotal_inr, 686);

      const previewRes = await ordersPost(
        new Request("http://localhost:3000/api/orders", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({ action: "preview" }),
        })
      );
      assert.equal(previewRes.status, 200);
      const preview = (await previewRes.json()) as {
        confirmation_id: string;
        total_amount_inr: number;
      };
      assert.equal(preview.total_amount_inr, 686);

      const placeRes = await ordersPost(
        new Request("http://localhost:3000/api/orders", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            action: "place",
            confirmation_id: preview.confirmation_id,
          }),
        })
      );
      assert.equal(placeRes.status, 201);
      const placed = (await placeRes.json()) as {
        order_id: string;
        status: string;
      };
      assert.equal(placed.status, "PLACED");

      // 5. Cross-user isolation on order & G3 SSE stream
      const bobOrderRes = await orderGet(
        new Request(`http://localhost:3000/api/orders/${placed.order_id}`, {
          headers: { authorization: `Bearer ${tokenB}` },
        }),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(bobOrderRes.status, 404);

      const bobStreamRes = await orderStreamGet(
        new Request(
          `http://localhost:3000/api/orders/${placed.order_id}/stream`,
          { headers: { authorization: `Bearer ${tokenB}` } }
        ),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(bobStreamRes.status, 404);

      // 6. G3 SSE stream emits initial order event for Alice
      const sseController = new AbortController();
      const aliceStreamRes = await orderStreamGet(
        new Request(
          `http://localhost:3000/api/orders/${placed.order_id}/stream`,
          {
            headers: { authorization: `Bearer ${tokenA}` },
            signal: sseController.signal,
          }
        ),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(aliceStreamRes.status, 200);
      const reader = aliceStreamRes.body!.getReader();
      const firstChunk = await reader.read();
      const chunkText = new TextDecoder().decode(firstChunk.value);
      assert.ok(chunkText.includes("event: order"));
      assert.ok(chunkText.includes('"status":"PLACED"'));
      sseController.abort();
      await reader.cancel().catch(() => undefined);

      // 7. Lifecycle advance PLACED -> ACCEPTED -> PREPARING, then cancel rejected
      const accRes = await orderPatch(
        new Request(`http://localhost:3000/api/orders/${placed.order_id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(accRes.status, 200);
      assert.equal(((await accRes.json()) as { status: string }).status, "ACCEPTED");

      const prepRes = await orderPatch(
        new Request(`http://localhost:3000/api/orders/${placed.order_id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({}),
        }),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(prepRes.status, 200);
      assert.equal(((await prepRes.json()) as { status: string }).status, "PREPARING");

      const badCancel = await orderDelete(
        new Request(`http://localhost:3000/api/orders/${placed.order_id}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${tokenA}` },
        }),
        { params: Promise.resolve({ id: placed.order_id }) }
      );
      assert.equal(badCancel.status, 409);
    } finally {
      if (createdUserIds.length > 0) {
        const db = await getDb();
        await Promise.all([
          ordersCollection(db).deleteMany({ user_id: { $in: createdUserIds } }),
          orderConfirmationsCollection(db).deleteMany({
            user_id: { $in: createdUserIds },
          }),
          cartsCollection(db).deleteMany({ user_id: { $in: createdUserIds } }),
          usersCollection(db).deleteMany({ _id: { $in: createdUserIds } }),
        ]);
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
