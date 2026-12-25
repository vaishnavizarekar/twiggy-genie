import { NextResponse } from "next/server";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import type { Allergen, VegType } from "@/lib/constants";
import { getMenu } from "@/lib/services/commerce";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);
    const { id } = await context.params;
    const sp = new URL(request.url).searchParams;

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

    const result = await getMenu(auth, {
      restaurant_id: id,
      query: sp.get("query") || undefined,
      veg_type: (sp.get("veg_type") as VegType) || undefined,
      jain_only: sp.get("jain_only") === "true" ? true : undefined,
      exclude_allergens: excludeAllergens,
      max_price: num("max_price"),
      min_spice: num("min_spice"),
      max_spice: num("max_spice"),
      max_prep_minutes: num("max_prep_minutes"),
      apply_profile_filters:
        sp.get("apply_profile_filters") === "false" ? false : true,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
