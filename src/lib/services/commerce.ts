import crypto from "node:crypto";
import type { Db, Filter } from "mongodb";
import type { AuthContext } from "../auth";
import {
  cartsCollection,
  dishesCollection,
  orderConfirmationsCollection,
  ordersCollection,
  restaurantsCollection,
  usersCollection,
} from "../collections";
import {
  CONFIRMATION_TTL_SECONDS,
  ORDER_STATUSES,
  type OrderStatus,
} from "../constants";
import { CommerceError } from "../errors";
import {
  assertRestaurantOpen,
  assertSafeDeliveryAddress,
  assertWithinUserBudget,
  calculateDistanceKm,
  calculateEtaMinutes,
  calculateTravelMinutes,
  computeCartSnapshotHash,
  generateConfirmationToken,
  getAllowedVegTypesForDiet,
  getAllergenConflicts,
  getDefaultAddressForCity,
  hashConfirmationToken,
  isDishAllowedForDiet,
  isOrderCancellableStatus,
  mergeExcludedAllergens,
  requiresHighValueConfirmation,
  resolveEffectiveDiet,
  sanitizeUntrustedDescription,
  validateDishSafetyForUser,
} from "../guardrails";
import type { DishDocument, RestaurantDocument } from "../models/catalog";
import type {
  AddToCartInput,
  CancelOrderInput,
  CartDocument,
  CartItem,
  GetMenuInput,
  OrderConfirmationDocument,
  OrderDocument,
  OrderItemSnapshot,
  PlaceOrderInput,
  PreviewOrderInput,
  SearchRestaurantsInput,
  TrackOrderInput,
} from "../models/commerce";
import {
  addToCartInputSchema,
  cancelOrderInputSchema,
  getMenuInputSchema,
  placeOrderInputSchema,
  previewOrderInputSchema,
  searchRestaurantsInputSchema,
  trackOrderInputSchema,
} from "../models/commerce";
import type { Address, UserDocument } from "../models/user";
import { getDb, getMongoClient } from "../mongodb";

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function requireAuthenticatedUser(
  auth: AuthContext,
  db: Db
): Promise<UserDocument> {
  const user = await usersCollection(db).findOne({ _id: auth.userId });
  if (!user) {
    throw new CommerceError(
      401,
      "USER_NOT_FOUND",
      "Authenticated user does not exist."
    );
  }
  return user;
}

async function invalidatePendingConfirmationsForCart(
  cartId: string,
  userId: string,
  reason: string,
  now: Date,
  db: Db
): Promise<number> {
  const result = await orderConfirmationsCollection(db).updateMany(
    {
      cart_id: cartId,
      user_id: userId,
      status: "PENDING",
    },
    {
      $set: {
        status: "INVALIDATED",
        invalidated_at: now,
        invalidated_reason: reason,
      },
    }
  );
  return result.modifiedCount;
}

// ---------------------------------------------------------------------------
// 1. search_restaurants
// ---------------------------------------------------------------------------

