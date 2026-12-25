import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextResponse } from "next/server";
import { authenticateRequest, errorToResponse } from "@/lib/auth";
import { createTwiggyMcpServer } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/mcp
 *
 * Stateless MCP Streamable HTTP endpoint (Vercel serverless compatible).
 * Every request is authenticated via bearer token before invoking any MCP tool.
 */
export async function POST(request: Request): Promise<Response> {
  let server: ReturnType<typeof createTwiggyMcpServer> | undefined;
  let transport: WebStandardStreamableHTTPServerTransport | undefined;

  try {
    const auth = await authenticateRequest(request);

    server = createTwiggyMcpServer(auth);
    transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (error) {
    return errorToResponse(error);
  } finally {
    await transport?.close().catch(() => undefined);
    await server?.close().catch(() => undefined);
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    await authenticateRequest(request);
    return NextResponse.json(
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Stateless MCP server accepts POST requests only.",
        },
      },
      { status: 405, headers: { Allow: "POST" } }
    );
  } catch (error) {
    return errorToResponse(error);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    await authenticateRequest(request);
    return NextResponse.json(
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Stateless MCP server has no persistent sessions to delete.",
        },
      },
      { status: 405, headers: { Allow: "POST" } }
    );
  } catch (error) {
    return errorToResponse(error);
  }
}
