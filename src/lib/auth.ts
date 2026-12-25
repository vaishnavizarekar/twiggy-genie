import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { NextResponse } from "next/server";
import { USER_ROLES, type UserRole } from "./constants";
import { getEnv } from "./env";
import { isCommerceError } from "./errors";
import { getPublicUserById, isUserOwnedResource } from "./models/user";

const JWT_ALGORITHM = "HS256";
const JWT_ISSUER = "twiggy-genie";
const JWT_AUDIENCE = "twiggy-genie-api";
const DEFAULT_TOKEN_EXPIRY = "24h";

export interface AuthContext {
  userId: string;
  role: UserRole;
}

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

function getSecretKey(explicitSecret?: string): Uint8Array {
  const secret = explicitSecret ?? getEnv().AUTH_SECRET;
  if (secret.trim().length < 32) {
    throw new Error(
      "AUTH_SECRET must contain at least 32 non-whitespace characters."
    );
  }
  return new TextEncoder().encode(secret);
}

export interface SignTokenOptions {
  /** Optional explicit secret override (for unit tests). */
  secret?: string;
  /** Optional jose expiration string/timestamp (defaults to AUTH_TOKEN_EXPIRY / "24h"). */
  expiresIn?: string | number;
}

/**
 * Signs an HS256 bearer token bound strictly to a single userId and role.
 * Includes iss, aud, jti, iat, and exp (default 24h via AUTH_TOKEN_EXPIRY) so
 * leaked tokens cannot remain valid indefinitely.
 */
export async function signUserToken(
  payload: AuthContext,
  optionsOrSecret?: SignTokenOptions | string
): Promise<string> {
  const options: SignTokenOptions =
    typeof optionsOrSecret === "string"
      ? { secret: optionsOrSecret }
      : (optionsOrSecret ?? {});

  const key = getSecretKey(options.secret);
  const expiresIn =
    options.expiresIn ??
    (options.secret ? DEFAULT_TOKEN_EXPIRY : getEnv().AUTH_TOKEN_EXPIRY);

  return new SignJWT({ role: payload.role })
    .setProtectedHeader({ alg: JWT_ALGORITHM })
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setSubject(payload.userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key);
}

/**
 * Ensures a JWT segment uses canonical unpadded Base64URL with zeroed trailing
 * padding bits, preventing token-string malleability.
 */
function isCanonicalBase64Url(segment: string): boolean {
  if (segment.length === 0) {
    return false;
  }
  return Buffer.from(segment, "base64url").toString("base64url") === segment;
}

/** Verifies a raw JWT string and returns the authenticated user context. */
export async function verifyBearerToken(
  token: string,
  explicitSecret?: string
): Promise<AuthContext> {
  try {
    const segments = token.split(".");
    if (
      segments.length !== 3 ||
      segments.some((segment) => !isCanonicalBase64Url(segment))
    ) {
      throw new AuthError(401, "INVALID_TOKEN", "Token encoding is invalid.");
    }

    const key = getSecretKey(explicitSecret);
    const { payload } = await jwtVerify(token, key, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    const userId = payload.sub;
    const role = payload.role;

    if (
      typeof userId !== "string" ||
      userId.length === 0 ||
      typeof role !== "string" ||
      !(USER_ROLES as readonly string[]).includes(role)
    ) {
      throw new AuthError(401, "INVALID_TOKEN", "Token claims are invalid.");
    }

    return {
      userId,
      role: role as UserRole,
    };
  } catch (error) {
    if (error instanceof AuthError) {
      throw error;
    }
    throw new AuthError(
      401,
      "INVALID_TOKEN",
      "Invalid, expired, or tampered token."
    );
  }
}

/** Extracts the token from an `Authorization: Bearer <token>` header. */
export function extractBearerToken(authorizationHeader: string | null): string {
  if (!authorizationHeader) {
    throw new AuthError(
      401,
      "AUTH_REQUIRED",
      "Missing Authorization header."
    );
  }

  const parts = authorizationHeader.trim().split(/\s+/);
  const scheme = parts[0];
  const token = parts[1];

  if (
    parts.length !== 2 ||
    !scheme ||
    scheme.toLowerCase() !== "bearer" ||
    !token
  ) {
    throw new AuthError(
      401,
      "INVALID_AUTH_HEADER",
      "Authorization header must use format: Bearer <token>."
    );
  }

  return token;
}

export interface AuthenticateOptions {
  /** Confirm the token's userId still exists in MongoDB (default: true). */
  verifyUserExists?: boolean;
  /** Optional explicit secret override (for unit tests). */
  secret?: string;
}

/**
 * Authenticates an incoming Next.js / Fetch API Request via bearer token.
 * Throws AuthError(401) when missing, invalid, or referencing a nonexistent user.
 */
export async function authenticateRequest(
  request: Request,
  options: AuthenticateOptions = {}
): Promise<AuthContext> {
  const token = extractBearerToken(request.headers.get("authorization"));
  const auth = await verifyBearerToken(token, options.secret);

  if (options.verifyUserExists !== false) {
    const user = await getPublicUserById(auth.userId);
    if (!user) {
      throw new AuthError(
        401,
        "USER_NOT_FOUND",
        "Authenticated user does not exist."
      );
    }
  }

  return auth;
}

/** Enforces that the authenticated user owns the target resource. */
export function assertResourceOwner(
  auth: AuthContext,
  resourceUserId: string
): void {
  if (!isUserOwnedResource(auth.userId, resourceUserId)) {
    throw new AuthError(
      403,
      "FORBIDDEN",
      "You do not have permission to access this resource."
    );
  }
}

/** Converts AuthError, CommerceError, or unexpected errors into a safe JSON NextResponse. */
export function errorToResponse(error: unknown): NextResponse {
  if (error instanceof AuthError) {
    return NextResponse.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status }
    );
  }
  if (isCommerceError(error)) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      { status: error.status }
    );
  }

  console.error("Unhandled API error:", error);
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected server error occurred.",
      },
    },
    { status: 500 }
  );
}
