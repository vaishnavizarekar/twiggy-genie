import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { CUISINES } from "@/lib/constants";
import { getPublicUserById, updateProfileSchema, updateUserProfile } from "@/lib/models/user";
import { getUserPreferences, mergeUserPreferences } from "@/lib/services/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const patchProfileRequestSchema = updateProfileSchema.extend({
  preferences: z
    .object({
      preferred_cuisines: z.array(z.enum(CUISINES)).max(5).optional(),
      preferred_spice: z.enum(["mild", "medium", "spicy"]).nullable().optional(),
      clear_notes: z.boolean().optional(),
    })
    .optional(),
});

/**
 * GET /api/profile
 * Returns the authenticated user's profile and G2 preference memory.
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request, {
      verifyUserExists: false,
    });
    const user = await getPublicUserById(auth.userId);

    if (!user) {
      return NextResponse.json(
        {
          error: {
            code: "USER_NOT_FOUND",
            message: "Authenticated user does not exist.",
          },
        },
        { status: 401 }
      );
    }

    const preferences = await getUserPreferences(auth);
    return NextResponse.json({ user, preferences }, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}

/**
 * PATCH /api/profile
 * Updates the authenticated user's profile, default_address, and/or G2 preferences.
 */
export async function PATCH(request: Request): Promise<NextResponse> {
  try {
    const auth = await authenticateRequest(request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: { code: "INVALID_JSON", message: "Invalid JSON body." } },
        { status: 400 }
      );
    }

    const parsed = patchProfileRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_PROFILE_UPDATE",
            message: "Invalid profile update payload.",
            details: parsed.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
        },
        { status: 400 }
      );
    }

    const updatedUser = await updateUserProfile(auth.userId, {
      profile: parsed.data.profile,
      default_address: parsed.data.default_address,
    });
    if (!updatedUser) {
      return NextResponse.json(
        { error: { code: "USER_NOT_FOUND", message: "User not found." } },
        { status: 401 }
      );
    }

    let preferences = await getUserPreferences(auth);
    if (parsed.data.preferences) {
      preferences = await mergeUserPreferences(auth, {
        preferred_cuisines: parsed.data.preferences.preferred_cuisines,
        preferred_spice: parsed.data.preferences.preferred_spice,
      });
    }

    return NextResponse.json(
      { user: updatedUser, preferences },
      { status: 200 }
    );
  } catch (error) {
    return errorToResponse(error);
  }
}
