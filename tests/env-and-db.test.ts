import assert from "node:assert/strict";
import test from "node:test";
import { getMongoEnv, parseEnv } from "../src/lib/env";
import { MONGO_CLIENT_OPTIONS, pingDatabase } from "../src/lib/mongodb";

test("parseEnv accepts a valid server configuration", () => {
  const env = parseEnv({
    MONGODB_URI: "mongodb+srv://user:pass@cluster.example.mongodb.net/twiggy",
    MONGODB_DB_NAME: "twiggy_test",
    AUTH_SECRET: "a".repeat(32),
  });

  assert.equal(env.MONGODB_DB_NAME, "twiggy_test");
  assert.ok(env.MONGODB_URI.startsWith("mongodb+srv://"));
});

test("parseEnv defaults MONGODB_DB_NAME to twiggy_genie", () => {
  const env = parseEnv({
    MONGODB_URI: "mongodb://localhost:27017",
    AUTH_SECRET: "b".repeat(32),
  });

  assert.equal(env.MONGODB_DB_NAME, "twiggy_genie");
});

test("parseEnv rejects missing or invalid MONGODB_URI", () => {
  assert.throws(
    () => parseEnv({ MONGODB_URI: "", AUTH_SECRET: "c".repeat(32) }),
    /MONGODB_URI/
  );
  assert.throws(
    () =>
      parseEnv({
        MONGODB_URI: "https://not-mongo.example.com",
        AUTH_SECRET: "c".repeat(32),
      }),
    /mongodb:\/\//
  );
});

test("parseEnv rejects short, whitespace-only, or placeholder AUTH_SECRET", () => {
  assert.throws(
    () =>
      parseEnv({
        MONGODB_URI: "mongodb://localhost:27017",
        AUTH_SECRET: "too-short",
      }),
    /32 non-whitespace characters/
  );
  assert.throws(
    () =>
      parseEnv({
        MONGODB_URI: "mongodb://localhost:27017",
        AUTH_SECRET: " ".repeat(40),
      }),
    /32 non-whitespace characters/
  );
  assert.throws(
    () =>
      parseEnv({
        MONGODB_URI: "mongodb://localhost:27017",
        AUTH_SECRET: "replace-with-a-random-secret-at-least-32-characters-long",
      }),
    /real random secret/
  );
});

test("parseEnv defaults AUTH_TOKEN_EXPIRY to 24h and validates format", () => {
  const env = parseEnv({
    MONGODB_URI: "mongodb://localhost:27017",
    AUTH_SECRET: "d".repeat(32),
  });
  assert.equal(env.AUTH_TOKEN_EXPIRY, "24h");

  assert.equal(
    parseEnv({
      MONGODB_URI: "mongodb://localhost:27017",
      AUTH_SECRET: "d".repeat(32),
      AUTH_TOKEN_EXPIRY: "12h",
    }).AUTH_TOKEN_EXPIRY,
    "12h"
  );
  assert.throws(
    () =>
      parseEnv({
        MONGODB_URI: "mongodb://localhost:27017",
        AUTH_SECRET: "d".repeat(32),
        AUTH_TOKEN_EXPIRY: "forever",
      }),
    /AUTH_TOKEN_EXPIRY/
  );
});

test("getMongoEnv does not require AUTH_SECRET (for seed/health scripts)", () => {
  const mongo = getMongoEnv({ MONGODB_URI: "mongodb://localhost:27017" });
  assert.equal(mongo.MONGODB_DB_NAME, "twiggy_genie");
});

test("MONGO_CLIENT_OPTIONS uses serverless-safe pool bounds", () => {
  assert.equal(MONGO_CLIENT_OPTIONS.maxPoolSize, 10);
  assert.equal(MONGO_CLIENT_OPTIONS.minPoolSize, 0);
  assert.ok((MONGO_CLIENT_OPTIONS.serverSelectionTimeoutMS ?? 0) > 0);
});

test(
  "live MongoDB ping succeeds when MONGODB_URI is configured",
  { skip: !process.env.MONGODB_URI },
  async () => {
    const ok = await pingDatabase();
    assert.equal(ok, true);
  }
);
