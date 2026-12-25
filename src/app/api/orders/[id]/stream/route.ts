import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { trackOrder } from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

/**
 * GET /api/orders/[id]/stream
 *
 * G3 Live Order Tracking SSE endpoint.
 * Strictly authenticated and scoped to the owning user_id.
 * Reads real MongoDB order state (never fabricates status transitions).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<Response> {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;

    // Verify ownership & existence before opening SSE stream
    const initial = await trackOrder(auth, { order_id: id });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let lastSentUpdatedAt = initial.updated_at;
        let lastSentStatus = initial.status;

        const sendEvent = (eventName: string, payload: unknown) => {
          controller.enqueue(
            encoder.encode(
              `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
            )
          );
        };

        sendEvent("order", initial);

        if (TERMINAL_STATUSES.has(initial.status)) {
          sendEvent("complete", { order_id: id, status: initial.status });
          controller.close();
          return;
        }

        const maxPolls = 40; // ~60s bounded serverless stream; client reconnects if needed
        let polls = 0;

        const timer = setInterval(async () => {
          if (request.signal.aborted) {
            clearInterval(timer);
            controller.close();
            return;
          }

          polls += 1;
          try {
            const latest = await trackOrder(auth, { order_id: id });
            if (
              latest.updated_at !== lastSentUpdatedAt ||
              latest.status !== lastSentStatus
            ) {
              lastSentUpdatedAt = latest.updated_at;
              lastSentStatus = latest.status;
              sendEvent("order", latest);
            }

            if (TERMINAL_STATUSES.has(latest.status) || polls >= maxPolls) {
              sendEvent("complete", { order_id: id, status: latest.status });
              clearInterval(timer);
              controller.close();
            }
          } catch {
            sendEvent("error", {
              code: "STREAM_READ_ERROR",
              message: "Failed to read order update.",
            });
            clearInterval(timer);
            controller.close();
          }
        }, 1500);

        request.signal.addEventListener("abort", () => {
          clearInterval(timer);
          try {
            controller.close();
          } catch {
            // Stream already closed
          }
        });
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