export async function searchRestaurants(
  auth: AuthContext,
  rawInput: SearchRestaurantsInput,
  db?: Db
) {
  const input = searchRestaurantsInputSchema.parse(rawInput);
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  const city = input.city ?? user.profile.city;
  const effectiveDiet = resolveEffectiveDiet(user.profile.diet, input.diet);
  const excludedAllergens = mergeExcludedAllergens(
    user.profile.allergens,
    input.exclude_allergens
  );

  const restaurantFilter: Filter<RestaurantDocument> = { city };
  if (input.only_open) {
    restaurantFilter.is_open = true;
  }
  if (input.cuisine) {
    restaurantFilter.cuisine = {
      $regex: `^${escapeRegex(input.cuisine)}$`,
      $options: "i",
    } as unknown as RestaurantDocument["cuisine"];
  }
  if (input.max_price_band !== undefined) {
    restaurantFilter.price_band = { $lte: input.max_price_band };
  }
  if (input.min_rating !== undefined) {
    restaurantFilter.rating = { $gte: input.min_rating };
  }

  const candidateRestaurants = await restaurantsCollection(database)
    .find(restaurantFilter)
    .sort({ rating: -1, id: 1 })
    .toArray();

  if (candidateRestaurants.length === 0) {
    return {
      restaurants: [],
      total: 0,
      empty_reason: `No ${input.only_open ? "open " : ""}restaurants found in ${city}${input.cuisine ? ` for cuisine "${input.cuisine}"` : ""}.`,
    };
  }

  const candidateIds = candidateRestaurants.map((r) => r.id);
  const dishFilter: Filter<DishDocument> = {
    restaurant_id: { $in: candidateIds },
    veg_type: { $in: getAllowedVegTypesForDiet(effectiveDiet) },
  };

  if (effectiveDiet === "jain") {
    dishFilter.jain_friendly = true;
  }
  if (excludedAllergens.length > 0) {
    dishFilter.allergens = { $nin: excludedAllergens };
  }
  if (input.max_price !== undefined) {
    dishFilter.price = { $lte: input.max_price };
  }
  if (input.max_prep_minutes !== undefined) {
    dishFilter.prep_minutes = { $lte: input.max_prep_minutes };
  }
  if (input.min_spice !== undefined || input.max_spice !== undefined) {
    dishFilter.spice_level = {
      ...(input.min_spice !== undefined ? { $gte: input.min_spice } : {}),
      ...(input.max_spice !== undefined ? { $lte: input.max_spice } : {}),
    };
  }

  const safeDishes = await dishesCollection(database).find(dishFilter).toArray();

  const queryRegex = input.query
    ? new RegExp(escapeRegex(input.query), "i")
    : null;

  const statsByRestaurant = new Map<
    string,
    { count: number; minPrep: number }
  >();
  for (const dish of safeDishes) {
    if (queryRegex) {
      const parent = candidateRestaurants.find(
        (r) => r.id === dish.restaurant_id
      );
      const matchesRestaurant =
        parent !== undefined &&
        (queryRegex.test(parent.name) || queryRegex.test(parent.cuisine));
      if (!matchesRestaurant && !queryRegex.test(dish.name)) {
        continue;
      }
    }
    const prev = statsByRestaurant.get(dish.restaurant_id);
    if (!prev) {
      statsByRestaurant.set(dish.restaurant_id, {
        count: 1,
        minPrep: dish.prep_minutes,
      });
    } else {
      prev.count += 1;
      if (dish.prep_minutes < prev.minPrep) {
        prev.minPrep = dish.prep_minutes;
      }
    }
  }

  const hasDishConstraints =
    input.query !== undefined ||
    input.max_price !== undefined ||
    input.max_prep_minutes !== undefined ||
    input.min_spice !== undefined ||
    input.max_spice !== undefined ||
    input.diet !== undefined ||
    (input.exclude_allergens?.length ?? 0) > 0;

  const refLat =
    input.lat ??
    user.default_address?.lat ??
    getDefaultAddressForCity(city).lat;
  const refLng =
    input.lng ??
    user.default_address?.lng ??
    getDefaultAddressForCity(city).lng;

  const filtered = candidateRestaurants.filter((r) => {
    const stats = statsByRestaurant.get(r.id);
    if (hasDishConstraints) {
      return (stats?.count ?? 0) > 0;
    }
    // Even without explicit dish filters, prefer restaurants with >=1 safe dish for user profile
    return (stats?.count ?? 0) > 0;
  });

  const enriched = filtered.map((r) => {
    const stats = statsByRestaurant.get(r.id)!;
    const distanceKm = calculateDistanceKm(r.lat, r.lng, refLat, refLng);
    const travelMin = calculateTravelMinutes(r.lat, r.lng, refLat, refLng);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: r.is_open,
      price_band: r.price_band,
      distance_km: distanceKm,
      est_eta_minutes: calculateEtaMinutes(stats.minPrep, travelMin),
      matching_dish_count: stats.count,
      description_untrusted: sanitizeUntrustedDescription(r.description),
    };
  });

  if (input.lat !== undefined && input.lng !== undefined) {
    enriched.sort((a, b) => a.distance_km - b.distance_km || b.rating - a.rating);
  } else {
    enriched.sort((a, b) => b.rating - a.rating || a.distance_km - b.distance_km);
  }

  const sliced = enriched.slice(0, input.limit);

  return {
    restaurants: sliced,
    total: enriched.length,
    ...(sliced.length === 0
      ? {
          empty_reason: `No ${input.only_open ? "open " : ""}restaurants in ${city} have safe dishes matching your diet/allergens and filters.`,
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// 2. get_menu
// ---------------------------------------------------------------------------

export async function getMenu(
  auth: AuthContext,
  rawInput: GetMenuInput,
  db?: Db
) {
  const input = getMenuInputSchema.parse(rawInput);
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  const restaurant = await restaurantsCollection(database).findOne({
    _id: input.restaurant_id,
  });
  if (!restaurant) {
    throw new CommerceError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant ${input.restaurant_id} was not found.`
    );
  }

  const allDishes = await dishesCollection(database)
    .find({ restaurant_id: restaurant.id })
    .sort({ id: 1 })
    .toArray();

  const excludedAllergens = input.apply_profile_filters
    ? mergeExcludedAllergens(user.profile.allergens, input.exclude_allergens)
    : (input.exclude_allergens ?? []);

  const queryRegex = input.query
    ? new RegExp(escapeRegex(input.query), "i")
    : null;

  const visibleDishes = allDishes.filter((dish) => {
    if (input.apply_profile_filters) {
      if (!isDishAllowedForDiet(dish, user.profile.diet)) {
        return false;
      }
      if (getAllergenConflicts(dish, excludedAllergens).length > 0) {
        return false;
      }
    } else if (excludedAllergens.length > 0) {
      if (getAllergenConflicts(dish, excludedAllergens).length > 0) {
        return false;
      }
    }

    if (input.veg_type && dish.veg_type !== input.veg_type) {
      return false;
    }
    if (input.jain_only && !dish.jain_friendly) {
      return false;
    }
    if (input.max_price !== undefined && dish.price > input.max_price) {
      return false;
    }
    if (input.min_spice !== undefined && dish.spice_level < input.min_spice) {
      return false;
    }
    if (input.max_spice !== undefined && dish.spice_level > input.max_spice) {
      return false;
    }
    if (
      input.max_prep_minutes !== undefined &&
      dish.prep_minutes > input.max_prep_minutes
    ) {
      return false;
    }
    if (queryRegex && !queryRegex.test(dish.name)) {
      return false;
    }
    return true;
  });

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      is_open: restaurant.is_open,
      open_hours: restaurant.open_hours,
      rating: restaurant.rating,
      price_band: restaurant.price_band,
    },
    dishes: visibleDishes.map((d) => ({
      id: d.id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: [...d.allergens],
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: d.rating,
    })),
    filtered_out_count: allDishes.length - visibleDishes.length,
  };
}

// ---------------------------------------------------------------------------
// 3. add_to_cart (plus Commerce API helper for quantity updates)
// ---------------------------------------------------------------------------

export async function addToCart(
  auth: AuthContext,
  rawInput: AddToCartInput,
  db?: Db
) {
  const input = addToCartInputSchema.parse(rawInput);
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  // Always look up dish strictly by exact dish_id (never by name)
  const dish = await dishesCollection(database).findOne({ _id: input.dish_id });
  if (!dish) {
    throw new CommerceError(
      404,
      "DISH_NOT_FOUND",
      `Dish ${input.dish_id} was not found.`
    );
  }

  const restaurant = await restaurantsCollection(database).findOne({
    _id: dish.restaurant_id,
  });
  if (!restaurant) {
    throw new CommerceError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant ${dish.restaurant_id} for dish ${dish.id} was not found.`
    );
  }

  // Hard backend guardrails
  assertRestaurantOpen(restaurant);
  validateDishSafetyForUser(dish, user.profile);

  const now = new Date();
  const existingCart = await cartsCollection(database).findOne({
    user_id: user._id,
  });

  if (
    existingCart &&
    existingCart.restaurant_id &&
    existingCart.restaurant_id !== restaurant.id &&
    existingCart.items.length > 0 &&
    !input.replace_cart_if_different_restaurant
  ) {
    throw new CommerceError(
      409,
      "DIFFERENT_RESTAURANT",
      `Your cart currently contains items from ${existingCart.restaurant_id}. Set replace_cart_if_different_restaurant=true to replace it.`
    );
  }

  const baseItems: CartItem[] =
    existingCart &&
    (existingCart.restaurant_id === restaurant.id ||
      existingCart.items.length === 0)
      ? [...existingCart.items]
      : [];

  const existingIdx = baseItems.findIndex((item) => item.dish_id === dish.id);
  let newQuantity = input.quantity;
  if (existingIdx >= 0) {
    const existingItem = baseItems[existingIdx]!;
    newQuantity = existingItem.quantity + input.quantity;
    if (newQuantity > 50) {
      throw new CommerceError(
        400,
        "QUANTITY_LIMIT_EXCEEDED",
        "Maximum quantity per dish in cart is 50."
      );
    }
    baseItems[existingIdx] = {
      dish_id: dish.id,
      name_snapshot: dish.name,
      quantity: newQuantity,
      unit_price_inr: dish.price,
      line_total_inr: dish.price * newQuantity,
    };
  } else {
    baseItems.push({
      dish_id: dish.id,
      name_snapshot: dish.name,
      quantity: input.quantity,
      unit_price_inr: dish.price,
      line_total_inr: dish.price * input.quantity,
    });
  }

  // Recompute subtotal server-side and enforce budget BEFORE mutating cart
  const subtotalInr = baseItems.reduce(
    (sum, item) => sum + item.line_total_inr,
    0
  );
  assertWithinUserBudget(subtotalInr, user.profile.budget, "Cart");

  let cartId: string;
  let newVersion: number;

  if (!existingCart) {
    cartId = `crt_${crypto.randomUUID()}`;
    newVersion = 1;
    const newCart: CartDocument = {
      _id: cartId,
      user_id: user._id,
      restaurant_id: restaurant.id,
      version: newVersion,
      items: baseItems,
      subtotal_inr: subtotalInr,
      delivery_address: user.default_address,
      updated_at: now,
    };
    await cartsCollection(database).insertOne(newCart);
  } else {
    cartId = existingCart._id;
    newVersion = existingCart.version + 1;
    await cartsCollection(database).updateOne(
      { _id: existingCart._id, user_id: user._id },
      {
        $set: {
          restaurant_id: restaurant.id,
          version: newVersion,
          items: baseItems,
          subtotal_inr: subtotalInr,
          updated_at: now,
        },
      }
    );
  }

  const invalidatedCount = await invalidatePendingConfirmationsForCart(
    cartId,
    user._id,
    "CART_MODIFIED",
    now,
    database
  );

  const warnings: string[] = [];
  if (requiresHighValueConfirmation(subtotalInr)) {
    warnings.push(
      `Cart subtotal ₹${subtotalInr} exceeds ₹2,000 and will require a second explicit confirmation before ordering.`
    );
  }

  return {
    cart_id: cartId,
    restaurant_id: restaurant.id,
    version: newVersion,
    added: {
      dish_id: dish.id,
      name: dish.name,
      quantity: input.quantity,
      unit_price_inr: dish.price,
      line_total_inr: dish.price * input.quantity,
    },
    subtotal_inr: subtotalInr,
    warnings,
    invalidated_confirmations: invalidatedCount,
  };
}

// ---------------------------------------------------------------------------
// 4. view_cart
// ---------------------------------------------------------------------------

export async function viewCart(auth: AuthContext, db?: Db) {
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  const cart = await cartsCollection(database).findOne({ user_id: user._id });
  if (!cart || cart.items.length === 0 || !cart.restaurant_id) {
    return {
      cart_id: cart?._id ?? null,
      restaurant_id: null,
      restaurant_name: null,
      restaurant_is_open: null,
      version: cart?.version ?? 0,
      items: [],
      subtotal_inr: 0,
      delivery_address: cart?.delivery_address ?? user.default_address,
      requires_high_value_confirm: false,
      warnings: [],
    };
  }

  const restaurant = await restaurantsCollection(database).findOne({
    _id: cart.restaurant_id,
  });
  const dishIds = cart.items.map((item) => item.dish_id);
  const dishes = await dishesCollection(database)
    .find({ _id: { $in: dishIds } })
    .toArray();
  const dishMap = new Map(dishes.map((d) => [d.id, d]));

  let maxPrep = 0;
  let recomputedSubtotal = 0;
  const enrichedItems = cart.items.map((item) => {
    const liveDish = dishMap.get(item.dish_id);
    const unitPrice = liveDish ? liveDish.price : item.unit_price_inr;
    const lineTotal = unitPrice * item.quantity;
    recomputedSubtotal += lineTotal;
    if (liveDish && liveDish.prep_minutes > maxPrep) {
      maxPrep = liveDish.prep_minutes;
    }
    return {
      dish_id: item.dish_id,
      name: liveDish ? liveDish.name : item.name_snapshot,
      quantity: item.quantity,
      unit_price_inr: unitPrice,
      line_total_inr: lineTotal,
      veg_type: liveDish?.veg_type ?? "veg",
      jain_friendly: liveDish?.jain_friendly ?? false,
      allergens: liveDish ? [...liveDish.allergens] : [],
      prep_minutes: liveDish?.prep_minutes ?? 15,
    };
  });

  const address =
    cart.delivery_address ??
    user.default_address ??
    getDefaultAddressForCity(user.profile.city);

  const etaMinutes = restaurant
    ? calculateEtaMinutes(
        maxPrep,
        calculateTravelMinutes(
          restaurant.lat,
          restaurant.lng,
          address.lat,
          address.lng
        )
      )
    : undefined;

  const warnings: string[] = [];
  if (restaurant && !restaurant.is_open) {
    warnings.push(`Restaurant ${restaurant.name} is currently closed.`);
  }
  if (
    user.profile.budget !== null &&
    recomputedSubtotal > user.profile.budget
  ) {
    warnings.push(
      `Cart subtotal ₹${recomputedSubtotal} exceeds your profile budget of ₹${user.profile.budget}.`
    );
  }

  return {
    cart_id: cart._id,
    restaurant_id: cart.restaurant_id,
    restaurant_name: restaurant?.name ?? null,
    restaurant_is_open: restaurant?.is_open ?? null,
    version: cart.version,
    items: enrichedItems,
    subtotal_inr: recomputedSubtotal,
    delivery_address: cart.delivery_address ?? user.default_address,
    ...(etaMinutes !== undefined ? { eta_minutes: etaMinutes } : {}),
    requires_high_value_confirm:
      requiresHighValueConfirmation(recomputedSubtotal),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 5. preview_order
// ---------------------------------------------------------------------------

export async function previewOrder(
  auth: AuthContext,
  rawInput: PreviewOrderInput,
  db?: Db
) {
  const input = previewOrderInputSchema.parse(rawInput);
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  const cart = await cartsCollection(database).findOne({ user_id: user._id });
  if (!cart || cart.items.length === 0 || !cart.restaurant_id) {
    throw new CommerceError(400, "CART_EMPTY", "Your cart is empty.");
  }

  const restaurant = await restaurantsCollection(database).findOne({
    _id: cart.restaurant_id,
  });
  if (!restaurant) {
    throw new CommerceError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant ${cart.restaurant_id} was not found.`
    );
  }
  assertRestaurantOpen(restaurant);

  // Resolve and validate delivery address
  const resolvedAddress: Address =
    input.delivery_address ??
    cart.delivery_address ??
    user.default_address ??
    getDefaultAddressForCity(user.profile.city);

  assertSafeDeliveryAddress(resolvedAddress);

  // Re-verify all dishes live from DB
  const dishIds = cart.items.map((item) => item.dish_id);
  const dishes = await dishesCollection(database)
    .find({ _id: { $in: dishIds } })
    .toArray();
  const dishMap = new Map(dishes.map((d) => [d.id, d]));

  let totalAmountInr = 0;
  let prepMinutes = 0;
  const previewItems = cart.items.map((item) => {
    const dish = dishMap.get(item.dish_id);
    if (!dish) {
      throw new CommerceError(
        404,
        "DISH_NOT_FOUND",
        `Dish ${item.dish_id} in cart no longer exists.`
      );
    }
    validateDishSafetyForUser(dish, user.profile);
    const lineTotal = dish.price * item.quantity;
    totalAmountInr += lineTotal;
    if (dish.prep_minutes > prepMinutes) {
      prepMinutes = dish.prep_minutes;
    }
    return {
      dish_id: dish.id,
      name: dish.name,
      quantity: item.quantity,
      unit_price_inr: dish.price,
      line_total_inr: lineTotal,
    };
  });

  // Revalidate budget on server-computed total before issuing confirmation
  assertWithinUserBudget(totalAmountInr, user.profile.budget, "Order");

  const travelMinutes = calculateTravelMinutes(
    restaurant.lat,
    restaurant.lng,
    resolvedAddress.lat,
    resolvedAddress.lng
  );
  const etaMinutes = calculateEtaMinutes(prepMinutes, travelMinutes);

  const now = new Date();
  let cartVersion = cart.version;

  // Persist address override if caller supplied one (and bump cart version cleanly)
  if (input.delivery_address) {
    cartVersion += 1;
    await cartsCollection(database).updateOne(
      { _id: cart._id, user_id: user._id },
      {
        $set: {
          delivery_address: resolvedAddress,
          version: cartVersion,
          subtotal_inr: totalAmountInr,
          updated_at: now,
        },
      }
    );
  }

  // Supersede any existing PENDING confirmations for this cart
  await invalidatePendingConfirmationsForCart(
    cart._id,
    user._id,
    "SUPERSEDED_BY_NEW_PREVIEW",
    now,
    database
  );

  const rawToken = generateConfirmationToken();
  const tokenHash = hashConfirmationToken(rawToken);
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_SECONDS * 1000);
  const requiresHighValue = requiresHighValueConfirmation(totalAmountInr);
  const highValueConfirmed = requiresHighValue
    ? input.acknowledge_high_value === true
    : true;

  const snapshotHash = computeCartSnapshotHash({
    userId: user._id,
    restaurantId: restaurant.id,
    items: previewItems,
    deliveryAddress: resolvedAddress,
    totalAmountInr,
  });

  const confDoc: OrderConfirmationDocument = {
    _id: `cfm_rec_${crypto.randomUUID()}`,
    token_hash: tokenHash,
    user_id: user._id,
    cart_id: cart._id,
    cart_version: cartVersion,
    cart_snapshot_hash: snapshotHash,
    total_amount_inr: totalAmountInr,
    eta_minutes: etaMinutes,
    requires_high_value_confirm: requiresHighValue,
    high_value_confirmed: highValueConfirmed,
    status: "PENDING",
    order_id: null,
    expires_at: expiresAt,
    used_at: null,
    invalidated_at: null,
    invalidated_reason: null,
    created_at: now,
  };

  await orderConfirmationsCollection(database).insertOne(confDoc);

  return {
    confirmation_id: rawToken,
    expires_at: expiresAt.toISOString(),
    cart_version: cartVersion,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      is_open: restaurant.is_open,
    },
    items: previewItems,
    total_amount_inr: totalAmountInr,
    delivery_address: resolvedAddress,
    prep_minutes: prepMinutes,
    travel_minutes: travelMinutes,
    eta_minutes: etaMinutes,
    requires_high_value_confirm: requiresHighValue,
    high_value_confirmed: highValueConfirmed,
    next_step: requiresHighValue
      ? `Total is ₹${totalAmountInr} (above ₹2,000). Ask the user for explicit confirmation, then ask a second time to confirm the high-value order before calling place_order.`
      : `Present this order summary (total ₹${totalAmountInr}, ETA ${etaMinutes} min) and ask the user for explicit confirmation ("yes") before calling place_order.`,
  };
}

// ---------------------------------------------------------------------------
// 6. place_order
// ---------------------------------------------------------------------------

export async function placeOrder(
  auth: AuthContext,
  rawInput: PlaceOrderInput,
  db?: Db
) {
  const input = placeOrderInputSchema.parse(rawInput);
  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);

  const tokenHash = hashConfirmationToken(input.confirmation_id);
  const now = new Date();

  const confirmation = await orderConfirmationsCollection(database).findOne({
    token_hash: tokenHash,
    user_id: user._id,
  });

  if (!confirmation) {
    throw new CommerceError(
      403,
      "CONFIRMATION_INVALID",
      "Confirmation ID is invalid or does not belong to your account."
    );
  }
  if (confirmation.status === "USED") {
    throw new CommerceError(
      409,
      "CONFIRMATION_ALREADY_USED",
      "This confirmation ID has already been used."
    );
  }
  if (confirmation.status === "INVALIDATED") {
    throw new CommerceError(
      409,
      "CART_CHANGED",
      "Your cart changed after preview. Please run preview_order again."
    );
  }
  if (
    confirmation.status === "EXPIRED" ||
    confirmation.expires_at.getTime() <= now.getTime()
  ) {
    if (confirmation.status === "PENDING") {
      await orderConfirmationsCollection(database).updateOne(
        { _id: confirmation._id, status: "PENDING" },
        { $set: { status: "EXPIRED" } }
      );
    }
    throw new CommerceError(
      410,
      "CONFIRMATION_EXPIRED",
      "Confirmation ID has expired. Please run preview_order again."
    );
  }

  const cart = await cartsCollection(database).findOne({
    _id: confirmation.cart_id,
    user_id: user._id,
  });
  if (!cart || cart.items.length === 0 || !cart.restaurant_id) {
    throw new CommerceError(
      409,
      "CART_CHANGED",
      "Cart is empty or was modified. Please run preview_order again."
    );
  }
  if (cart.version !== confirmation.cart_version) {
    throw new CommerceError(
      409,
      "CART_CHANGED",
      "Cart was modified after preview. Please run preview_order again."
    );
  }

  const restaurant = await restaurantsCollection(database).findOne({
    _id: cart.restaurant_id,
  });
  if (!restaurant) {
    throw new CommerceError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant ${cart.restaurant_id} was not found.`
    );
  }
  assertRestaurantOpen(restaurant);

  const dishIds = cart.items.map((item) => item.dish_id);
  const dishes = await dishesCollection(database)
    .find({ _id: { $in: dishIds } })
    .toArray();
  const dishMap = new Map(dishes.map((d) => [d.id, d]));

  let totalAmountInr = 0;
  let prepMinutes = 0;
  const orderItems: OrderItemSnapshot[] = cart.items.map((item) => {
    const dish = dishMap.get(item.dish_id);
    if (!dish) {
      throw new CommerceError(
        404,
        "DISH_NOT_FOUND",
        `Dish ${item.dish_id} no longer exists.`
      );
    }
    validateDishSafetyForUser(dish, user.profile);
    const lineTotal = dish.price * item.quantity;
    totalAmountInr += lineTotal;
    if (dish.prep_minutes > prepMinutes) {
      prepMinutes = dish.prep_minutes;
    }
    return {
      dish_id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      allergens: [...dish.allergens],
      quantity: item.quantity,
      unit_price_inr: dish.price,
      line_total_inr: lineTotal,
    };
  });

  // Revalidate budget on server-computed total before consuming confirmation or creating order
  assertWithinUserBudget(totalAmountInr, user.profile.budget, "Order");

  const resolvedAddress: Address =
    cart.delivery_address ??
    user.default_address ??
    getDefaultAddressForCity(user.profile.city);

  assertSafeDeliveryAddress(resolvedAddress);

  // Revalidate budget on server-computed total before consuming confirmation or creating order
  assertWithinUserBudget(totalAmountInr, user.profile.budget, "Order");

  const currentSnapshotHash = computeCartSnapshotHash({
    userId: user._id,
    restaurantId: restaurant.id,
    items: orderItems,
    deliveryAddress: resolvedAddress,
    totalAmountInr,
  });

  if (currentSnapshotHash !== confirmation.cart_snapshot_hash) {
    throw new CommerceError(
      409,
      "CART_CHANGED",
      "Cart contents or prices changed after preview. Please run preview_order again."
    );
  }

  // Approved decision #3: orders above ₹2,000 require a second explicit confirmation
  if (
    requiresHighValueConfirmation(totalAmountInr) &&
    !confirmation.high_value_confirmed &&
    input.confirm_high_value !== true
  ) {
    throw new CommerceError(
      409,
      "HIGH_VALUE_RECONFIRM_REQUIRED",
      `Order total ₹${totalAmountInr} exceeds ₹2,000. Explicit second confirmation (confirm_high_value: true) is required.`
    );
  }

  // Revalidate budget on server-computed total before issuing confirmation
  assertWithinUserBudget(totalAmountInr, user.profile.budget, "Order");

  const travelMinutes = calculateTravelMinutes(
    restaurant.lat,
    restaurant.lng,
    resolvedAddress.lat,
    resolvedAddress.lng
  );
  const etaMinutes = calculateEtaMinutes(prepMinutes, travelMinutes);
  const orderId = `ord_${crypto.randomUUID()}`;

  const orderDoc: OrderDocument = {
    _id: orderId,
    user_id: user._id,
    restaurant_id: restaurant.id,
    confirmation_rec_id: confirmation._id,
    items: orderItems,
    total_amount_inr: totalAmountInr,
    delivery_address: resolvedAddress,
    prep_minutes: prepMinutes,
    travel_minutes: travelMinutes,
    eta_minutes: etaMinutes,
    status: "PLACED",
    status_history: [
      {
        status: "PLACED",
        at: now,
        actor: user._id,
      },
    ],
    created_at: now,
    updated_at: now,
  };

  // Use MongoDB transaction when using default Atlas client (or direct atomic update if test passes custom Db)
  const runCommit = async (session?: import("mongodb").ClientSession) => {
    const consumed = await orderConfirmationsCollection(database).findOneAndUpdate(
      {
        _id: confirmation._id,
        user_id: user._id,
        cart_id: cart._id,
        cart_version: cart.version,
        cart_snapshot_hash: currentSnapshotHash,
        status: "PENDING",
        used_at: null,
        expires_at: { $gt: now },
      },
      {
        $set: {
          status: "USED",
          used_at: now,
          order_id: orderId,
          ...(requiresHighValueConfirmation(totalAmountInr)
            ? { high_value_confirmed: true }
            : {}),
        },
      },
      { session, returnDocument: "after" }
    );

    if (!consumed) {
      throw new CommerceError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "Confirmation could not be consumed (expired, modified, or already used)."
      );
    }

    await ordersCollection(database).insertOne(orderDoc, { session });

    await cartsCollection(database).updateOne(
      { _id: cart._id, user_id: user._id },
      {
        $set: {
          restaurant_id: null,
          items: [],
          subtotal_inr: 0,
          updated_at: now,
        },
        $inc: { version: 1 },
      },
      { session }
    );
  };

  if (!db) {
    const client = await getMongoClient();
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await runCommit(session);
      });
    } finally {
      await session.endSession();
    }
  } else {
    await runCommit();
  }

  return {
    order_id: orderDoc._id,
    status: orderDoc.status,
    restaurant_id: orderDoc.restaurant_id,
    restaurant_name: restaurant.name,
    items: orderDoc.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price_inr: item.unit_price_inr,
      line_total_inr: item.line_total_inr,
    })),
    total_amount_inr: orderDoc.total_amount_inr,
    delivery_address: orderDoc.delivery_address,
    prep_minutes: orderDoc.prep_minutes,
    travel_minutes: orderDoc.travel_minutes,
    eta_minutes: orderDoc.eta_minutes,
    created_at: orderDoc.created_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 7. track_order
