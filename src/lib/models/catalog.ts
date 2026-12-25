import type { Allergen, City, Cuisine, VegType } from "../constants";

/** GeoJSON Point stored in [longitude, latitude] order for MongoDB 2dsphere indexes. */
export interface GeoPoint {
  type: "Point";
  coordinates: [number, number];
}

/** Raw restaurant record shape from data/dataset/restaurants.json. */
export interface RawRestaurant {
  id: string;
  name: string;
  city: City;
  cuisine: Cuisine;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

/** MongoDB document shape for the `restaurants` collection. */
export interface RestaurantDocument extends RawRestaurant {
  /** Exact dataset ID (e.g., "R001") preserved verbatim as _id. */
  _id: string;
  /** GeoJSON point derived from [lng, lat] for geospatial ETA calculations. */
  location: GeoPoint;
}

/** Raw dish record shape from data/dataset/dishes.json. */
export interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  /** Observed range is 0 to 5 (README notes 1 to 5, but 430 dishes have 0). */
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
}

/** MongoDB document shape for the `dishes` collection. */
export interface DishDocument extends RawDish {
  /** Exact dataset ID (e.g., "D0001") preserved verbatim as _id. */
  _id: string;
}
