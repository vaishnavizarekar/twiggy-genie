"use client";

import { useCallback, useEffect, useState } from "react";
import { AuthGate } from "@/components/AuthGate";
import { CartCheckoutPanel } from "@/components/CartCheckoutPanel";
import { ChatAssistant } from "@/components/ChatAssistant";
import { OrderTracker } from "@/components/OrderTracker";
import { ProfilePanel } from "@/components/ProfilePanel";
import { RestaurantBrowser } from "@/components/RestaurantBrowser";
import type {
  CartState,
  PublicUser,
  UserPreferences,
} from "@/components/types";

type ActiveTab = "browse" | "chat" | "cart" | "orders" | "profile";

const TOKEN_STORAGE_KEY = "twiggy_genie_token";

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences>({
    preferred_cuisines: [],
    preferred_spice: null,
    notes: [],
  });
  const [cart, setCart] = useState<CartState | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("browse");
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [ordersRefresh, setOrdersRefresh] = useState(0);
  const [initializing, setInitializing] = useState(true);

  useEffect(() => {
    const saved = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (saved) {
      setToken(saved);
    }
    setInitializing(false);
  }, []);

  const loadAccountAndCart = useCallback(async (authToken: string) => {
    try {
      const [profileRes, cartRes] = await Promise.all([
        fetch("/api/profile", {
          headers: { Authorization: `Bearer ${authToken}` },
        }),
        fetch("/api/cart", {
          headers: { Authorization: `Bearer ${authToken}` },
        }),
      ]);

      if (profileRes.status === 401) {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
        setUser(null);
        return;
      }

      if (profileRes.ok) {
        const pData = await profileRes.json();
        setUser(pData.user);
        if (pData.preferences) setPreferences(pData.preferences);
      }

      if (cartRes.ok) {
        const cData = await cartRes.json();
        setCart(cData);
      }
    } catch {
      // Keep UI resilient on transient fetch errors
    }
  }, []);

  useEffect(() => {
    if (token) {
      void loadAccountAndCart(token);
    }
  }, [token, loadAccountAndCart]);

  const handleAuthenticated = (newToken: string) => {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    setToken(newToken);
  };

  const handleSignOut = () => {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setCart(null);
    setSelectedOrderId(null);
  };

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-neutral-500">
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!token || !user) {
    return <AuthGate onAuthenticated={handleAuthenticated} />;
  }

  const cartItemCount =
    cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="sticky top-0 z-20 border-b border-neutral-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="text-lg font-extrabold tracking-tight text-orange-600">
              Twiggy Genie
            </span>
            <span className="hidden rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-medium text-neutral-700 sm:inline-block">
              {user.profile.city} • {user.profile.diet}
              {user.profile.allergens.length > 0
                ? ` • No ${user.profile.allergens.join(", ")}`
                : ""}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("cart")}
              className="rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white lg:hidden"
            >
              Cart ({cartItemCount})
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
            >
              Sign Out
            </button>
          </div>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2">
          {(
            [
              { id: "browse", label: "Browse & Menus" },
              { id: "chat", label: "Genie AI Chat" },
              { id: "cart", label: `Cart (${cartItemCount})` },
              { id: "orders", label: "Live Orders" },
              { id: "profile", label: "Profile" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === tab.id
                  ? "bg-orange-600 text-white"
                  : "text-neutral-600 hover:bg-neutral-100"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto grid max-w-7xl gap-6 px-4 py-6 lg:grid-cols-12">
        <section className="lg:col-span-8">
          {activeTab === "browse" && (
            <RestaurantBrowser
              token={token}
              profile={user.profile}
              onCartUpdated={() => void loadAccountAndCart(token)}
            />
          )}
          {activeTab === "chat" && (
            <ChatAssistant
              token={token}
              onCartOrOrderChanged={() => {
                void loadAccountAndCart(token);
                setOrdersRefresh((n) => n + 1);
              }}
            />
          )}
          {activeTab === "cart" && (
            <CartCheckoutPanel
              token={token}
              cart={cart}
              onCartChanged={() => void loadAccountAndCart(token)}
              onOrderPlaced={(orderId) => {
                setSelectedOrderId(orderId);
                setOrdersRefresh((n) => n + 1);
                setActiveTab("orders");
              }}
            />
          )}
          {activeTab === "orders" && (
            <OrderTracker
              token={token}
              selectedOrderId={selectedOrderId}
              onSelectOrder={setSelectedOrderId}
              refreshSignal={ordersRefresh}
            />
          )}
          {activeTab === "profile" && (
            <ProfilePanel
              token={token}
              user={user}
              preferences={preferences}
              onUpdated={() => void loadAccountAndCart(token)}
            />
          )}
        </section>

        <aside className="hidden space-y-6 lg:col-span-4 lg:block">
          <CartCheckoutPanel
            token={token}
            cart={cart}
            onCartChanged={() => void loadAccountAndCart(token)}
            onOrderPlaced={(orderId) => {
              setSelectedOrderId(orderId);
              setOrdersRefresh((n) => n + 1);
              setActiveTab("orders");
            }}
          />
        </aside>
      </main>
    </div>
  );
}
