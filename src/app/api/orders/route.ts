import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import {
  placeOrderInputSchema,
  previewOrderInputSchema,
} from "@/lib/models/commerce";
import {
  listUserOrders,
  placeOrder,
  previewOrder,
} from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postOrderSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("preview"),
    ...previewOrderInputSchema.shape,
  }),
  z.object({
    action: z.literal("place"),
    ...placeOrderInputSchema.shape,
  }),
]);

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const orders = await listUserOrders(auth);
    return NextResponse.json({ orders }, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const raw = await request.json().catch(() => null);
    const parsed = postOrderSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_ORDER_REQUEST",
            message: "Invalid order action payload.",
          },
        },
        { status: 400 }
      );
    }

    if (parsed.data.action === "preview") {
      const preview = await previewOrder(auth, {
        delivery_address: parsed.data.delivery_address,
        acknowledge_high_value: parsed.data.acknowledge_high_value,
      });
      return NextResponse.json(preview, { status: 200 });
    }

    const order = await placeOrder(auth, {
      confirmation_id: parsed.data.confirmation_id,
      confirm_high_value: parsed.data.confirm_high_value,
    });
    return NextResponse.json(order, { status: 201 });
  } catch (error) {
    return errorToResponse(error);
  }
}
