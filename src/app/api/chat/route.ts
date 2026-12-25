import { NextResponse } from "next/server";
import { GeminiServiceError, runAgentTurn } from "@/lib/agent/orchestrator";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { isCommerceError } from "@/lib/errors";
import { chatRequestSchema, type ChatStreamEvent } from "@/lib/models/chat";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toSafeChatError(error: unknown): {
  status: number;
  code: string;
  message: string;
} {
  if (error instanceof GeminiServiceError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
    };
  }
  if (isCommerceError(error)) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
    };
  }
  return {
    status: 500,
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred while processing your message.",
  };
}

/**
 * POST /api/chat
 *
 * Authenticated multi-turn Gemini AI agent endpoint.
 * Supports Server-Sent Events (SSE) streaming when `stream: true` or
 * `Accept: text/event-stream`, and standard JSON otherwise.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const auth = await authenticateRequest(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        { status: 400 }
      );
    }

    const parsed = chatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_CHAT_REQUEST",
            message: "Invalid chat request payload.",
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          },
        },
        { status: 400 }
      );
    }

    const wantsStream =
      parsed.data.stream === true ||
      (request.headers.get("accept") ?? "").includes("text/event-stream");

    if (!wantsStream) {
      try {
        const result = await runAgentTurn(auth, {
          conversationId: parsed.data.conversation_id,
          message: parsed.data.message,
        });
        return NextResponse.json(result, { status: 200 });
      } catch (error) {
        const safe = toSafeChatError(error);
        if (safe.status === 500) {
          console.error("Unhandled /api/chat error:", error);
        }
        return NextResponse.json(
          { error: { code: safe.code, message: safe.message } },
          { status: safe.status }
        );
      }
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: ChatStreamEvent) => {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
          );
        };

        try {
          await runAgentTurn(auth, {
            conversationId: parsed.data.conversation_id,
            message: parsed.data.message,
            onEvent: emit,
          });
        } catch (error) {
          const safe = toSafeChatError(error);
          if (safe.status === 500) {
            console.error("Unhandled streaming /api/chat error:", error);
          }
          emit({ type: "error", code: safe.code, message: safe.message });
        } finally {
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    return errorToResponse(error);
  }
}
