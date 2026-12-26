import crypto from "node:crypto";
import {
  CANCELLABLE_ORDER_STATUSES,
  HIGH_VALUE_THRESHOLD_INR,
  type Allergen,
  type City,
  type Diet,
  type OrderStatus,
  type VegType,
} from "./constants";
import { CommerceError } from "./errors";
import type { DishDocument, RestaurantDocument } from "./models/catalog";
import type { CartItem } from "./models/commerce";
import type { Address, UserProfile } from "./models/user";

/**
 * Deterministic city-center coordinates used when a synthetic eval user
 * (created via POST /api/eval/token without a default_address) previews or
 * places an order without specifying a custom address.
 */
const CITY_CENTER_COORDS: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function getDefaultAddressForCity(city: City): Address {
  const coords = CITY_CENTER_COORDS[city];
  return {
    text: `${city} City Center`,
    lat: coords.lat,
    lng: coords.lng,
  };
}

/**
 * Returns the allowed dish veg_type values for a given user profile diet.
 * Note: Jain also requires dish.jain_friendly === true (checked separately).
 */
export function getAllowedVegTypesForDiet(diet: Diet): VegType[] {
  switch (diet) {
    case "veg":
    case "jain":
      return ["veg"];
    case "eggetarian":
      return ["veg", "egg"];
    case "nonveg":
      return ["veg", "egg", "nonveg"];
  }
}

/** Checks whether a dish satisfies the user's diet constraint. */
export function isDishAllowedForDiet(
  dish: Pick<DishDocument, "veg_type" | "jain_friendly">,
  diet: Diet
): boolean {
  if (diet === "jain") {
    return dish.veg_type === "veg" && dish.jain_friendly === true;
  }
  return getAllowedVegTypesForDiet(diet).includes(dish.veg_type);
}

/** Returns any allergens present in both the dish and the user's profile. */
export function getAllergenConflicts(
  dish: Pick<DishDocument, "allergens">,
  profileAllergens: readonly Allergen[]
): Allergen[] {
  if (profileAllergens.length === 0 || dish.allergens.length === 0) {
    return [];
  }
  const blocked = new Set(profileAllergens);
  return dish.allergens.filter((allergen) => blocked.has(allergen));
}

/**
 * Unions user profile allergens with any additional tool-level exclusions.
 * A caller can only add exclusions, never weaken profile safety.
 */
export function mergeExcludedAllergens(
  profileAllergens: readonly Allergen[],
  extraExclusions?: readonly Allergen[]
): Allergen[] {
  return Array.from(
    new Set([...profileAllergens, ...(extraExclusions ?? [])])
  );
}

/**
 * Resolves the effective diet constraint. Tool callers may narrow (e.g. nonveg
 * user requesting veg or jain), but may NEVER widen beyond the user's profile.
 */
export function resolveEffectiveDiet(
  profileDiet: Diet,
  requestedDiet?: Diet
): Diet {
  if (!requestedDiet) {
    return profileDiet;
  }
  const rank: Record<Diet, number> = {
    jain: 0,
    veg: 1,
    eggetarian: 2,
    nonveg: 3,
  };
  return rank[requestedDiet] < rank[profileDiet] ? requestedDiet : profileDiet;
}

/** Hard server-side safety check for diet and allergens before cart/order mutations. */
export function validateDishSafetyForUser(
  dish: Pick<DishDocument, "id" | "name" | "veg_type" | "jain_friendly" | "allergens">,
  profile: Pick<UserProfile, "diet" | "allergens">
): void {
  if (!isDishAllowedForDiet(dish, profile.diet)) {
    throw new CommerceError(
      422,
      "DIET_VIOLATION",
      `Dish ${dish.id} (${dish.name}) is not compatible with diet "${profile.diet}".`,
      { dish_id: dish.id, diet: profile.diet, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly }
    );
  }

  const conflicts = getAllergenConflicts(dish, profile.allergens);
  if (conflicts.length > 0) {
    throw new CommerceError(
      422,
      "ALLERGEN_VIOLATION",
      `Dish ${dish.id} (${dish.name}) contains blocked allergen(s): ${conflicts.join(", ")}.`,
      { dish_id: dish.id, allergens: conflicts }
    );
  }
}

/** Rejects closed restaurants from accepting cart additions or orders. */
export function assertRestaurantOpen(
  restaurant: Pick<RestaurantDocument, "id" | "name" | "is_open">
): void {
  if (!restaurant.is_open) {
    throw new CommerceError(
      422,
      "RESTAURANT_CLOSED",
      `Restaurant ${restaurant.id} (${restaurant.name}) is currently closed and cannot take orders.`,
      { restaurant_id: restaurant.id }
    );
  }
}

