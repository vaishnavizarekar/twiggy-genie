/**
 * Safe, idempotent MongoDB index synchronization script.
 * Calls ensureIndexes(db) without deleting collections, documents, or unrelated indexes,
 * and verifies that all expected indexes (including idx_conversations_user_updated) exist.
 *
 * Run with: npx tsx scripts/sync-indexes.ts
 */
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import { ensureIndexes } from "../src/lib/collections";
import { COLLECTION_NAMES } from "../src/lib/constants";
import { closeMongoClient, getDb } from "../src/lib/mongodb";

async function syncIndexes(): Promise<void> {
  const db = await getDb();
  console.log(`Synchronizing indexes on "${db.databaseName}"...`);

  await ensureIndexes(db);

  const expectedByCollection: Record<string, string[]> = {
    [COLLECTION_NAMES.users]: ["uniq_email_when_string", "idx_role"],
    [COLLECTION_NAMES.restaurants]: [
      "uniq_restaurant_id",
      "idx_city_open_cuisine_rating",
      "idx_location_2dsphere",
      "idx_restaurant_text",
    ],
    [COLLECTION_NAMES.dishes]: [
      "uniq_dish_id",
      "idx_restaurant_price_rating",
      "idx_diet_jain_spice_price",
      "idx_allergens_multikey",
      "idx_dish_name_text",
    ],
    [COLLECTION_NAMES.carts]: ["uniq_cart_user", "idx_cart_updated"],
    [COLLECTION_NAMES.orderConfirmations]: [
      "uniq_token_hash",
      "idx_cart_status",
      "idx_user_created",
      "ttl_confirmation_cleanup",
    ],
    [COLLECTION_NAMES.orders]: [
      "idx_orders_user_created",
      "uniq_confirmation_rec_id",
      "idx_restaurant_status",
      "idx_status_updated",
    ],
    [COLLECTION_NAMES.conversations]: ["idx_conversations_user_updated"],
  };

  let missingCount = 0;
  for (const [colName, expected] of Object.entries(expectedByCollection)) {
    const indexes = await db.collection(colName).indexes();
    const names = indexes.map((i) => i.name).filter(Boolean) as string[];
    const missing = expected.filter((reqName) => !names.includes(reqName));
    if (missing.length > 0) {
      missingCount += missing.length;
      console.error(`Collection ${colName} missing indexes:`, missing);
    } else {
      console.log(`Collection ${colName}: OK (${names.join(", ")})`);
    }
  }

  if (missingCount > 0) {
    throw new Error(`Index verification failed: ${missingCount} missing.`);
  }
  console.log("All required MongoDB indexes verified.");
}

syncIndexes()
  .catch((error: unknown) => {
    console.error("Index synchronization failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongoClient();
  });
