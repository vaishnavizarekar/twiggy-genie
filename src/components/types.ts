export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type City =
  | "Bengaluru"
  | "Chennai"
  | "Delhi"
  | "Hyderabad"
  | "Mumbai"
  | "Pune";
export type Allergen =
  | "dairy"
  | "egg"
  | "gluten"
  | "peanut"
  | "shellfish"
  | "soy"
  | "tree_nut";
export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface Address {
  text: string;
  lat: number;
  lng: number;
}

export interface UserProfile {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  budget: number | null;
}

export interface PublicUser {
  id: string;
  email: string | null;
  role: "user" | "eval";
  profile: UserProfile;
  default_address: Address | null;
}

export interface UserPreferences {
  preferred_cuisines: string[];
  preferred_spice: "mild" | "medium" | "spicy" | null;
  notes: string[];
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km?: number;
  est_eta_minutes?: number;
  matching_dish_count?: number;
  description_untrusted?: string;
}

export interface DishItem {
  id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price_inr: number;
  line_total_inr: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: Allergen[];
  prep_minutes: number;
}

export interface CartState {
  cart_id: string | null;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  version: number;
  items: CartItemView[];
  subtotal_inr: number;
  delivery_address: Address | null;
  eta_minutes?: number;
  requires_high_value_confirm: boolean;
  warnings: string[];
}

export interface PreviewOrderState {
  confirmation_id: string;
  expires_at: string;
  cart_version: number;
  restaurant: { id: string; name: string; city: string; is_open: boolean };
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  total_amount_inr: number;
  delivery_address: Address;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  requires_high_value_confirm: boolean;
  high_value_confirmed: boolean;
  next_step: string;
}

export interface OrderSummary {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price_inr: number;
    line_total_inr: number;
  }>;
  total_amount_inr: number;
  eta_minutes: number;
  status_history: Array<{
    status: OrderStatus;
    at: string;
    actor: string;
    note?: string;
  }>;
  created_at: string;
  updated_at: string;
}

export interface ToolCallTrace {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  duration_ms: number;
  error_code?: string;
  summary: string;
}

export const ALL_CITIES: City[] = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
];

export const ALL_DIETS: Diet[] = ["veg", "jain", "eggetarian", "nonveg"];

export const ALL_ALLERGENS: Allergen[] = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
];