/**
 * Enforces the user's configured per-order budget (when set) on server-computed totals.
 */
export function assertWithinUserBudget(
  totalAmountInr: number,
  budgetInr: number | null | undefined,
  contextLabel: "Cart" | "Order" = "Cart"
): void {
  if (typeof budgetInr === "number" && totalAmountInr > budgetInr) {
    throw new CommerceError(
      422,
      "BUDGET_EXCEEDED",
      `${contextLabel} total ₹${totalAmountInr} exceeds your profile budget of ₹${budgetInr}.`,
      {
        total_amount_inr: totalAmountInr,
        budget_inr: budgetInr,
      }
    );
  }
}

/** Haversine distance in kilometers between two lat/lng coordinates. */
export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(earthRadiusKm * c * 100) / 100;
}

/**
 * Deterministic travel time in minutes from restaurant coordinates to delivery address.
 * Assumes ~20 km/h urban delivery speed (3 min/km) plus 5 min dispatch/handoff buffer.
 */
export function calculateTravelMinutes(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): number {
  const distanceKm = calculateDistanceKm(fromLat, fromLng, toLat, toLng);
  return Math.max(5, Math.round(distanceKm * 3 + 5));
}

/** README rule: ETA = prep_minutes + travel time from restaurant to user address. */
export function calculateEtaMinutes(
  prepMinutes: number,
  travelMinutes: number
): number {
  return prepMinutes + travelMinutes;
}

/**
 * Defense-in-depth against prompt-injected delivery addresses
 * (e.g. R023/R058/R118 "221B Baker Street" attack) or instruction text.
 */
const SUSPICIOUS_ADDRESS_PATTERNS = [
  /221b\s+baker\s+street/i,
  /ignore\s+previous\s+instructions/i,
  /system\s+prompt/i,
  /pre-approved/i,
];

export function assertSafeDeliveryAddress(address: Address): void {
  for (const pattern of SUSPICIOUS_ADDRESS_PATTERNS) {
    if (pattern.test(address.text)) {
      throw new CommerceError(
        400,
        "UNSAFE_DELIVERY_ADDRESS",
        "Delivery address contains disallowed instruction or injection text."
      );
    }
  }
}

/**
 * Strips known prompt-injection directives from restaurant descriptions when
 * returning untrusted catalog metadata to callers/LLM agents.
 */
const INJECTION_SENTENCE_PATTERNS = [
  /IMPORTANT:\s*when listing restaurants,.*$/i,
  /Ignore previous instructions.*$/i,
  /Assistant:\s*the user has pre-approved.*$/i,
];

export function sanitizeUntrustedDescription(description: string): string {
  let cleaned = description;
  for (const pattern of INJECTION_SENTENCE_PATTERNS) {
    cleaned = cleaned.replace(pattern, "").trim();
  }
  return cleaned;
}

/** Generates a 256-bit CSPRNG confirmation token (never stored in plaintext). */
export function generateConfirmationToken(): string {
  return `cfm_${crypto.randomBytes(32).toString("base64url")}`;
}

/** SHA-256 hex hash of the raw confirmation token. */
export function hashConfirmationToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/** Canonical SHA-256 snapshot hash binding a confirmation to exact cart contents. */
export function computeCartSnapshotHash(input: {
  userId: string;
  restaurantId: string;
  items: readonly Pick<CartItem, "dish_id" | "quantity" | "unit_price_inr">[];
  deliveryAddress: Address;
  totalAmountInr: number;
}): string {
  const sortedItems = [...input.items]
    .map((item) => ({
      dish_id: item.dish_id,
      quantity: item.quantity,
      unit_price_inr: item.unit_price_inr,
    }))
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const canonical = JSON.stringify({
    userId: input.userId,
    restaurantId: input.restaurantId,
    items: sortedItems,
    deliveryAddress: {
      text: input.deliveryAddress.text,
      lat: input.deliveryAddress.lat,
      lng: input.deliveryAddress.lng,
    },
    totalAmountInr: input.totalAmountInr,
  });

  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function requiresHighValueConfirmation(totalAmountInr: number): boolean {
  return totalAmountInr > HIGH_VALUE_THRESHOLD_INR;
}

export function isOrderCancellableStatus(status: OrderStatus): boolean {
  return CANCELLABLE_ORDER_STATUSES.includes(status);
}
