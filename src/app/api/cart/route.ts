import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { addToCartInputSchema } from "@/lib/models/commerce";
import {
  addToCart,
  clearCart,
  updateCartItemQuantity,
  viewCart,
} from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchCartSchema = z.object({
  dish_id: z.string().regex(/^D\d{4}$/),
  quantity: z.number().int().min(0).max(50),
});

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const cart = await viewCart(auth);
    return NextResponse.json(cart, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const raw = await request.json().catch(() => null);
    const parsed = addToCartInputSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_CART_REQUEST", message: "Invalid add_to_cart payload." } },
        { status: 400 }
      );
    }
    const result = await addToCart(auth, parsed.data);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function PATCH(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const raw = await request.json().catch(() => null);
    const parsed = patchCartSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: { code: "INVALID_CART_UPDATE", message: "Valid dish_id and integer quantity (0..50) are required." } },
        { status: 400 }
      );
    }
    const cart = await updateCartItemQuantity(
      auth,
      parsed.data.dish_id,
      parsed.data.quantity
    );
    return NextResponse.json(cart, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const cart = await clearCart(auth);
    return NextResponse.json(cart, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