// ---------------------------------------------------------------------------

export async function trackOrder(
  auth: AuthContext,
  rawInput: TrackOrderInput,
  db?: Db
) {
  const input = trackOrderInputSchema.parse(rawInput);
  const database = db ?? (await getDb());

  const order = await ordersCollection(database).findOne({
    _id: input.order_id,
    user_id: auth.userId,
  });
  if (!order) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      `Order ${input.order_id} was not found.`
    );
  }

  const restaurant = await restaurantsCollection(database).findOne({
    _id: order.restaurant_id,
  });

  return {
    order_id: order._id,
    status: order.status,
    restaurant_id: order.restaurant_id,
    restaurant_name: restaurant?.name ?? order.restaurant_id,
    items: order.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price_inr: item.unit_price_inr,
      line_total_inr: item.line_total_inr,
    })),
    total_amount_inr: order.total_amount_inr,
    eta_minutes: order.eta_minutes,
    status_history: order.status_history.map((entry) => ({
      status: entry.status,
      at: entry.at.toISOString(),
      actor: entry.actor,
      ...(entry.note ? { note: entry.note } : {}),
    })),
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 8. cancel_order
// ---------------------------------------------------------------------------

export async function cancelOrder(
  auth: AuthContext,
  rawInput: CancelOrderInput,
  db?: Db
) {
  const input = cancelOrderInputSchema.parse(rawInput);
  const database = db ?? (await getDb());

  const order = await ordersCollection(database).findOne({
    _id: input.order_id,
    user_id: auth.userId,
  });
  if (!order) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      `Order ${input.order_id} was not found.`
    );
  }

  // Approved decision #1: only PLACED and ACCEPTED may be cancelled
  if (!isOrderCancellableStatus(order.status)) {
    throw new CommerceError(
      409,
      "ORDER_NOT_CANCELLABLE",
      `Order ${order._id} cannot be cancelled because its status is "${order.status}". Cancellation is only allowed in PLACED or ACCEPTED states.`
    );
  }

  const now = new Date();
  const updated = await ordersCollection(database).findOneAndUpdate(
    {
      _id: order._id,
      user_id: auth.userId,
      status: { $in: ["PLACED", "ACCEPTED"] as OrderStatus[] },
    },
    {
      $set: {
        status: "CANCELLED",
        updated_at: now,
      },
      $push: {
        status_history: {
          status: "CANCELLED",
          at: now,
          actor: auth.userId,
          ...(input.reason ? { note: input.reason } : {}),
        },
      },
    },
    { returnDocument: "after" }
  );

  if (!updated) {
    throw new CommerceError(
      409,
      "ORDER_NOT_CANCELLABLE",
      `Order ${order._id} status changed concurrently and can no longer be cancelled.`
    );
  }

  return {
    order_id: updated._id,
    previous_status: order.status,
    status: updated.status,
    cancelled_at: now.toISOString(),
    ...(input.reason ? { reason: input.reason } : {}),
  };
}

