"use client";

import { useState } from "react";
import {
  ALL_ALLERGENS,
  ALL_CITIES,
  ALL_DIETS,
  type Allergen,
  type City,
  type Diet,
} from "./types";

interface AuthGateProps {
  onAuthenticated: (token: string) => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<"demo" | "login" | "register">("demo");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState<City>("Bengaluru");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [budget, setBudget] = useState<string>("500");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (item: Allergen) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const parsedBudget =
        budget.trim().length > 0 && Number(budget) > 0
          ? Number(budget)
          : undefined;

      if (mode === "demo") {
        const res = await fetch("/api/eval/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            profile: {
              city,
              diet,
              allergens,
              ...(parsedBudget ? { budget: parsedBudget } : {}),
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message ?? "Failed to start session.");
        }
        onAuthenticated(data.token);
      } else if (mode === "register") {
        const res = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            password,
            profile: {
              city,
              diet,
              allergens,
              ...(parsedBudget ? { budget: parsedBudget } : {}),
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message ?? "Registration failed.");
        }
        onAuthenticated(data.token);
      } else {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message ?? "Sign in failed.");
        }
        onAuthenticated(data.token);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-orange-600">
              Twiggy Genie
            </p>
            <h1 className="mt-1 text-2xl font-bold text-neutral-900">
              Sign in to Order
            </h1>
          </div>
          <span className="rounded-full bg-orange-50 px-3 py-1 text-xs font-medium text-orange-700">
            Safe AI Ordering
          </span>
        </div>

        <div className="mt-5 grid grid-cols-3 gap-1 rounded-xl bg-neutral-100 p-1 text-xs font-medium">
          {(
            [
              { id: "demo", label: "Quick Session" },
              { id: "login", label: "Sign In" },
              { id: "register", label: "Create Account" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                setError(null);
              }}
              className={`rounded-lg py-2 transition ${
                mode === tab.id
                  ? "bg-white text-neutral-900 shadow-sm"
                  : "text-neutral-600 hover:text-neutral-900"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {mode !== "demo" && (
            <>
              <div>
                <label className="block text-xs font-medium text-neutral-700">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-neutral-700">
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={mode === "register" ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    mode === "register" ? "At least 8 characters" : "••••••••"
                  }
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                />
              </div>
            </>
          )}

          {mode !== "login" && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-700">
                    City
                  </label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value as City)}
                    className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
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
                    className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                  >
                    {ALL_DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700">
                  Allergens to Block
                </label>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {ALL_ALLERGENS.map((item) => {
                    const active = allergens.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => toggleAllergen(item)}
                        className={`rounded-full border px-2.5 py-1 text-xs transition ${
                          active
                            ? "border-red-600 bg-red-50 font-medium text-red-700"
                            : "border-neutral-200 bg-neutral-50 text-neutral-600 hover:border-neutral-300"
                        }`}
                      >
                        {item.replace("_", " ")}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-700">
                  Budget Guidance (₹, optional)
                </label>
                <input
                  type="number"
                  min={50}
                  value={budget}
                  onChange={(e) => setBudget(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
                />
              </div>
            </>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-orange-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-orange-700 disabled:opacity-60"
          >
            {loading
              ? "Please wait..."
              : mode === "demo"
                ? "Start Isolated Session"
                : mode === "register"
                  ? "Create Account"
                  : "Sign In"}
          </button>
        </form>
      </div>
    </div>
  );
}
