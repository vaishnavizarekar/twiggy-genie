"use client";

import { useState } from "react";
import {
  ALL_ALLERGENS,
  ALL_CITIES,
  ALL_DIETS,
  type Allergen,
  type City,
  type Diet,
  type PublicUser,
  type UserPreferences,
} from "./types";

interface ProfilePanelProps {
  token: string;
  user: PublicUser;
  preferences: UserPreferences;
  onUpdated: () => void;
}

export function ProfilePanel({
  token,
  user,
  preferences,
  onUpdated,
}: ProfilePanelProps) {
  const [city, setCity] = useState<City>(user.profile.city);
  const [diet, setDiet] = useState<Diet>(user.profile.diet);
  const [allergens, setAllergens] = useState<Allergen[]>(
    user.profile.allergens
  );
  const [budget, setBudget] = useState<string>(
    user.profile.budget ? String(user.profile.budget) : ""
  );
  const [spicePref, setSpicePref] = useState<
    "mild" | "medium" | "spicy" | ""
  >(preferences.preferred_spice ?? "");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const toggleAllergen = (a: Allergen) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          profile: {
            city,
            diet,
            allergens,
            budget:
              budget.trim().length > 0 && Number(budget) > 0
                ? Number(budget)
                : null,
          },
          preferences: {
            preferred_spice: spicePref === "" ? null : spicePref,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to save profile.");
      }
      setStatus("Profile and preferences saved.");
      onUpdated();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      className="space-y-4 rounded-xl border border-neutral-200 bg-white p-4"
    >
      <div>
        <h2 className="text-base font-bold text-neutral-900">
          Profile &amp; Safety Constraints
        </h2>
        <p className="text-xs text-neutral-500">
          Account: {user.email ?? user.id} ({user.role})
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="block text-xs font-medium text-neutral-700">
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
        <div>
          <label className="block text-xs font-medium text-neutral-700">
            Diet
          </label>
          <select
            value={diet}
            onChange={(e) => setDiet(e.target.value as Diet)}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-sm"
          >
            {ALL_DIETS.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-neutral-700">
            Budget (₹)
          </label>
          <input
            type="number"
            min={50}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            placeholder="Optional"
            className="mt-1 w-full rounded-lg border border-neutral-300 px-2.5 py-1.5 text-sm"
          />
        </div>
      </div>

      <div>
        <label className="block text-xs font-medium text-neutral-700">
          Blocked Allergens
        </label>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {ALL_ALLERGENS.map((item) => {
            const active = allergens.includes(item);
            return (
              <button
                key={item}
                type="button"
                onClick={() => toggleAllergen(item)}
                className={`rounded-full border px-2.5 py-1 text-xs ${
                  active
                    ? "border-red-600 bg-red-50 font-medium text-red-700"
                    : "border-neutral-200 bg-neutral-50 text-neutral-600"
                }`}
              >
                {item.replace("_", " ")}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-lg bg-neutral-50 p-3">
        <p className="text-xs font-semibold text-neutral-700">
          G2 Preference Memory (Advisory Only)
        </p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] text-neutral-500">
              Preferred Spice
            </label>
            <select
              value={spicePref}
              onChange={(e) =>
                setSpicePref(
                  e.target.value as "mild" | "medium" | "spicy" | ""
                )
              }
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="">No preference</option>
              <option value="mild">Mild</option>
              <option value="medium">Medium</option>
              <option value="spicy">Spicy</option>
            </select>
          </div>
          <div>
            <p className="text-[11px] text-neutral-500">Learned Cuisines</p>
            <p className="mt-1.5 text-xs text-neutral-700">
              {preferences.preferred_cuisines.length > 0
                ? preferences.preferred_cuisines.join(", ")
                : "None yet (learned from chat)"}
            </p>
          </div>
        </div>
      </div>

      {status && (
        <p className="text-xs font-medium text-emerald-700">{status}</p>
      )}

      <button
        type="submit"
        disabled={saving}
        className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
      >
        {saving ? "Saving..." : "Save Profile"}
      </button>
    </form>
  );
}
