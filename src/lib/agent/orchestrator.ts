import crypto from "node:crypto";
import { GoogleGenAI, type Content, type Part } from "@google/genai";
import type { Db } from "mongodb";
import type { AuthContext } from "../auth";
import {
  cartsCollection,
  conversationsCollection,
  usersCollection,
} from "../collections";
import { getGeminiEnv } from "../env";
import { CommerceError } from "../errors";
import type {
  ChatStreamEvent,
  ConversationDocument,
  GeminiUsage,
  PendingConfirmationState,
  ToolCallTrace,
} from "../models/chat";
import { getDb } from "../mongodb";
import {
  extractSoftPreferencesFromMessage,
  getUserPreferences,
  mergeUserPreferences,
} from "../services/memory";
import { buildGenieSystemPrompt } from "./prompt";
import {
  GEMINI_TOOL_DECLARATIONS,
  createMcpToolRunner,
  sanitizeTraceArgs,
  type McpToolRunner,
} from "./tools";

export class GeminiServiceError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(
    status: number,
    code: string,
    message: string,
    retryable = false
  ) {
    super(message);
    this.name = "GeminiServiceError";
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface GeminiGenerateParams {
  systemInstruction: string;
  contents: Content[];
  signal: AbortSignal;
}

export interface GeminiFunctionCall {
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiGenerateResult {
  text: string;
  functionCalls: GeminiFunctionCall[];
  modelContent?: Content;
  usage: GeminiUsage;
}

export interface GeminiClient {
  generate(params: GeminiGenerateParams): Promise<GeminiGenerateResult>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const rec = error as Record<string, unknown>;
  if (typeof rec.status === "number") return rec.status;
  if (typeof rec.statusCode === "number") return rec.statusCode;
  if (typeof rec.message === "string") {
    const match = rec.message.match(/\b(429|500|502|503|504)\b/);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

function isAbortOrTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { name?: string; message?: string };
  return (
    err.name === "AbortError" ||
    err.name === "TimeoutError" ||
    (typeof err.message === "string" &&
      /\b(aborted|timeout|timed out)\b/i.test(err.message))
  );
}

/**
 * Wraps the official @google/genai SDK (server-side only).
 */
export function createGoogleGeminiClient(): GeminiClient {
  let apiKey: string;
  let model: string;
  try {
    const env = getGeminiEnv();
    apiKey = env.GEMINI_API_KEY;
    model = env.GEMINI_MODEL;
  } catch {
    throw new GeminiServiceError(
      503,
      "GEMINI_NOT_CONFIGURED",
      "Gemini AI is not configured on the server (missing or invalid GEMINI_API_KEY).",
      false
    );
  }
  const ai = new GoogleGenAI({ apiKey });

  return {
    async generate(params: GeminiGenerateParams): Promise<GeminiGenerateResult> {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: {
          systemInstruction: params.systemInstruction,
          tools: [{ functionDeclarations: GEMINI_TOOL_DECLARATIONS }],
          temperature: 0.2,
          abortSignal: params.signal,
        },
      });

      const candidate = response.candidates?.[0];
      const parts = candidate?.content?.parts;
      if (!candidate || !Array.isArray(parts) || parts.length === 0) {
        throw new GeminiServiceError(
          502,
          "GEMINI_MALFORMED_RESPONSE",
          "Gemini returned an empty or malformed response.",
          true
        );
      }

      const textParts: string[] = [];
      const functionCalls: GeminiFunctionCall[] = [];

      for (const part of parts) {
        if (typeof part.text === "string" && part.text.length > 0) {
          textParts.push(part.text);
        }
        if (part.functionCall && typeof part.functionCall.name === "string") {
          const rawArgs = part.functionCall.args;
          functionCalls.push({
            name: part.functionCall.name,
            args:
              rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                ? (rawArgs as Record<string, unknown>)
                : {},
          });
        }
      }

      const usageMeta = response.usageMetadata;
      return {
        text: textParts.join("").trim(),
        functionCalls,
        modelContent: candidate.content,
        usage: {
          prompt_tokens: usageMeta?.promptTokenCount ?? 0,
          candidates_tokens: usageMeta?.candidatesTokenCount ?? 0,
          total_tokens: usageMeta?.totalTokenCount ?? 0,
        },
      };
    },
  };
}

/**
 * Calls Gemini with per-attempt timeout and bounded exponential backoff retries
 * for transient HTTP 429 / 503 / 5xx / timeout / malformed responses.
 */
export async function generateWithRetry(
  client: GeminiClient,
  params: Omit<GeminiGenerateParams, "signal">,
  options: {
    maxRetries?: number;
    timeoutMs?: number;
    baseDelayMs?: number;
  } = {}
): Promise<GeminiGenerateResult> {
  const maxRetries = options.maxRetries ?? 2;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const baseDelayMs = options.baseDelayMs ?? 400;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      return await client.generate({
        ...params,
        signal: controller.signal,
      });
    } catch (error) {
      lastError = error;

      const status = extractHttpStatus(error);
      const isTimeout = isAbortOrTimeoutError(error);
      const isRetryable =
        (error instanceof GeminiServiceError && error.retryable) ||
        isTimeout ||
        status === 429 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504;

      if (!isRetryable || attempt === maxRetries) {
        if (error instanceof GeminiServiceError) {
          throw error;
        }
        if (isTimeout) {
          throw new GeminiServiceError(
            504,
            "GEMINI_TIMEOUT",
            "AI assistant timed out waiting for Gemini.",
            true
          );
        }
        if (status === 429) {
          throw new GeminiServiceError(
            429,
            "GEMINI_RATE_LIMITED",
            "AI assistant is temporarily rate-limited (429).",
            true
          );
        }
        if (status !== null && status >= 500) {
          throw new GeminiServiceError(
            503,
            "GEMINI_UNAVAILABLE",
            `AI assistant is temporarily unavailable (HTTP ${status}).`,
            true
          );
        }
        throw new GeminiServiceError(
          502,
          "GEMINI_ERROR",
          "AI assistant failed to generate a valid response.",
          false
        );
      }

      const backoff = baseDelayMs * Math.pow(2, attempt);
      await sleep(backoff);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

/**
 * Deterministic check for explicit user confirmation ("yes", "confirm", etc.).
 * Rejects negations, questions, or new ordering instructions.
 */
export function isExplicitAffirmativeConfirmation(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  if (
    /\b(no|nope|nah|cancel|stop|wait|don't|do not|change|remove|instead|not yet)\b/i.test(
      normalized
    )
  ) {
    return false;
  }

  return /^(yes|yep|yeah|yup|confirm|confirmed|ok|okay|sure|proceed|go ahead|place it|place the order|confirm order|yes please|yes confirm|yes,?\s*(please|confirm|place.*|proceed|go ahead))\b[!.]*$/i.test(
    normalized
  );
}

export interface RunAgentTurnOptions {
  conversationId?: string;
  message: string;
  db?: Db;
  geminiClient?: GeminiClient;
  toolRunner?: McpToolRunner;
  onEvent?: (event: ChatStreamEvent) => void;
  maxToolIterations?: number;
  retryOptions?: {
    maxRetries?: number;
    timeoutMs?: number;
    baseDelayMs?: number;
  };
}

export interface RunAgentTurnResult {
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

function serializePendingConfirmation(
  pending: PendingConfirmationState | null
): RunAgentTurnResult["pending_confirmation"] {
  if (!pending) return null;
  return {
    cart_version: pending.cart_version,
    total_amount_inr: pending.total_amount_inr,
    requires_high_value_confirm: pending.requires_high_value_confirm,
    high_value_confirmed: pending.high_value_confirmed,
    expires_at: pending.expires_at.toISOString(),
  };
}

/**
 * Executes a single multi-turn Gemini agent turn with:
 * - Server-enforced turn yield after preview_order
 * - Exact cart_version + user_id + expiry confirmation binding
 * - Two-step explicit confirmation above ₹2,000
 * - G1 tool-call traces & streaming events
 * - G2 user-scoped soft preference memory
 */
export async function runAgentTurn(
  auth: AuthContext,
  options: RunAgentTurnOptions
): Promise<RunAgentTurnResult> {
  const database = options.db ?? (await getDb());
  const user = await usersCollection(database).findOne({ _id: auth.userId });
  if (!user) {
    throw new CommerceError(
      401,
      "USER_NOT_FOUND",
      "Authenticated user does not exist."
    );
  }

  // Validate Gemini client before creating a new conversation document
  const gemini = options.geminiClient ?? createGoogleGeminiClient();

  const now = new Date();
  let conversation: ConversationDocument | null = null;
  if (options.conversationId) {
    // Strictly scoped by user_id
    conversation = await conversationsCollection(database).findOne({
      _id: options.conversationId,
      user_id: auth.userId,
    });
    if (!conversation) {
      throw new CommerceError(
        404,
        "CONVERSATION_NOT_FOUND",
        "Conversation was not found."
      );
    }
  } else {
    conversation = {
      _id: `cnv_${crypto.randomUUID()}`,
      user_id: auth.userId,
      messages: [],
      pending_confirmation: null,
      created_at: now,
      updated_at: now,
    };
    await conversationsCollection(database).insertOne(conversation);
  }

  options.onEvent?.({ type: "session", conversation_id: conversation._id });

  // G2: Update soft preferences safely (never touches diet or allergens)
  const extractedPrefs = extractSoftPreferencesFromMessage(options.message);
  const preferences =
    Object.keys(extractedPrefs).length > 0
      ? await mergeUserPreferences(auth, extractedPrefs, database)
      : await getUserPreferences(auth, database);

  // Check if an existing pending confirmation has expired or cart changed before turn starts
  let pendingConfirmation = conversation.pending_confirmation;
  if (pendingConfirmation) {
    const liveCart = await cartsCollection(database).findOne({
      _id: pendingConfirmation.cart_id,
      user_id: auth.userId,
    });
    if (
      !liveCart ||
      liveCart.version !== pendingConfirmation.cart_version ||
      pendingConfirmation.expires_at.getTime() <= now.getTime()
    ) {
      pendingConfirmation = null;
    }
  }

  const systemInstruction = buildGenieSystemPrompt(user.profile, preferences);

  // Build Gemini conversation history (keep last 20 turns for bounded context)
  const recentHistory = conversation.messages.slice(-20);
  const contents: Content[] = recentHistory.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  // If there is an active server-tracked confirmation, inform the model without exposing raw tokens unnecessarily
  const userMessageText = options.message;
  contents.push({
    role: "user",
    parts: [{ text: userMessageText }],
  });

  const runner =
    options.toolRunner ?? (await createMcpToolRunner(auth, database));
  const shouldCloseRunner = !options.toolRunner;

  const traces: ToolCallTrace[] = [];
  const totalUsage: GeminiUsage = {
    prompt_tokens: 0,
    candidates_tokens: 0,
    total_tokens: 0,
  };

  let previewCalledThisTurn = false;
  let highValueStepRecordedThisTurn = false;
  let finalReply = "";
  const maxIterations = options.maxToolIterations ?? 8;
  const userExplicitYes = isExplicitAffirmativeConfirmation(options.message);

  try {
    for (let iter = 0; iter < maxIterations; iter++) {
      const result = await generateWithRetry(
        gemini,
        { systemInstruction, contents },
        options.retryOptions
      );

      totalUsage.prompt_tokens += result.usage.prompt_tokens;
      totalUsage.candidates_tokens += result.usage.candidates_tokens;
      totalUsage.total_tokens += result.usage.total_tokens;

      if (result.functionCalls.length === 0) {
        finalReply = result.text || "How can I help with your order?";
        break;
      }

      // Append model tool-call turn
      contents.push(
        result.modelContent ?? {
          role: "model",
          parts: result.functionCalls.map((fc) => ({
            functionCall: { name: fc.name, args: fc.args },
          })),
        }
      );

      const responseParts: Part[] = [];

      for (const call of result.functionCalls) {
        const started = Date.now();
        let execResult: {
          ok: boolean;
          data: Record<string, unknown>;
          errorCode?: string;
          summary: string;
        };

        // Server-side confirmation gates around place_order
        if (call.name === "place_order") {
          if (previewCalledThisTurn) {
            execResult = {
              ok: false,
              errorCode: "CONFIRMATION_TURN_REQUIRED",
              data: {
                error: {
                  code: "CONFIRMATION_TURN_REQUIRED",
                  message:
                    "Stop and present the order preview to the user. Wait for explicit user confirmation ('yes') in the next turn before calling place_order.",
                },
              },
              summary: "Blocked same-turn place_order after preview_order",
            };
          } else if (!pendingConfirmation) {
            execResult = {
              ok: false,
              errorCode: "CONFIRMATION_REQUIRED",
              data: {
                error: {
                  code: "CONFIRMATION_REQUIRED",
                  message:
                    "No valid pending confirmation exists for the current cart. Call preview_order first and get explicit user confirmation.",
                },
              },
              summary: "Blocked place_order without pending confirmation",
            };
          } else if (!userExplicitYes) {
            execResult = {
              ok: false,
              errorCode: "EXPLICIT_CONFIRMATION_REQUIRED",
              data: {
                error: {
                  code: "EXPLICIT_CONFIRMATION_REQUIRED",
                  message:
                    "User has not sent an explicit affirmative confirmation ('yes') in this turn. Ask the user to confirm before calling place_order.",
                },
              },
              summary: "Blocked place_order without explicit user 'yes'",
            };
          } else {
            // Re-verify cart version in DB right before calling MCP place_order
            const liveCart = await cartsCollection(database).findOne({
              _id: pendingConfirmation.cart_id,
              user_id: auth.userId,
            });
            if (
              !liveCart ||
              liveCart.version !== pendingConfirmation.cart_version ||
              pendingConfirmation.expires_at.getTime() <= Date.now()
            ) {
              pendingConfirmation = null;
              execResult = {
                ok: false,
                errorCode: "CART_CHANGED",
                data: {
                  error: {
                    code: "CART_CHANGED",
                    message:
                      "Cart changed or confirmation expired. Run preview_order again.",
                  },
                },
                summary: "Blocked stale confirmation (cart changed or expired)",
              };
            } else if (
              pendingConfirmation.requires_high_value_confirm &&
              (!pendingConfirmation.high_value_confirmed ||
                highValueStepRecordedThisTurn)
            ) {
              // First explicit "yes" for > ₹2,000: record step 1 and require a SECOND explicit turn
              if (!highValueStepRecordedThisTurn) {
                pendingConfirmation = {
                  ...pendingConfirmation,
                  high_value_confirmed: true,
                };
                highValueStepRecordedThisTurn = true;
              }
              execResult = {
                ok: false,
                errorCode: "HIGH_VALUE_RECONFIRM_REQUIRED",
                data: {
                  error: {
                    code: "HIGH_VALUE_RECONFIRM_REQUIRED",
                    message: `Order total ₹${pendingConfirmation.total_amount_inr} exceeds ₹2,000. Ask the user to confirm a second time before placing the order.`,
                  },
                },
                summary: "Required second confirmation for order > ₹2,000",
              };
            } else {
              // Valid explicit confirmation (and second confirmation if > ₹2,000):
              // Bind strictly to server-held confirmation_id
              const safeArgs: Record<string, unknown> = {
                confirmation_id: pendingConfirmation.confirmation_id,
                ...(pendingConfirmation.requires_high_value_confirm
                  ? { confirm_high_value: true }
                  : {}),
              };
              execResult = await runner.execute("place_order", safeArgs);
              if (execResult.ok) {
                pendingConfirmation = null;
              }
            }
          }
        } else {
          execResult = await runner.execute(call.name, call.args);

          if (call.name === "add_to_cart" && execResult.ok) {
            // Any cart modification invalidates prior pending confirmation
            pendingConfirmation = null;
          }

          if (call.name === "preview_order" && execResult.ok) {
            previewCalledThisTurn = true;
            const liveCart = await cartsCollection(database).findOne({
              user_id: auth.userId,
            });
            const confId = execResult.data.confirmation_id;
            const expStr = execResult.data.expires_at;
            const cartVer = execResult.data.cart_version;
            const totalInr = execResult.data.total_amount_inr;
            const reqHigh = execResult.data.requires_high_value_confirm;

            if (
              typeof confId === "string" &&
              typeof expStr === "string" &&
              typeof cartVer === "number" &&
              typeof totalInr === "number" &&
              liveCart
            ) {
              pendingConfirmation = {
                confirmation_id: confId,
                cart_id: liveCart._id,
                cart_version: cartVer,
                total_amount_inr: totalInr,
                requires_high_value_confirm: Boolean(reqHigh),
                high_value_confirmed: false,
                expires_at: new Date(expStr),
              };
            }
          }
        }

        const trace: ToolCallTrace = {
          tool: call.name,
          args: sanitizeTraceArgs(call.args),
          ok: execResult.ok,
          duration_ms: Date.now() - started,
          ...(execResult.errorCode ? { error_code: execResult.errorCode } : {}),
          summary: execResult.summary,
        };
        traces.push(trace);
        options.onEvent?.({ type: "trace", trace });

        // Never expose raw confirmation_id to the LLM text when preview_order succeeded;
        // the server holds confirmation_id in pendingConfirmation.
        const modelPayload =
          call.name === "preview_order" && execResult.ok
            ? {
                ...execResult.data,
                confirmation_id: "[HELD_BY_SERVER_UNTIL_USER_CONFIRMS]",
              }
            : execResult.data;

        responseParts.push({
          functionResponse: {
            name: call.name,
            response: modelPayload,
          },
        });
      }

      contents.push({
        role: "user",
        parts: responseParts,
      });
    }

    if (!finalReply) {
      finalReply =
        "I have processed your request. Please let me know how you would like to proceed.";
    }

    // Stream reply text in clean chunks for G1
    const chunkSize = 48;
    for (let i = 0; i < finalReply.length; i += chunkSize) {
      options.onEvent?.({
        type: "delta",
        text: finalReply.slice(i, i + chunkSize),
      });
    }

    const updatedAt = new Date();
    const nextMessages = [
      ...conversation.messages,
      { role: "user" as const, content: userMessageText, created_at: now },
      {
        role: "assistant" as const,
        content: finalReply,
        created_at: updatedAt,
      },
    ].slice(-40);

    await conversationsCollection(database).updateOne(
      { _id: conversation._id, user_id: auth.userId },
      {
        $set: {
          messages: nextMessages,
          pending_confirmation: pendingConfirmation,
          updated_at: updatedAt,
        },
      }
    );

    const serializedPending = serializePendingConfirmation(pendingConfirmation);
    options.onEvent?.({
      type: "done",
      conversation_id: conversation._id,
      reply: finalReply,
      traces,
      usage: totalUsage,
      pending_confirmation: serializedPending,
    });

    return {
      conversation_id: conversation._id,
      reply: finalReply,
      traces,
      usage: totalUsage,
      pending_confirmation: serializedPending,
    };
  } finally {
    if (shouldCloseRunner) {
      await runner.close();
    }
  }
}
