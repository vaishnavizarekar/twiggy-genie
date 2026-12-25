import { NextResponse } from "next/server";
import { errorToResponse, signUserToken } from "@/lib/auth";
import { createEvalUser, evalTokenRequestSchema } from "@/lib/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/eval/token
 *
 * Exact competition contract:
 *   Request:  { "profile": { "diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500 } }
 *   Response: { "token": "..." }
 *
 * Creates a fresh isolated user record in MongoDB and returns a signed bearer
 * token bound to that user. No undocumented secret header or extra request
 * fields are required.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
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

    const parsed = evalTokenRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_PROFILE",
            message: "Invalid evaluation profile payload.",
            details: parsed.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            })),
          },
        },
        { status: 400 }
      );
    }

    const user = await createEvalUser(parsed.data.profile);
    const token = await signUserToken({ userId: user.id, role: user.role });

    // Return exact competition response shape: { "token": "..." }
    return NextResponse.json({ token }, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
