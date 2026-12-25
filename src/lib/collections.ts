import { Collection, Db } from "mongodb";
import { COLLECTION_NAMES } from "./constants";
import type { DishDocument, RestaurantDocument } from "./models/catalog";
import type { ConversationDocument } from "./models/chat";
import type {
  CartDocument,
  OrderConfirmationDocument,
  OrderDocument,
} from "./models/commerce";
import type { UserDocument } from "./models/user";

/** Typed collection helpers for all Twiggy Genie MongoDB collections. */
export function usersCollection(db: Db): Collection<UserDocument> {
  return db.collection<UserDocument>(COLLECTION_NAMES.users);
}

export function restaurantsCollection(db: Db): Collection<RestaurantDocument> {
  return db.collection<RestaurantDocument>(COLLECTION_NAMES.restaurants);
}

export function dishesCollection(db: Db): Collection<DishDocument> {
  return db.collection<DishDocument>(COLLECTION_NAMES.dishes);
}

export function cartsCollection(db: Db): Collection<CartDocument> {
  return db.collection<CartDocument>(COLLECTION_NAMES.carts);
}

export function orderConfirmationsCollection(
  db: Db
): Collection<OrderConfirmationDocument> {
  return db.collection<OrderConfirmationDocument>(
    COLLECTION_NAMES.orderConfirmations
  );
}

export function ordersCollection(db: Db): Collection<OrderDocument> {
  return db.collection<OrderDocument>(COLLECTION_NAMES.orders);
}

export function conversationsCollection(
  db: Db
): Collection<ConversationDocument> {
  return db.collection<ConversationDocument>(COLLECTION_NAMES.conversations);
}

/**
 * Creates all indexes documented in ARCHITECTURE.md (idempotent).
 * Safe to run repeatedly during seeding or environment setup.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  // users
  await usersCollection(db).createIndexes([
    {
      name: "uniq_email_when_string",
      key: { email: 1 },
      unique: true,
      partialFilterExpression: { email: { $type: "string" } },
    },
    { name: "idx_role", key: { role: 1 } },
  ]);

  // restaurants
  await restaurantsCollection(db).createIndexes([
    { name: "uniq_restaurant_id", key: { id: 1 }, unique: true },
    {
      name: "idx_city_open_cuisine_rating",
      key: { city: 1, is_open: 1, cuisine: 1, rating: -1 },
    },
    { name: "idx_location_2dsphere", key: { location: "2dsphere" } },
    // Intentionally excludes `description` (contains untrusted prompt-injection text)
    { name: "idx_restaurant_text", key: { name: "text", cuisine: "text" } },
  ]);

  // dishes
  await dishesCollection(db).createIndexes([
    { name: "uniq_dish_id", key: { id: 1 }, unique: true },
    {
      name: "idx_restaurant_price_rating",
      key: { restaurant_id: 1, price: 1, rating: -1 },
    },
    {
      name: "idx_diet_jain_spice_price",
      key: { veg_type: 1, jain_friendly: 1, spice_level: 1, price: 1 },
    },
    { name: "idx_allergens_multikey", key: { allergens: 1 } },
    { name: "idx_dish_name_text", key: { name: "text" } },
  ]);

  // carts (indexes prepared for Phase 3 commerce routes)
  await db.collection(COLLECTION_NAMES.carts).createIndexes([
    { name: "uniq_cart_user", key: { user_id: 1 }, unique: true },
    { name: "idx_cart_updated", key: { updated_at: -1 } },
  ]);

  // order_confirmations (indexes prepared for Phase 3 confirmation protocol)
  await db.collection(COLLECTION_NAMES.orderConfirmations).createIndexes([
    { name: "uniq_token_hash", key: { token_hash: 1 }, unique: true },
    { name: "idx_cart_status", key: { cart_id: 1, status: 1 } },
    { name: "idx_user_created", key: { user_id: 1, created_at: -1 } },
    // Cleanup-only TTL (24h after expires_at); app queries ALWAYS check expires_at > now
    {
      name: "ttl_confirmation_cleanup",
      key: { expires_at: 1 },
      expireAfterSeconds: 86400,
    },
  ]);

  // orders (indexes prepared for Phase 3 lifecycle routes)
  await db.collection(COLLECTION_NAMES.orders).createIndexes([
    { name: "idx_orders_user_created", key: { user_id: 1, created_at: -1 } },
    {
      name: "uniq_confirmation_rec_id",
      key: { confirmation_rec_id: 1 },
      unique: true,
    },
    { name: "idx_restaurant_status", key: { restaurant_id: 1, status: 1 } },
    { name: "idx_status_updated", key: { status: 1, updated_at: -1 } },
  ]);

  // conversations (Phase 4A multi-turn agent state)
  await db.collection(COLLECTION_NAMES.conversations).createIndexes([
    {
      name: "idx_conversations_user_updated",
      key: { user_id: 1, updated_at: -1 },
    },
  ]);
}