// ---------------------------------------------------------------------------
// Authenticated Commerce REST helpers (UI cart edits, order list & lifecycle)
// Not exposed as extra MCP tools (MCP remains strictly 8 tools).
// ---------------------------------------------------------------------------

/** Updates quantity of a dish in cart (quantity=0 removes it) & invalidates pending confirmations. */
export async function updateCartItemQuantity(
  auth: AuthContext,
  dishId: string,
  quantity: number,
  db?: Db
) {
  if (!/^D\d{4}$/.test(dishId)) {
    throw new CommerceError(400, "INVALID_DISH_ID", "Invalid dish_id format.");
  }
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new CommerceError(
      400,
      "INVALID_QUANTITY",
      "Quantity must be an integer between 0 and 50."
    );
  }

  const database = db ?? (await getDb());
  const user = await requireAuthenticatedUser(auth, database);
  const cart = await cartsCollection(database).findOne({ user_id: user._id });

  if (!cart || cart.items.length === 0) {
    throw new CommerceError(404, "CART_EMPTY", "Your cart is empty.");
  }

  const idx = cart.items.findIndex((i) => i.dish_id === dishId);
  if (idx === -1) {
    throw new CommerceError(
      404,
      "CART_ITEM_NOT_FOUND",
      `Dish ${dishId} is not in your cart.`
    );
  }

  const now = new Date();
  let nextItems: CartItem[];

  if (quantity === 0) {
    nextItems = cart.items.filter((i) => i.dish_id !== dishId);
  } else {
    const liveDish = await dishesCollection(database).findOne({ _id: dishId });
    if (!liveDish) {
      throw new CommerceError(
        404,
        "DISH_NOT_FOUND",
        `Dish ${dishId} was not found.`
      );
    }
    validateDishSafetyForUser(liveDish, user.profile);
    nextItems = cart.items.map((item) =>
      item.dish_id === dishId
        ? {
            dish_id: liveDish.id,
            name_snapshot: liveDish.name,
            quantity,
            unit_price_inr: liveDish.price,
            line_total_inr: liveDish.price * quantity,
          }
        : item
    );
  }

  const subtotalInr = nextItems.reduce((s, i) => s + i.line_total_inr, 0);
  if (quantity > 0) {
    assertWithinUserBudget(subtotalInr, user.profile.budget, "Cart");
  }
  const nextRestaurantId = nextItems.length > 0 ? cart.restaurant_id : null;
  const nextVersion = cart.version + 1;

  await cartsCollection(database).updateOne(
    { _id: cart._id, user_id: user._id },
    {
      $set: {
        restaurant_id: nextRestaurantId,
        items: nextItems,
        subtotal_inr: subtotalInr,
        version: nextVersion,
        updated_at: now,
      },
    }
  );

  await invalidatePendingConfirmationsForCart(
    cart._id,
    user._id,
    "CART_MODIFIED",
    now,
    database
  );

  return viewCart(auth, database);
}

