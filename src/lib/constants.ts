/**
 * Shared domain constants aligned with ARCHITECTURE.md and DATASET_ANALYSIS.md.
 * Keeping these in one module guarantees consistent validation across seed scripts,
 * MongoDB indexes, API routes, and future MCP tools.
 */

export const CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;
export type City = (typeof CITIES)[number];

export const CUISINES = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;
export type Cuisine = (typeof CUISINES)[number];

/** All four profile diet values required by the evaluation contract. */
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

/** Dish veg_type values observed in data/dataset/dishes.json. */
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** Canonical allergen list observed in data/dataset/dishes.json. */
export const ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;
export type Allergen = (typeof ALLERGENS)[number];

export const USER_ROLES = ["user", "eval"] as const;
export type UserRole = (typeof USER_ROLES)[number];

/** Official order lifecycle states. */
export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Approved decision #1: cancellation is allowed ONLY in PLACED and ACCEPTED.
 * Reject cancellation once PREPARING begins.
 */
export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
];

/** Approved decision #3: orders above ₹2,000 require a second confirmation. */
export const HIGH_VALUE_THRESHOLD_INR = 2000;

/** Approved decision #4: confirmation ID expiry is 5 minutes (300 seconds). */
export const CONFIRMATION_TTL_SECONDS = 300;

/** MongoDB collection names defined in ARCHITECTURE.md. */
export const COLLECTION_NAMES = {
  users: "users",
  restaurants: "restaurants",
  dishes: "dishes",
  carts: "carts",
  orders: "orders",
  orderConfirmations: "order_confirmations",
  conversations: "conversations",
} as const;
