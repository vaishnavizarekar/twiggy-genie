import { Type, type FunctionDeclaration } from "@google/genai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Db } from "mongodb";
import type { AuthContext } from "../auth";
import { ALLERGENS, CITIES, DIETS, VEG_TYPES } from "../constants";
import { createTwiggyMcpServer } from "../mcp/server";

/**
 * Exact 8 MCP tool declarations exposed to Gemini.
 * Notice `user_id` is NEVER a tool parameter — it is always bound via auth.
 */
export const GEMINI_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "search_restaurants",
    description:
      "Search open restaurants by city, cuisine, dish/keyword query, rating, price band, spice level (0-5), prep time, and user-safe diet/allergen filters.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        city: { type: Type.STRING, enum: [...CITIES] },
        cuisine: { type: Type.STRING },
        query: { type: Type.STRING },
        only_open: { type: Type.BOOLEAN },
        max_price_band: { type: Type.INTEGER },
        min_rating: { type: Type.NUMBER },
        max_prep_minutes: { type: Type.INTEGER },
        max_price: { type: Type.INTEGER },
        min_spice: { type: Type.INTEGER },
        max_spice: { type: Type.INTEGER },
        diet: { type: Type.STRING, enum: [...DIETS] },
        exclude_allergens: {
          type: Type.ARRAY,
          items: { type: Type.STRING, enum: [...ALLERGENS] },
        },
        limit: { type: Type.INTEGER },
      },
    },
  },
  {
    name: "get_menu",
    description:
      "Get the menu for an exact restaurant_id (e.g. R001), automatically filtered for the user's diet and allergens.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        restaurant_id: { type: Type.STRING },
        query: { type: Type.STRING },
        veg_type: { type: Type.STRING, enum: [...VEG_TYPES] },
        jain_only: { type: Type.BOOLEAN },
        exclude_allergens: {
          type: Type.ARRAY,
          items: { type: Type.STRING, enum: [...ALLERGENS] },
        },
        max_price: { type: Type.INTEGER },
        min_spice: { type: Type.INTEGER },
        max_spice: { type: Type.INTEGER },
        max_prep_minutes: { type: Type.INTEGER },
      },
      required: ["restaurant_id"],
    },
  },
  {
    name: "add_to_cart",
    description:
      "Add a dish to the user's cart by exact dish_id (e.g. D0001) and quantity.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        dish_id: { type: Type.STRING },
        quantity: { type: Type.INTEGER },
        replace_cart_if_different_restaurant: { type: Type.BOOLEAN },
      },
      required: ["dish_id"],
    },
  },
  {
    name: "view_cart",
    description:
      "View the user's current cart, subtotal in INR, ETA estimate, and warnings.",
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: "preview_order",
    description:
      "Preview the complete cart, total INR, and ETA, and issue a single-use confirmation_id. Must be shown to the user before placing the order.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        acknowledge_high_value: { type: Type.BOOLEAN },
      },
    },
  },
  {
    name: "place_order",
    description:
      "Place an order using a valid confirmation_id from preview_order after explicit user confirmation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirmation_id: { type: Type.STRING },
        confirm_high_value: { type: Type.BOOLEAN },
      },
      required: ["confirmation_id"],
    },
  },
  {
    name: "track_order",
    description: "Track status, items, ETA, and history for an order_id.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        order_id: { type: Type.STRING },
      },
      required: ["order_id"],
    },
  },
  {
    name: "cancel_order",
    description:
      "Cancel an order_id when in PLACED or ACCEPTED status.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        order_id: { type: Type.STRING },
        reason: { type: Type.STRING },
      },
      required: ["order_id"],
    },
  },
];

const ALLOWED_TOOL_NAMES = new Set(GEMINI_TOOL_DECLARATIONS.map((d) => d.name));

export function isAllowedMcpToolName(name: string): boolean {
  return ALLOWED_TOOL_NAMES.has(name);
}

/**
 * Redacts sensitive tokens (like confirmation_id) from G1 tool-call traces.
 */
export function sanitizeTraceArgs(
  args: Record<string, unknown>
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === "confirmation_id" && typeof value === "string") {
      sanitized[key] = value.length > 8 ? `${value.slice(0, 6)}***` : "***";
    } else if (key === "delivery_address" && value && typeof value === "object") {
      sanitized[key] = "[user_address]";
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export interface McpToolExecutionResult {
  ok: boolean;
  data: Record<string, unknown>;
  errorCode?: string;
  summary: string;
}

export interface McpToolRunner {
  execute(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<McpToolExecutionResult>;
  close(): Promise<void>;
}

/**
 * Connects an in-process MCP Client directly to the Phase 3 McpServer so
 * every Gemini tool call goes through official MCP validation and guardrails.
 */
export async function createMcpToolRunner(
  auth: AuthContext,
  db?: Db
): Promise<McpToolRunner> {
  const server = createTwiggyMcpServer(auth, db);
  const client = new Client({
    name: "twiggy-genie-agent",
    version: "1.0.0",
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    async execute(
      toolName: string,
      args: Record<string, unknown>
    ): Promise<McpToolExecutionResult> {
      if (!isAllowedMcpToolName(toolName)) {
        return {
          ok: false,
          errorCode: "UNKNOWN_TOOL",
          data: { error: { code: "UNKNOWN_TOOL", message: `Unknown tool: ${toolName}` } },
          summary: `Blocked unknown tool ${toolName}`,
        };
      }

      const res = await client.callTool({
        name: toolName,
        arguments: args,
      });

      const firstText =
        (res.content as Array<{ type: string; text?: string }> | undefined)?.[0]
          ?.text ?? "{}";

      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(firstText) as Record<string, unknown>;
      } catch {
        parsed = { raw: firstText };
      }

      if (res.isError) {
        const errObj = parsed.error as Record<string, unknown> | undefined;
        const code =
          typeof errObj?.code === "string" ? errObj.code : "TOOL_ERROR";
        const msg =
          typeof errObj?.message === "string"
            ? errObj.message
            : "Tool execution failed.";
        return {
          ok: false,
          errorCode: code,
          data: parsed,
          summary: `${toolName} failed (${code}): ${msg}`,
        };
      }

      return {
        ok: true,
        data: parsed,
        summary: `${toolName} succeeded`,
      };
    },
    async close() {
      await Promise.all([client.close(), server.close()]);
    },
  };
}
