import { NextResponse } from "next/server";
import { errorToResponse, signUserToken } from "@/lib/auth";
import { registerStandardUser, registerUserSchema } from "@/lib/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  try {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { error: { code: "INVALID_JSON", message: "Invalid JSON body." } },
        { status: 400 }
      );
    }

    const parsed = registerUserSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_REGISTRATION",
            message: "Invalid registration details.",
            details: parsed.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
        },
        { status: 400 }
      );
    }

    const user = await registerStandardUser(parsed.data);
    if (!user) {
      return NextResponse.json(
        {
          error: {
            code: "EMAIL_ALREADY_EXISTS",
            message: "An account with this email already exists.",
          },
        },
        { status: 409 }
      );
    }

    const token = await signUserToken({ userId: user.id, role: user.role });
    return NextResponse.json({ token, user }, { status: 201 });
  } catch (error) {
    return errorToResponse(error);
  }
}
