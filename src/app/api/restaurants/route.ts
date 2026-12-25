import { NextResponse } from "next/server";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import type { Allergen, City, Diet } from "@/lib/constants";
import { searchRestaurants } from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const url = new URL(request.url);
    const sp = url.searchParams;

    const num = (key: string): number | undefined => {
      const v = sp.get(key);
      if (!v) return undefined;
      const parsed = Number(v);
      return Number.isFinite(parsed) ? parsed : undefined;
    };

    const allergensParam = sp.get("exclude_allergens");
    const excludeAllergens = allergensParam
      ? (allergensParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean) as Allergen[])
      : undefined;

    const result = await searchRestaurants(auth, {
      city: (sp.get("city") as City) || undefined,
      cuisine: sp.get("cuisine") || undefined,
      query: sp.get("query") || undefined,
      only_open: sp.get("only_open") === "false" ? false : true,
      max_price_band: num("max_price_band"),
      min_rating: num("min_rating"),
      max_prep_minutes: num("max_prep_minutes"),
      max_price: num("max_price"),
      min_spice: num("min_spice"),
      max_spice: num("max_spice"),
      diet: (sp.get("diet") as Diet) || undefined,
      exclude_allergens: excludeAllergens,
      limit: num("limit") ?? 20,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
