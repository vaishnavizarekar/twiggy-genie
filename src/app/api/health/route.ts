import { NextResponse } from "next/server";
import { pingDatabase } from "@/lib/mongodb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health
 * Checks MongoDB connectivity without exposing secrets or connection strings.
 */
export async function GET(): Promise<NextResponse> {
  try {
    const ok = await pingDatabase();
    return NextResponse.json(
      { status: ok ? "ok" : "degraded", database: ok ? "connected" : "error" },
      { status: ok ? 200 : 503 }
    );
  } catch {
    return NextResponse.json(
      { status: "error", database: "disconnected" },
      { status: 503 }
    );
  }
}
