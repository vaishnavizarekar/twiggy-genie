import assert from "node:assert/strict";
import test from "node:test";
import { SignJWT } from "jose";
import { POST as evalTokenPost } from "../src/app/api/eval/token/route";
import {
  AuthError,
  assertResourceOwner,
  extractBearerToken,
  signUserToken,
  verifyBearerToken,
} from "../src/lib/auth";
import {
  buildEvalUserDocument,
  evalTokenRequestSchema,
  isUserOwnedResource,
  toPublicUser,
  userScopedFilter,
} from "../src/lib/models/user";

const TEST_SECRET = "unit-test-secret-key-at-least-32-bytes-long";

test("evalTokenRequestSchema accepts all four required diets and optional budget", () => {
  for (const diet of ["veg", "jain", "eggetarian", "nonveg"] as const) {
    const parsed = evalTokenRequestSchema.parse({
      profile: {
        diet,
        allergens: ["peanut", "peanut"],
        city: "Bengaluru",
        budget: 500,
      },
    });
    assert.equal(parsed.profile.diet, diet);
    // Deduplicates repeated allergens
    assert.deepEqual(parsed.profile.allergens, ["peanut"]);
  }

  const withoutBudget = evalTokenRequestSchema.parse({
    profile: { diet: "veg", allergens: [], city: "Delhi" },
  });
  assert.equal(withoutBudget.profile.budget, undefined);
});

test("evalTokenRequestSchema rejects invalid diet, city, allergen, or budget", () => {
  assert.equal(
    evalTokenRequestSchema.safeParse({
      profile: { diet: "vegan", allergens: [], city: "Bengaluru" },
    }).success,
    false
  );
  assert.equal(
    evalTokenRequestSchema.safeParse({
      profile: { diet: "veg", allergens: ["sesame"], city: "Bengaluru" },
    }).success,
    false
  );
  assert.equal(
    evalTokenRequestSchema.safeParse({
      profile: { diet: "veg", allergens: [], city: "Kolkata" },
    }).success,
    false
  );
  assert.equal(
    evalTokenRequestSchema.safeParse({
      profile: { diet: "veg", allergens: [], city: "Pune", budget: -100 },
    }).success,
    false
  );
});

