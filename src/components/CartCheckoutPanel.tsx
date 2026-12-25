"use client";

import { useState } from "react";
import type { CartState, PreviewOrderState } from "./types";

interface CartCheckoutPanelProps {
  token: string;
  cart: CartState | null;
  onCartChanged: () => void;
  onOrderPlaced: (orderId: string) => void;
}

export function CartCheckoutPanel({
  token,
  cart,
  onCartChanged,
  onOrderPlaced,
}: CartCheckoutPanelProps) {
  const [addressText, setAddressText] = useState("");
  const [preview, setPreview] = useState<PreviewOrderState | null>(null);
  const [highValueStep2, setHighValueStep2] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateQty = async (dishId: string, quantity: number) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    setHighValueStep2(false);
    try {
      const res = await fetch("/api/cart", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dish_id: dishId, quantity }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to update cart.");
      }
      onCartChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cart update failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    setHighValueStep2(false);
    try {
      const res = await fetch("/api/cart", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error?.message ?? "Failed to clear cart.");
      }
      onCartChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Clear cart failed.");
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async () => {
    setBusy(true);
    setError(null);
    setHighValueStep2(false);
    try {
      const deliveryOverride =
        addressText.trim().length > 0 && cart?.delivery_address
          ? {
              text: addressText.trim(),
              lat: cart.delivery_address.lat,
              lng: cart.delivery_address.lng,
            }
          : undefined;

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "preview",
          ...(deliveryOverride ? { delivery_address: deliveryOverride } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Preview failed.");
      }
      setPreview(data as PreviewOrderState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview order failed.");
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceOrder = async (confirmHighValue = false) => {
    if (!preview) return;

    // Enforce second explicit confirmation step in UI when > ₹2,000
    if (preview.requires_high_value_confirm && !confirmHighValue) {
      setHighValueStep2(true);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "place",
          confirmation_id: preview.confirmation_id,
          ...(confirmHighValue ? { confirm_high_value: true } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Order placement failed.");
      }
      setPreview(null);
      setHighValueStep2(false);
      onCartChanged();
      onOrderPlaced(data.order_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Place order failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!cart || cart.items.length === 0) {
    return (
      <div className="rounded-xl border border-neutral-200 bg-white p-6 text-center">
        <h2 className="text-base font-bold text-neutral-900">Your Cart</h2>
        <p className="mt-2 text-sm text-neutral-500">
          Your cart is empty. Browse restaurants or ask Twiggy Genie to add
          dishes.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-4">
      <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
        <div>
          <h2 className="text-base font-bold text-neutral-900">
            Cart • {cart.restaurant_name ?? cart.restaurant_id}
          </h2>
          <p className="text-xs text-neutral-500">
            Version {cart.version}
            {cart.eta_minutes ? ` • Est. ETA ${cart.eta_minutes} min` : ""}
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleClear()}
          className="text-xs font-medium text-red-600 hover:underline"
        >
          Clear Cart
        </button>
      </div>

      {cart.warnings.length > 0 && (
        <div className="space-y-1 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-900">
          {cart.warnings.map((w, idx) => (
            <p key={idx}>⚠ {w}</p>
          ))}
        </div>
      )}

      <div className="divide-y divide-neutral-100">
        {cart.items.map((item) => (
          <div
            key={item.dish_id}
            className="flex items-center justify-between gap-3 py-2.5"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-neutral-900">
                {item.name}
              </p>
              <p className="text-xs text-neutral-500">
                {item.dish_id} • ₹{item.unit_price_inr} each
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void updateQty(item.dish_id, item.quantity - 1)}
                className="h-7 w-7 rounded-lg border border-neutral-300 text-sm font-semibold hover:bg-neutral-100"
              >
                -
              </button>
              <span className="w-6 text-center text-sm font-semibold">
                {item.quantity}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void updateQty(item.dish_id, item.quantity + 1)}
                className="h-7 w-7 rounded-lg border border-neutral-300 text-sm font-semibold hover:bg-neutral-100"
              >
                +
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void updateQty(item.dish_id, 0)}
                className="ml-1 text-xs text-neutral-400 hover:text-red-600"
                title="Remove item"
              >
                ✕
              </button>
            </div>
            <span className="w-16 text-right text-sm font-bold text-neutral-900">
              ₹{item.line_total_inr}
            </span>
          </div>
        ))}
      </div>

      {cart.delivery_address && (
        <div>
          <label className="block text-xs font-medium text-neutral-600">
            Delivery Address Note (optional)
          </label>
          <input
            type="text"
            value={addressText}
            onChange={(e) => {
              setAddressText(e.target.value);
              setPreview(null);
            }}
            placeholder={cart.delivery_address.text}
            className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs"
          />
        </div>
      )}

      <div className="flex items-center justify-between border-t border-neutral-100 pt-3">
        <span className="text-sm font-medium text-neutral-600">Subtotal</span>
        <span className="text-lg font-bold text-neutral-900">
          ₹{cart.subtotal_inr}
        </span>
      </div>

      {error && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {!preview ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePreview()}
          className="w-full rounded-xl bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
        >
          {busy ? "Preparing preview..." : "Preview Order"}
        </button>
      ) : (
        <div className="space-y-3 rounded-xl border border-orange-200 bg-orange-50 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-orange-800">
              Order Confirmation Preview
            </span>
            <span className="font-mono text-[11px] text-orange-700">
              ETA {preview.eta_minutes} min
            </span>
          </div>
          <p className="text-xs text-neutral-700">
            Deliver to: <span className="font-medium">{preview.delivery_address.text}</span>
          </p>
          <p className="text-xs text-neutral-700">
            Total: <span className="font-bold">₹{preview.total_amount_inr}</span> •
            Expires at{" "}
            {new Date(preview.expires_at).toLocaleTimeString()}
          </p>

          {highValueStep2 ? (
            <div className="space-y-2 rounded-lg border border-red-300 bg-red-50 p-3">
              <p className="text-xs font-bold text-red-800">
                High-Value Second Confirmation Required (&gt; ₹2,000)
              </p>
              <p className="text-xs text-red-700">
                Your order total is ₹{preview.total_amount_inr}. Please confirm a
                second time to place this order.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePlaceOrder(true)}
                  className="flex-1 rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white hover:bg-red-700"
                >
                  Confirm Second Time &amp; Place Order
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setHighValueStep2(false)}
                  className="rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-700"
                >
                  Back
                </button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePlaceOrder(false)}
                className="flex-1 rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {busy ? "Placing..." : "Confirm & Place Order"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPreview(null)}
                className="rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs font-medium text-neutral-700"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
