import { NextResponse } from "next/server";
import { errorToResponse, signUserToken } from "@/lib/auth";
import { authenticateStandardUser, loginUserSchema } from "@/lib/models/user";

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

    const parsed = loginUserSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_LOGIN",
            message: "Valid email and password are required.",
          },
        },
        { status: 400 }
      );
    }

    const user = await authenticateStandardUser(
      parsed.data.email,
      parsed.data.password
    );
    if (!user) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid email or password.",
          },
        },
        { status: 401 }
      );
    }

    const token = await signUserToken({ userId: user.id, role: user.role });
    return NextResponse.json({ token, user }, { status: 200 });
  } catch (error) {
    return errorToResponse(error);
  }
}
