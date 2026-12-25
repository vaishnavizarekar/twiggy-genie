import { z } from "zod";
import {
  ALLERGENS,
  CITIES,
  DIETS,
  ORDER_STATUSES,
  VEG_TYPES,
  type Allergen,
  type OrderStatus,
  type VegType,
} from "../constants";
import { addressSchema, type Address } from "./user";

export interface CartItem {
  dish_id: string;
  name_snapshot: string;
  quantity: number;
  unit_price_inr: number;
  line_total_inr: number;
}

export interface CartDocument {
  _id: string;
  user_id: string;
  restaurant_id: string | null;
  version: number;
  items: CartItem[];
  subtotal_inr: number;
  delivery_address: Address | null;
  updated_at: Date;
}

export const CONFIRMATION_STATUSES = [
  "PENDING",
  "USED",
  "INVALIDATED",
  "EXPIRED",
] as const;
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number];

export interface OrderConfirmationDocument {
  _id: string;
  token_hash: string;
  user_id: string;
  cart_id: string;
  cart_version: number;
  cart_snapshot_hash: string;
  total_amount_inr: number;
  eta_minutes: number;
  requires_high_value_confirm: boolean;
  high_value_confirmed: boolean;
  status: ConfirmationStatus;
  order_id: string | null;
  expires_at: Date;
  used_at: Date | null;
  invalidated_at: Date | null;
  invalidated_reason: string | null;
  created_at: Date;
}

export interface OrderItemSnapshot {
  dish_id: string;
  name: string;
  veg_type: VegType;
  allergens: Allergen[];
  quantity: number;
  unit_price_inr: number;
  line_total_inr: number;
}

export interface OrderStatusHistoryEntry {
  status: OrderStatus;
  at: Date;
  actor: string;
  note?: string;
}

export interface OrderDocument {
  _id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_rec_id: string;
  items: OrderItemSnapshot[];
  total_amount_inr: number;
  delivery_address: Address;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  status: OrderStatus;
  status_history: OrderStatusHistoryEntry[];
  created_at: Date;
  updated_at: Date;
}

// ---------------------------------------------------------------------------
// Exact Zod input schemas for the 8 required MCP tools
// ---------------------------------------------------------------------------

export const searchRestaurantsInputSchema = z.object({
  city: z.enum(CITIES).optional(),
  cuisine: z.string().trim().min(1).max(60).optional(),
  query: z.string().trim().min(1).max(120).optional(),
  only_open: z.boolean().default(true),
  max_price_band: z.number().int().min(1).max(4).optional(),
  min_rating: z.number().finite().min(0).max(5).optional(),
  max_prep_minutes: z.number().int().positive().max(180).optional(),
  max_price: z.number().int().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  diet: z.enum(DIETS).optional(),
  exclude_allergens: z.array(z.enum(ALLERGENS)).max(20).optional(),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});
export type SearchRestaurantsInput = z.input<
  typeof searchRestaurantsInputSchema
>;

export const getMenuInputSchema = z.object({
  restaurant_id: z
    .string()
    .trim()
    .regex(/^R\d{3}$/, "restaurant_id must match format R001..R999"),
  query: z.string().trim().min(1).max(120).optional(),
  veg_type: z.enum(VEG_TYPES).optional(),
  jain_only: z.boolean().optional(),
  exclude_allergens: z.array(z.enum(ALLERGENS)).max(20).optional(),
  max_price: z.number().int().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  max_prep_minutes: z.number().int().positive().max(180).optional(),
  apply_profile_filters: z.boolean().default(true),
});
export type GetMenuInput = z.input<typeof getMenuInputSchema>;

export const addToCartInputSchema = z.object({
  dish_id: z
    .string()
    .trim()
    .regex(/^D\d{4}$/, "dish_id must match format D0001..D9999"),
  quantity: z.number().int().min(1).max(50).default(1),
  replace_cart_if_different_restaurant: z.boolean().default(false),
});
export type AddToCartInput = z.input<typeof addToCartInputSchema>;

export const viewCartInputSchema = z.object({});

export const previewOrderInputSchema = z.object({
  delivery_address: addressSchema.optional(),
  acknowledge_high_value: z.boolean().optional(),
});
export type PreviewOrderInput = z.input<typeof previewOrderInputSchema>;

export const placeOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(1, "confirmation_id is required."),
  confirm_high_value: z.boolean().optional(),
});
export type PlaceOrderInput = z.input<typeof placeOrderInputSchema>;

export const trackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1, "order_id is required."),
});
export type TrackOrderInput = z.input<typeof trackOrderInputSchema>;

export const cancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1, "order_id is required."),
  reason: z.string().trim().min(1).max(300).optional(),
});
export type CancelOrderInput = z.input<typeof cancelOrderInputSchema>;

export { ORDER_STATUSES };