test("signUserToken and verifyBearerToken round-trip and reject tampering", async () => {
  const token = await signUserToken(
    { userId: "usr_alice", role: "eval" },
    TEST_SECRET
  );
  const auth = await verifyBearerToken(token, TEST_SECRET);
  assert.deepEqual(auth, { userId: "usr_alice", role: "eval" });

  // Wrong secret must fail
  await assert.rejects(
    () =>
      verifyBearerToken(token, "different-secret-key-at-least-32-bytes-long"),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );

  // Tampered token must fail
  const tampered = `${token.slice(0, -1)}${token.endsWith("a") ? "b" : "a"}`;
  await assert.rejects(
    () => verifyBearerToken(tampered, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
});

test("verifyBearerToken rejects real signature/payload tampering and non-canonical Base64URL padding bits", async () => {
  const token = await signUserToken(
    { userId: "usr_alice", role: "eval" },
    TEST_SECRET
  );
  const [header, payload, signature] = token.split(".") as [
    string,
    string,
    string,
  ];

  // 1. Actual signature byte tampering (flip middle character of signature)
  const midChar = signature[10] === "A" ? "B" : "A";
  const sigTampered = `${header}.${payload}.${signature.slice(0, 10)}${midChar}${signature.slice(11)}`;
  await assert.rejects(
    () => verifyBearerToken(sigTampered, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );

  // 2. Actual payload tampering (flip middle character of payload)
  const payloadMid = payload[5] === "A" ? "B" : "A";
  const payloadTampered = `${header}.${payload.slice(0, 5)}${payloadMid}${payload.slice(6)}.${signature}`;
  await assert.rejects(
    () => verifyBearerToken(payloadTampered, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );

  // 3. Non-canonical Base64URL trailing padding bits on 43-char HS256 signature
  // Flip bit 0 of the 6-bit index of the last character (same top 4 bits, different padding bits)
  const b64url =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lastIdx = b64url.indexOf(signature.at(-1)!);
  const malleableLast = b64url[lastIdx ^ 1]!;
  const nonCanonicalToken = `${header}.${payload}.${signature.slice(0, -1)}${malleableLast}`;
  assert.equal(
    Buffer.from(signature, "base64url").equals(
      Buffer.from(nonCanonicalToken.split(".")[2]!, "base64url")
    ),
    true
  );
  await assert.rejects(
    () => verifyBearerToken(nonCanonicalToken, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
});

test("extractBearerToken strictly validates Authorization header format", () => {
  assert.equal(extractBearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(extractBearerToken("bearer abc.def.ghi"), "abc.def.ghi");

  assert.throws(
    () => extractBearerToken(null),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
  assert.throws(
    () => extractBearerToken("Basic abc123"),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
  assert.throws(
    () => extractBearerToken("Bearer"),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
});

test("eval users are isolated with unique IDs, distinct tokens, and safe public projection", async () => {
  const userA = buildEvalUserDocument({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 500,
  });
  const userB = buildEvalUserDocument({
    diet: "nonveg",
    allergens: ["shellfish"],
    city: "Chennai",
    budget: 800,
  });

  assert.notEqual(userA._id, userB._id);
  assert.equal(userA.role, "eval");
  assert.equal(userB.role, "eval");

  const tokenA = await signUserToken(
    { userId: userA._id, role: userA.role },
    TEST_SECRET
  );
  const tokenB = await signUserToken(
    { userId: userB._id, role: userB.role },
    TEST_SECRET
  );
  assert.notEqual(tokenA, tokenB);

  const authA = await verifyBearerToken(tokenA, TEST_SECRET);
  assert.equal(isUserOwnedResource(authA.userId, userA._id), true);
  assert.equal(isUserOwnedResource(authA.userId, userB._id), false);

  assert.throws(
    () => assertResourceOwner(authA, userB._id),
    (err: unknown) => err instanceof AuthError && err.status === 403
  );

  // Scoped filter ALWAYS forces auth user_id even if caller passes another user_id
  const filter = userScopedFilter<{ _id: string; user_id: string }>(
    authA.userId,
    { _id: "ord_123", user_id: userB._id }
  );
  assert.equal(filter.user_id, userA._id);
  assert.equal(filter._id, "ord_123");

  // Public projection omits password_hash
  const withHash = { ...userA, password_hash: "secret-hash" };
  const pub = toPublicUser(withHash);
  assert.equal("password_hash" in pub, false);
});

test("verifyBearerToken rejects expired tokens and wrong issuer/audience", async () => {
  const expiredToken = await signUserToken(
    { userId: "usr_expired", role: "eval" },
    { secret: TEST_SECRET, expiresIn: Math.floor(Date.now() / 1000) - 60 }
  );
  await assert.rejects(
    () => verifyBearerToken(expiredToken, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );

  const wrongIssuerToken = await new SignJWT({ role: "eval" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("other-service")
    .setAudience("twiggy-genie-api")
    .setSubject("usr_spoof")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(TEST_SECRET));
  await assert.rejects(
    () => verifyBearerToken(wrongIssuerToken, TEST_SECRET),
    (err: unknown) => err instanceof AuthError && err.status === 401
  );
});

test("evalTokenRequestSchema rejects oversized allergens array", () => {
  const tooMany = Array.from({ length: 21 }, () => "peanut");
  assert.equal(
    evalTokenRequestSchema.safeParse({
      profile: { diet: "veg", allergens: tooMany, city: "Bengaluru" },
    }).success,
    false
  );
});

test("POST /api/eval/token rejects invalid JSON and invalid profiles with 400", async () => {
  const badJsonReq = new Request("http://localhost:3000/api/eval/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not-json",
  });
  const badJsonRes = await evalTokenPost(badJsonReq);
  assert.equal(badJsonRes.status, 400);

  const badProfileReq = new Request("http://localhost:3000/api/eval/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      profile: { diet: "keto", allergens: [], city: "Bengaluru" },
    }),
  });
  const badProfileRes = await evalTokenPost(badProfileReq);
  assert.equal(badProfileRes.status, 400);
});