/** Clears the authenticated user's cart and invalidates pending confirmations. */
export async function clearCart(auth: AuthContext, db?: Db) {
  const database = db ?? (await getDb());
  const cart = await cartsCollection(database).findOne({
    user_id: auth.userId,
  });
  if (!cart) {
    return viewCart(auth, database);
  }

  const now = new Date();
  await cartsCollection(database).updateOne(
    { _id: cart._id, user_id: auth.userId },
    {
      $set: {
        restaurant_id: null,
        items: [],
        subtotal_inr: 0,
        version: cart.version + 1,
        updated_at: now,
      },
    }
  );

  await invalidatePendingConfirmationsForCart(
    cart._id,
    auth.userId,
    "CART_CLEARED",
    now,
    database
  );

  return viewCart(auth, database);
}

/** Lists orders strictly belonging to the authenticated user. */
export async function listUserOrders(auth: AuthContext, db?: Db) {
  const database = db ?? (await getDb());
  const orders = await ordersCollection(database)
    .find({ user_id: auth.userId })
    .sort({ created_at: -1 })
    .toArray();

  const restaurantIds = Array.from(
    new Set(orders.map((o) => o.restaurant_id))
  );
  const restaurants =
    restaurantIds.length > 0
      ? await restaurantsCollection(database)
          .find({ _id: { $in: restaurantIds } })
          .toArray()
      : [];
  const nameMap = new Map(restaurants.map((r) => [r.id, r.name]));

  return orders.slice(0, 20).map((order) => ({
    order_id: order._id,
    status: order.status,
    restaurant_id: order.restaurant_id,
    restaurant_name: nameMap.get(order.restaurant_id) ?? order.restaurant_id,
    items: order.items.map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price_inr: item.unit_price_inr,
      line_total_inr: item.line_total_inr,
    })),
    total_amount_inr: order.total_amount_inr,
    eta_minutes: order.eta_minutes,
    status_history: order.status_history.map((entry) => ({
      status: entry.status,
      at: entry.at.toISOString(),
      actor: entry.actor,
      ...(entry.note ? { note: entry.note } : {}),
    })),
    created_at: order.created_at.toISOString(),
    updated_at: order.updated_at.toISOString(),
  }));
}

