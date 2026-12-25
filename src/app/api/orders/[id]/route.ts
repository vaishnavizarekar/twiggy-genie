import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { ORDER_STATUSES } from "@/lib/constants";
import {
  advanceOrderStatus,
  cancelOrder,
  trackOrder,
} from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchOrderSchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
});

const cancelBodySchema = z.object({
  reason: z.string().trim().min(1).max(300).optional(),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const order = await trackOrder(auth, { order_id: id });
    return NextResponse.json(order, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const raw = await request.json().catch(() => ({}));
    const parsed = patchOrderSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_STATUS", message: "Invalid target status." } },
        { status: 400 }
      );
    }
    const order = await advanceOrderStatus(auth, id, parsed.data.status);
    return NextResponse.json(order, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const raw = await request.json().catch(() => ({}));
    const parsed = cancelBodySchema.safeParse(raw);
    const result = await cancelOrder(auth, {
      order_id: id,
      reason: parsed.success ? parsed.data.reason : undefined,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
