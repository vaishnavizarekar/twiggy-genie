"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ALL_CITIES,
  type City,
  type DishItem,
  type RestaurantItem,
  type UserProfile,
} from "./types";

const CUISINE_OPTIONS = [
  "",
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
];

interface RestaurantBrowserProps {
  token: string;
  profile: UserProfile;
  onCartUpdated: () => void;
}

export function RestaurantBrowser({
  token,
  profile,
  onCartUpdated,
}: RestaurantBrowserProps) {
  const [city, setCity] = useState<City>(profile.city);
  const [cuisine, setCuisine] = useState("");
  const [query, setQuery] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [restaurants, setRestaurants] = useState<RestaurantItem[]>([]);
  const [emptyReason, setEmptyReason] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  const [selectedRestaurant, setSelectedRestaurant] =
    useState<RestaurantItem | null>(null);
  const [menuDishes, setMenuDishes] = useState<DishItem[]>([]);
  const [filteredOutCount, setFilteredOutCount] = useState(0);
  const [menuLoading, setMenuLoading] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  useEffect(() => {
    setCity(profile.city);
  }, [profile.city]);

  const loadRestaurants = useCallback(async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const params = new URLSearchParams({
        city,
        only_open: String(onlyOpen),
        limit: "20",
      });
      if (cuisine) params.set("cuisine", cuisine);
      if (query.trim()) params.set("query", query.trim());

      const res = await fetch(`/api/restaurants?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to load restaurants.");
      }
      setRestaurants(data.restaurants ?? []);
      setEmptyReason(data.empty_reason);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Error loading restaurants.",
      });
    } finally {
      setLoading(false);
    }
  }, [city, cuisine, query, onlyOpen, token]);

  useEffect(() => {
    void loadRestaurants();
  }, [loadRestaurants]);

  const openMenu = async (restaurant: RestaurantItem) => {
    setSelectedRestaurant(restaurant);
    setMenuLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/restaurants/${restaurant.id}/menu`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to load menu.");
      }
      setMenuDishes(data.dishes ?? []);
      setFilteredOutCount(data.filtered_out_count ?? 0);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Error loading menu.",
      });
    } finally {
      setMenuLoading(false);
    }
  };

  const handleAddToCart = async (
    dish: DishItem,
    replaceDifferent = false
  ) => {
    setFeedback(null);
    try {
      const res = await fetch("/api/cart", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          dish_id: dish.id,
          quantity: 1,
          replace_cart_if_different_restaurant: replaceDifferent,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.error?.code === "DIFFERENT_RESTAURANT" && !replaceDifferent) {
          const confirmReplace = window.confirm(
            "Your cart has items from another restaurant. Replace cart with this dish?"
          );
          if (confirmReplace) {
            await handleAddToCart(dish, true);
          }
          return;
        }
        throw new Error(data.error?.message ?? "Could not add dish.");
      }
      setFeedback({
        type: "ok",
        text: `Added ${dish.name} (${dish.id}) — Subtotal ₹${data.subtotal_inr}`,
      });
      onCartUpdated();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Add to cart failed.",
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-neutral-200 bg-white p-3">
        <div className="min-w-[120px] flex-1">
          <label className="block text-[11px] font-medium text-neutral-500">
            City
          </label>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value as City)}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          >
            {ALL_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-[130px] flex-1">
          <label className="block text-[11px] font-medium text-neutral-500">
            Cuisine
          </label>
          <select
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          >
            <option value="">All Cuisines</option>
            {CUISINE_OPTIONS.filter(Boolean).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-[160px] flex-[2]">
          <label className="block text-[11px] font-medium text-neutral-500">
            Search Dish or Restaurant
          </label>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="e.g. dosa, biryani, idli..."
            className="mt-1 w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <label className="flex items-center gap-1.5 pb-1.5 text-xs text-neutral-700">
          <input
            type="checkbox"
            checked={onlyOpen}
            onChange={(e) => setOnlyOpen(e.target.checked)}
            className="rounded border-neutral-300"
          />
          Open only
        </label>
      </div>

      {feedback && (
        <div
          className={`rounded-lg px-3 py-2 text-xs font-medium ${
            feedback.type === "ok"
              ? "bg-emerald-50 text-emerald-800"
              : "bg-red-50 text-red-700"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {selectedRestaurant ? (
        <div className="space-y-3 rounded-xl border border-neutral-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-3">
            <div>
              <button
                type="button"
                onClick={() => setSelectedRestaurant(null)}
                className="text-xs font-medium text-orange-600 hover:underline"
              >
                ← Back to Restaurants
              </button>
              <h2 className="mt-1 text-lg font-bold text-neutral-900">
                {selectedRestaurant.name}{" "}
                <span className="text-xs font-normal text-neutral-500">
                  ({selectedRestaurant.id})
                </span>
              </h2>
              <p className="text-xs text-neutral-600">
                {selectedRestaurant.cuisine} • {selectedRestaurant.city} • ★{" "}
                {selectedRestaurant.rating} • {selectedRestaurant.open_hours}
                {!selectedRestaurant.is_open && " • CLOSED"}
              </p>
            </div>
            {filteredOutCount > 0 && (
              <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                {filteredOutCount} hidden by your {profile.diet}/allergen profile
              </span>
            )}
          </div>

          {menuLoading ? (
            <p className="py-6 text-center text-sm text-neutral-500">
              Loading menu...
            </p>
          ) : menuDishes.length === 0 ? (
            <p className="py-6 text-center text-sm text-neutral-500">
              No dishes on this menu match your diet and allergen profile.
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {menuDishes.map((dish) => (
                <div
                  key={dish.id}
                  className="flex flex-col justify-between rounded-xl border border-neutral-200 p-3"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-semibold text-neutral-900">
                        {dish.name}
                      </h3>
                      <span className="text-sm font-bold text-neutral-900">
                        ₹{dish.price}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1 text-[11px]">
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 font-mono text-neutral-600">
                        {dish.id}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-medium ${
                          dish.veg_type === "veg"
                            ? "bg-emerald-50 text-emerald-700"
                            : dish.veg_type === "egg"
                              ? "bg-amber-50 text-amber-700"
                              : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {dish.veg_type}
                      </span>
                      {dish.jain_friendly && (
                        <span className="rounded bg-lime-50 px-1.5 py-0.5 font-medium text-lime-800">
                          Jain
                        </span>
                      )}
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-600">
                        Spice {dish.spice_level}/5
                      </span>
                      <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-600">
                        {dish.prep_minutes}m prep
                      </span>
                    </div>
                    {dish.allergens.length > 0 && (
                      <p className="mt-1 text-[11px] text-neutral-500">
                        Allergens: {dish.allergens.join(", ")}
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!selectedRestaurant.is_open}
                    onClick={() => void handleAddToCart(dish)}
                    className="mt-3 w-full rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-orange-600 disabled:cursor-not-allowed disabled:bg-neutral-300"
                  >
                    {selectedRestaurant.is_open ? "Add to Cart" : "Closed"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <p className="py-8 text-center text-sm text-neutral-500">
          Loading restaurants in {city}...
        </p>
      ) : restaurants.length === 0 ? (
        <div className="rounded-xl border border-neutral-200 bg-white p-6 text-center text-sm text-neutral-600">
          {emptyReason ?? "No matching restaurants found."}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {restaurants.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => void openMenu(r)}
              className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-4 text-left transition hover:border-orange-400 hover:shadow-sm"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-bold text-neutral-900">
                    {r.name}
                  </h3>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      r.is_open
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-red-50 text-red-700"
                    }`}
                  >
                    {r.is_open ? "Open" : "Closed"}
                  </span>
                </div>
                <p className="mt-1 text-xs text-neutral-600">
                  {r.cuisine} • ★ {r.rating} • {"₹".repeat(r.price_band)}
                </p>
                {r.description_untrusted && (
                  <p className="mt-1.5 line-clamp-2 text-xs text-neutral-500">
                    {r.description_untrusted}
                  </p>
                )}
              </div>
              <div className="mt-3 flex items-center justify-between text-[11px] text-neutral-500">
                <span className="font-mono">{r.id}</span>
                <span>
                  {r.matching_dish_count ?? 0} safe dishes • ~
                  {r.est_eta_minutes ?? 25} min ETA
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
