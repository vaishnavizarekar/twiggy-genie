"use client";

import { useCallback, useEffect, useState } from "react";
import type { OrderStatus, OrderSummary } from "./types";

const LIFECYCLE_STEPS: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

interface OrderTrackerProps {
  token: string;
  selectedOrderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  refreshSignal: number;
}

export function OrderTracker({
  token,
  selectedOrderId,
  onSelectOrder,
  refreshSignal,
}: OrderTrackerProps) {
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [liveOrder, setLiveOrder] = useState<OrderSummary | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadOrders = useCallback(async () => {
    try {
      const res = await fetch("/api/orders", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Failed to load orders.");
      }
      const list = (data.orders ?? []) as OrderSummary[];
      setOrders(list);
      if (!selectedOrderId && list[0]) {
        onSelectOrder(list[0].order_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error loading orders.");
    }
  }, [token, selectedOrderId, onSelectOrder]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders, refreshSignal]);

  // G3 Live Order Tracking SSE subscription using fetch + Authorization header
  useEffect(() => {
    if (!selectedOrderId) {
      setLiveOrder(null);
      return;
    }

    const controller = new AbortController();
    setStreaming(true);
    setError(null);

    (async () => {
      try {
        const res = await fetch(`/api/orders/${selectedOrderId}/stream`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            const lines = frame.split("\n");
            const eventLine = lines.find((l) => l.startsWith("event: "));
            const dataLine = lines.find((l) => l.startsWith("data: "));
            if (!dataLine) continue;
            const eventType = eventLine?.slice(7).trim();
            if (eventType === "order") {
              const updated = JSON.parse(dataLine.slice(6)) as OrderSummary;
              setLiveOrder(updated);
              setOrders((prev) =>
                prev.map((o) => (o.order_id === updated.order_id ? updated : o))
              );
            }
          }
        }
      } catch (err) {
        if ((err as { name?: string }).name !== "AbortError") {
          setError("Live tracking stream disconnected.");
        }
      } finally {
        setStreaming(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [selectedOrderId, token]);

  const handleCancel = async (orderId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ reason: "Cancelled by user from UI" }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Cancel failed.");
      }
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cancel failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleAdvanceStatus = async (orderId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message ?? "Advance failed.");
      }
      setLiveOrder(data as OrderSummary);
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Advance failed.");
    } finally {
      setBusy(false);
    }
  };

  if (orders.length === 0) {
    return (
      <div className="rounded-xl border border-neutral-200 bg-white p-6 text-center">
        <h2 className="text-base font-bold text-neutral-900">Orders</h2>
        <p className="mt-2 text-sm text-neutral-500">
          No orders placed yet in this account.
        </p>
      </div>
    );
  }

  const active =
    liveOrder && liveOrder.order_id === selectedOrderId
      ? liveOrder
      : orders.find((o) => o.order_id === selectedOrderId) ?? orders[0]!;

  const activeIdx = LIFECYCLE_STEPS.indexOf(active.status);
  const canCancel =
    active.status === "PLACED" || active.status === "ACCEPTED";
  const canAdvance =
    active.status !== "DELIVERED" && active.status !== "CANCELLED";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {orders.map((o) => (
          <button
            key={o.order_id}
            type="button"
            onClick={() => onSelectOrder(o.order_id)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              active.order_id === o.order_id
                ? "border-orange-600 bg-orange-50 text-orange-800"
                : "border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300"
            }`}
          >
            {o.restaurant_name} • ₹{o.total_amount_inr} ({o.status})
          </button>
        ))}
      </div>

      <div className="space-y-4 rounded-xl border border-neutral-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-100 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-neutral-900">
                {active.restaurant_name}
              </h2>
              {streaming && (
                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  ● Live SSE
                </span>
              )}
            </div>
            <p className="font-mono text-[11px] text-neutral-500">
              {active.order_id} • ETA {active.eta_minutes} min • ₹
              {active.total_amount_inr}
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              active.status === "CANCELLED"
                ? "bg-red-50 text-red-700"
                : active.status === "DELIVERED"
                  ? "bg-emerald-50 text-emerald-700"
                  : "bg-orange-50 text-orange-700"
            }`}
          >
            {active.status}
          </span>
        </div>

        {active.status !== "CANCELLED" && (
          <div className="grid grid-cols-5 gap-1">
            {LIFECYCLE_STEPS.map((step, i) => {
              const reached = activeIdx >= i;
              return (
                <div key={step} className="text-center">
                  <div
                    className={`h-1.5 rounded-full ${
                      reached ? "bg-orange-600" : "bg-neutral-200"
                    }`}
                  />
                  <p className="mt-1 truncate text-[10px] font-medium text-neutral-600">
                    {step.replace(/_/g, " ")}
                  </p>
                </div>
              );
            })}
          </div>
        )}

        <div className="space-y-1 text-xs text-neutral-700">
          {active.items.map((item) => (
            <div key={item.dish_id} className="flex justify-between">
              <span>
                {item.quantity}× {item.name}
              </span>
              <span className="font-medium">₹{item.line_total_inr}</span>
            </div>
          ))}
        </div>

        {error && (
          <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {canAdvance && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAdvanceStatus(active.order_id)}
              className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50"
            >
              Simulate Next Status (Kitchen/Courier)
            </button>
          )}
          <button
            type="button"
            disabled={busy || !canCancel}
            onClick={() => void handleCancel(active.order_id)}
            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:bg-neutral-300"
          >
            {canCancel ? "Cancel Order" : "Cannot Cancel After PREPARING"}
          </button>
        </div>

        <div className="border-t border-neutral-100 pt-2">
          <p className="text-[11px] font-semibold text-neutral-500">
            Status History
          </p>
          <ul className="mt-1 space-y-1 text-[11px] text-neutral-600">
            {active.status_history.map((h, i) => (
              <li key={i}>
                <span className="font-semibold">{h.status}</span> —{" "}
                {new Date(h.at).toLocaleTimeString()}
                {h.note ? ` (${h.note})` : ""}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
