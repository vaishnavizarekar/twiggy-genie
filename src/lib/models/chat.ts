import { z } from "zod";

export const chatRequestSchema = z.object({
  conversation_id: z.string().trim().min(1).max(120).optional(),
  message: z
    .string()
    .trim()
    .min(1, "Message cannot be empty.")
    .max(2000, "Message cannot exceed 2000 characters."),
  stream: z.boolean().optional(),
});
export type ChatRequestInput = z.infer<typeof chatRequestSchema>;

export interface ChatTurnMessage {
  role: "user" | "assistant";
  content: string;
  created_at: Date;
}

/**
 * Server-tracked confirmation state bound strictly to user_id, cart_id,
 * cart_version, and expiry. Never trusted from client payloads.
 */
export interface PendingConfirmationState {
  confirmation_id: string;
  cart_id: string;
  cart_version: number;
  total_amount_inr: number;
  requires_high_value_confirm: boolean;
  /** True only after user explicitly confirms > ₹2,000 a second time. */
  high_value_confirmed: boolean;
  expires_at: Date;
}

export interface ConversationDocument {
  _id: string;
  user_id: string;
  messages: ChatTurnMessage[];
  pending_confirmation: PendingConfirmationState | null;
  created_at: Date;
  updated_at: Date;
}

/** Sanitized G1 tool-call trace emitted during agent execution. */
export interface ToolCallTrace {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  duration_ms: number;
  error_code?: string;
  summary: string;
}

export interface GeminiUsage {
  prompt_tokens: number;
  candidates_tokens: number;
  total_tokens: number;
}

export type ChatStreamEvent =
  | { type: "session"; conversation_id: string }
  | { type: "trace"; trace: ToolCallTrace }
  | { type: "delta"; text: string }
  | {
      type: "done";
      conversation_id: string;
      reply: string;
      traces: ToolCallTrace[];
      usage: GeminiUsage;
      pending_confirmation: {
        cart_version: number;
        total_amount_inr: number;
        requires_high_value_confirm: boolean;
        high_value_confirmed: boolean;
        expires_at: string;
      } | null;
    }
  | { type: "error"; code: string; message: string };