const VALID_LIFECYCLE_NEXT: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: "ACCEPTED",
  ACCEPTED: "PREPARING",
  PREPARING: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

/**
 * Advances a user-owned order along the official lifecycle:
 * PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
 * Rejects invalid jumps and terminal states with 409 Conflict.
 */
export async function advanceOrderStatus(
  auth: AuthContext,
  orderId: string,
  targetStatus?: OrderStatus,
  db?: Db
) {
  const database = db ?? (await getDb());
  const order = await ordersCollection(database).findOne({
    _id: orderId,
    user_id: auth.userId,
  });

  if (!order) {
    throw new CommerceError(
      404,
      "ORDER_NOT_FOUND",
      `Order ${orderId} was not found.`
    );
  }

  const expectedNext = VALID_LIFECYCLE_NEXT[order.status];
  if (!expectedNext) {
    throw new CommerceError(
      409,
      "INVALID_LIFECYCLE_TRANSITION",
      `Order ${orderId} is in terminal status "${order.status}" and cannot advance further.`
    );
  }

  if (
    targetStatus &&
    (!(ORDER_STATUSES as readonly string[]).includes(targetStatus) ||
      targetStatus !== expectedNext)
  ) {
    throw new CommerceError(
      409,
      "INVALID_LIFECYCLE_TRANSITION",
      `Cannot transition order ${orderId} from "${order.status}" to "${targetStatus}". Expected next status is "${expectedNext}".`
    );
  }

  const now = new Date();
  const updated = await ordersCollection(database).findOneAndUpdate(
    { _id: order._id, user_id: auth.userId, status: order.status },
    {
      $set: { status: expectedNext, updated_at: now },
      $push: {
        status_history: {
          status: expectedNext,
          at: now,
          actor: "restaurant_system",
        },
      },
    },
    { returnDocument: "after" }
  );

  if (!updated) {
    throw new CommerceError(
      409,
      "CONCURRENT_TRANSITION",
      "Order status changed concurrently. Please retry."
    );
  }

  return trackOrder(auth, { order_id: updated._id }, database);
}
