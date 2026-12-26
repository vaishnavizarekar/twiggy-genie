"use client";

import { useState } from "react";
import type { ToolCallTrace } from "./types";

interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  traces?: ToolCallTrace[];
}

interface ChatAssistantProps {
  token: string;
  onCartOrOrderChanged: () => void;
}

const QUICK_PROMPTS = [
  "Recommend spicy veg food under ₹300",
  "Show my cart and preview the order",
  "yes",
];

export function ChatAssistant({
  token,
  onCartOrOrderChanged,
}: ChatAssistantProps) {
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [liveTraces, setLiveTraces] = useState<ToolCallTrace[]>([]);
  const [error, setError] = useState<string | null>(null);

  const sendMessage = async (textToSend: string) => {
    const trimmed = textToSend.trim();
    if (!trimmed || streaming) return;

    setError(null);
    setInput("");
    setStreaming(true);
    setLiveTraces([]);

    const userMsg: ChatMessageItem = {
      id: `u_${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const assistantId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: "assistant", content: "", traces: [] },
    ]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...(conversationId ? { conversation_id: conversationId } : {}),
          message: trimmed,
          stream: true,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message ?? "Chat request failed.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let shouldRefreshCommerce = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const line = frame
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!line) continue;
          const event = JSON.parse(line.slice(6)) as {
            type: string;
            conversation_id?: string;
            trace?: ToolCallTrace;
            text?: string;
            reply?: string;
            traces?: ToolCallTrace[];
            message?: string;
          };

          if (event.type === "session" && event.conversation_id) {
            setConversationId(event.conversation_id);
          } else if (event.type === "trace" && event.trace) {
            const trace = event.trace;
            setLiveTraces((prev) => [...prev, trace]);
            if (
              trace.ok &&
              (trace.tool === "add_to_cart" ||
                trace.tool === "place_order" ||
                trace.tool === "cancel_order" ||
                trace.tool === "commerce_clear_cart" ||
                trace.tool === "commerce_update_cart")
            ) {
              shouldRefreshCommerce = true;
            }
          } else if (event.type === "delta" && event.text) {
            const chunk = event.text;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, content: m.content + chunk } : m
              )
            );
          } else if (event.type === "done") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: event.reply ?? m.content,
                      traces: event.traces ?? [],
                    }
                  : m
              )
            );
          } else if (event.type === "error") {
            setError(event.message ?? "AI error occurred.");
            setMessages((prev) =>
              prev.filter((m) => !(m.id === assistantId && m.content === ""))
            );
          }
        }
      }

      if (shouldRefreshCommerce) {
        onCartOrOrderChanged();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach Genie.");
      setMessages((prev) =>
        prev.filter((m) => !(m.id === assistantId && m.content === ""))
      );
    } finally {
      setStreaming(false);
    }
  };

  return (
    <div className="flex h-[560px] flex-col rounded-xl border border-neutral-200 bg-white">
      <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold text-neutral-900">
            Twiggy Genie AI
          </h2>
          <p className="text-[11px] text-neutral-500">
            Streaming assistant with G1 tool-call traces
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setConversationId(undefined);
            setMessages([]);
            setLiveTraces([]);
            setError(null);
          }}
          className="rounded-lg border border-neutral-200 px-2.5 py-1 text-xs text-neutral-600 hover:bg-neutral-50"
        >
          New Chat
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.length === 0 && (
          <div className="rounded-xl bg-neutral-50 p-4 text-xs text-neutral-600">
            <p className="font-medium text-neutral-800">
              Ask Genie to search menus, check allergens, preview your cart, or
              track orders.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => void sendMessage(q)}
                  className="rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-xs text-neutral-700 hover:border-orange-400"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col ${
              m.role === "user" ? "items-end" : "items-start"
            }`}
          >
            <div
              className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm ${
                m.role === "user"
                  ? "bg-orange-600 text-white"
                  : "bg-neutral-100 text-neutral-900"
              }`}
            >
              {m.content || (streaming ? "Thinking..." : "")}
            </div>

            {m.traces && m.traces.length > 0 && (
              <details className="mt-1.5 max-w-[90%] rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-[11px] text-neutral-600">
                <summary className="cursor-pointer font-medium">
                  Tool traces ({m.traces.length})
                </summary>
                <div className="mt-1.5 space-y-1">
                  {m.traces.map((t, idx) => (
                    <div
                      key={`${t.tool}_${idx}`}
                      className="rounded bg-white p-1.5 font-mono text-[10px]"
                    >
                      <span
                        className={t.ok ? "text-emerald-700" : "text-red-700"}
                      >
                        {t.ok ? "✓" : "✗"} {t.tool}
                      </span>{" "}
                      ({t.duration_ms}ms) {JSON.stringify(t.args)}
                      {t.error_code && ` [${t.error_code}]`}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        ))}

        {streaming && liveTraces.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {liveTraces.map((t, i) => (
              <span
                key={`live_${i}`}
                className="rounded-full bg-orange-50 px-2 py-0.5 font-mono text-[10px] text-orange-800"
              >
                {t.tool} ({t.duration_ms}ms)
              </span>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="mx-4 mb-2 rounded-lg bg-red-50 px-3 py-1.5 text-xs text-red-700">
          {error}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage(input);
        }}
        className="flex gap-2 border-t border-neutral-100 p-3"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Twiggy Genie..."
          disabled={streaming}
          className="flex-1 rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
        >
          Send
        </button>
      </form>
    </div>
  );
}
