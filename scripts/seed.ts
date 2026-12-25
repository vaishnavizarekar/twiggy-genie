/**
 * Idempotent dataset seed script.
 * Reads unmodified files from data/dataset/ and upserts restaurants (R001..R120)
 * and dishes (D0001..D3000) into MongoDB preserving exact original IDs.
 *
 * Run with: npm run seed
 */
import dotenv from "dotenv";

// Load .env.local first (Next.js convention), then fallback to .env
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

import {
  dishesCollection,
  ensureIndexes,
  restaurantsCollection,
} from "../src/lib/collections";
import { loadAndValidateDataset } from "../src/lib/dataset";
import { closeMongoClient, getDb } from "../src/lib/mongodb";

async function seed(): Promise<void> {
  console.log("Loading and validating dataset from data/dataset/...");
  const { restaurants, dishes } = await loadAndValidateDataset();
  console.log(
    `Validated ${restaurants.length} restaurants and ${dishes.length} dishes.`
  );

  const db = await getDb();
  console.log(`Connected to MongoDB database "${db.databaseName}".`);

  console.log("Ensuring collections and indexes...");
  await ensureIndexes(db);

  // Upsert restaurants preserving exact _id / id (_id kept in $setOnInsert only)
  const restaurantOps = restaurants.map(({ _id, ...fields }) => ({
    updateOne: {
      filter: { _id },
      update: { $set: fields, $setOnInsert: { _id } },
      upsert: true,
    },
  }));
  const rResult = await restaurantsCollection(db).bulkWrite(restaurantOps, {
    ordered: false,
  });

  // Upsert dishes preserving exact _id / id (never keyed by name!)
  const dishOps = dishes.map(({ _id, ...fields }) => ({
    updateOne: {
      filter: { _id },
      update: { $set: fields, $setOnInsert: { _id } },
      upsert: true,
    },
  }));
  const dResult = await dishesCollection(db).bulkWrite(dishOps, {
    ordered: false,
  });

  const [rCount, dCount] = await Promise.all([
    restaurantsCollection(db).countDocuments(),
    dishesCollection(db).countDocuments(),
  ]);

  console.log("Seed complete:");
  console.log(
    `  restaurants: upserted=${rResult.upsertedCount}, modified=${rResult.modifiedCount}, matched=${rResult.matchedCount}, total_in_db=${rCount}`
  );
  console.log(
    `  dishes:      upserted=${dResult.upsertedCount}, modified=${dResult.modifiedCount}, matched=${dResult.matchedCount}, total_in_db=${dCount}`
  );
}

seed()
  .catch((error: unknown) => {
    console.error("Dataset seed failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongoClient();
  });
