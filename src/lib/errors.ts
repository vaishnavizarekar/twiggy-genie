/**
 * Structured domain error used across Commerce services, REST routes, and MCP tools.
 */
export class CommerceError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "CommerceError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isCommerceError(error: unknown): error is CommerceError {
  return error instanceof CommerceError;
}
