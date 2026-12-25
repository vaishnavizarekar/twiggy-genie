import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ALLERGENS, CITIES, CUISINES, VEG_TYPES } from "./constants";
import type {
  DishDocument,
  RawDish,
  RawRestaurant,
  RestaurantDocument,
} from "./models/catalog";

/** Default read-only dataset directory (never modified by our scripts). */
export const DEFAULT_DATASET_DIR = path.resolve(
  process.cwd(),
  "data",
  "dataset"
);

const rawRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/, "Restaurant ID must match R001..R999"),
  name: z.string().min(1),
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string().min(1),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  rating: z.number().finite().min(0).max(5),
  open_hours: z
    .string()
    .regex(
      /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/,
      "open_hours must use valid 24-hour HH:MM-HH:MM format"
    ),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const rawDishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/, "Dish ID must match D0001..D9999"),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(VEG_TYPES),
  jain_friendly: z.boolean(),
  // IMPORTANT: Actual dataset contains spice_level 0..5 (430 dishes have 0)
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.enum(ALLERGENS)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().finite().min(0).max(5),
});

/** Converts a raw restaurant record into a MongoDB document preserving its ID. */
export function toRestaurantDocument(raw: RawRestaurant): RestaurantDocument {
  return {
    _id: raw.id,
    id: raw.id,
    name: raw.name,
    city: raw.city,
    cuisine: raw.cuisine,
    description: raw.description,
    lat: raw.lat,
    lng: raw.lng,
    // GeoJSON requires [longitude, latitude] order
    location: {
      type: "Point",
      coordinates: [raw.lng, raw.lat],
    },
    rating: raw.rating,
    open_hours: raw.open_hours,
    is_open: raw.is_open,
    price_band: raw.price_band,
  };
}

/** Converts a raw dish record into a MongoDB document preserving its ID. */
export function toDishDocument(raw: RawDish): DishDocument {
  return {
    _id: raw.id,
    id: raw.id,
    restaurant_id: raw.restaurant_id,
    name: raw.name,
    veg_type: raw.veg_type,
    jain_friendly: raw.jain_friendly,
    spice_level: raw.spice_level,
    allergens: [...raw.allergens],
    price: raw.price,
    prep_minutes: raw.prep_minutes,
    rating: raw.rating,
  };
}

export interface LoadedDataset {
  restaurants: RestaurantDocument[];
  dishes: DishDocument[];
}

/**
 * Loads, validates, and cross-checks restaurants.json and dishes.json
 * without modifying any source files.
 */
export async function loadAndValidateDataset(
  datasetDir: string = DEFAULT_DATASET_DIR
): Promise<LoadedDataset> {
  const restaurantsPath = path.join(datasetDir, "restaurants.json");
  const dishesPath = path.join(datasetDir, "dishes.json");

  const [restaurantsText, dishesText] = await Promise.all([
    fs.readFile(restaurantsPath, "utf8"),
    fs.readFile(dishesPath, "utf8"),
  ]);

  const rawRestaurants = z
    .array(rawRestaurantSchema)
    .parse(JSON.parse(restaurantsText)) as RawRestaurant[];
  const rawDishes = z
    .array(rawDishSchema)
    .parse(JSON.parse(dishesText)) as RawDish[];

  // Verify unique restaurant IDs
  const restaurantIdSet = new Set<string>();
  for (const r of rawRestaurants) {
    if (restaurantIdSet.has(r.id)) {
      throw new Error(`Duplicate restaurant ID detected: ${r.id}`);
    }
    restaurantIdSet.add(r.id);
  }

  // Verify unique dish IDs and referential integrity (no orphan dishes)
  const dishIdSet = new Set<string>();
  for (const d of rawDishes) {
    if (dishIdSet.has(d.id)) {
      throw new Error(`Duplicate dish ID detected: ${d.id}`);
    }
    if (!restaurantIdSet.has(d.restaurant_id)) {
      throw new Error(
        `Orphan dish ${d.id} references unknown restaurant_id ${d.restaurant_id}`
      );
    }
    dishIdSet.add(d.id);
  }

  return {
    restaurants: rawRestaurants.map(toRestaurantDocument),
    dishes: rawDishes.map(toDishDocument),
  };
}
