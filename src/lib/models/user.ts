import crypto from "node:crypto";
import type { Db, Filter } from "mongodb";
import { z } from "zod";
import { usersCollection } from "../collections";
import {
  ALLERGENS,
  CITIES,
  DIETS,
  type Allergen,
  type City,
  type Diet,
  type UserRole,
} from "../constants";
import { getDb } from "../mongodb";

export interface Address {
  text: string;
  lat: number;
  lng: number;
}

export interface UserProfile {
  diet: Diet;
  allergens: Allergen[];
  city: City;
  budget: number | null;
}

export interface UserDocument {
  _id: string;
  email: string | null;
  password_hash: string | null;
  role: UserRole;
  profile: UserProfile;
  default_address: Address | null;
  /** Reserved for G2 user preference memory (soft ranking only, never overrides safety). */
  preferences?: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

/** Safe representation returned to API callers and agents (never includes password_hash). */
export interface PublicUser {
  id: string;
  email: string | null;
  role: UserRole;
  profile: UserProfile;
  default_address: Address | null;
  created_at: Date;
  updated_at: Date;
}

export const addressSchema = z.object({
  text: z.string().trim().min(1).max(200),
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
});

/**
 * Profile schema supporting all four required diet values:
 * veg, jain, eggetarian, nonveg.
 */
export const userProfileSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z
    .array(z.enum(ALLERGENS))
    .max(20, "Too many allergens supplied.")
    .default([])
    .transform((items) => Array.from(new Set(items))),
  city: z.enum(CITIES),
  budget: z.number().finite().positive().nullable().optional(),
});

/**
 * Exact competition contract for POST /api/eval/token:
 * {"profile":{"diet":"veg"|"jain"|"eggetarian"|"nonveg","allergens":[...],"city":"...","budget":500}}
 * No extra mandatory undocumented fields are required.
 */
export const evalTokenRequestSchema = z.object({
  profile: userProfileSchema,
});

export type EvalTokenRequest = z.infer<typeof evalTokenRequestSchema>;

export function toPublicUser(doc: UserDocument): PublicUser {
  return {
    id: doc._id,
    email: doc.email,
    role: doc.role,
    profile: {
      diet: doc.profile.diet,
      allergens: [...doc.profile.allergens],
      city: doc.profile.city,
      budget: doc.profile.budget,
    },
    default_address: doc.default_address ? { ...doc.default_address } : null,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
  };
}

/** Builds a new isolated eval UserDocument (pure helper, easy to test without DB). */
export function buildEvalUserDocument(
  profileInput: z.infer<typeof userProfileSchema>,
  now: Date = new Date()
): UserDocument {
  return {
    _id: `usr_${crypto.randomUUID()}`,
    email: null,
    password_hash: null,
    role: "eval",
    profile: {
      diet: profileInput.diet,
      allergens: [...profileInput.allergens],
      city: profileInput.city,
      budget: profileInput.budget ?? null,
    },
    default_address: null,
    created_at: now,
    updated_at: now,
  };
}

/** Inserts a fresh isolated user for POST /api/eval/token. */
export async function createEvalUser(
  profileInput: z.infer<typeof userProfileSchema>,
  db?: Db
): Promise<PublicUser> {
  const database = db ?? (await getDb());
  const doc = buildEvalUserDocument(profileInput);
  await usersCollection(database).insertOne(doc);
  return toPublicUser(doc);
}

/** Fetches a user strictly by authenticated user ID (never returns password_hash). */
export async function getPublicUserById(
  userId: string,
  db?: Db
): Promise<PublicUser | null> {
  const database = db ?? (await getDb());
  const doc = await usersCollection(database).findOne({ _id: userId });
  return doc ? toPublicUser(doc) : null;
}

/** Enforces that a MongoDB query is always scoped to the authenticated user_id. */
export function userScopedFilter<T extends { user_id: string }>(
  authUserId: string,
  extra: Filter<T> = {}
): Filter<T> {
  return {
    ...extra,
    user_id: authUserId,
  } as Filter<T>;
}

/** Pure ownership predicate used by authorization checks and unit tests. */
export function isUserOwnedResource(
  authUserId: string,
  resourceUserId: string
): boolean {
  return authUserId.length > 0 && authUserId === resourceUserId;
}

// ---------------------------------------------------------------------------
// Standard UI User Registration, Login & Profile Update Helpers
// ---------------------------------------------------------------------------

export const registerUserSchema = z.object({
  email: z.string().trim().toLowerCase().email("Valid email is required."),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password is too long."),
  profile: userProfileSchema,
  default_address: addressSchema.nullable().optional(),
});

export const loginUserSchema = z.object({
  email: z.string().trim().toLowerCase().email("Valid email is required."),
  password: z.string().min(1, "Password is required.").max(128),
});

export const updateProfileSchema = z.object({
  profile: userProfileSchema.partial().optional(),
  default_address: addressSchema.nullable().optional(),
});

/** Hashes a password with Node's built-in scrypt and a random 16-byte salt. */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

/** Verifies a password against a stored `salt:hash` string using timingSafeEqual. */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return false;
  }
  const [salt, hexHash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

/** Registers a standard UI user (returns null if email already exists). */
export async function registerStandardUser(
  input: z.infer<typeof registerUserSchema>,
  db?: Db
): Promise<PublicUser | null> {
  const database = db ?? (await getDb());
  const existing = await usersCollection(database).findOne({
    email: input.email,
  });
  if (existing) {
    return null;
  }

  const now = new Date();
  const doc: UserDocument = {
    _id: `usr_${crypto.randomUUID()}`,
    email: input.email,
    password_hash: hashPassword(input.password),
    role: "user",
    profile: {
      diet: input.profile.diet,
      allergens: [...input.profile.allergens],
      city: input.profile.city,
      budget: input.profile.budget ?? null,
    },
    default_address: input.default_address ?? null,
    created_at: now,
    updated_at: now,
  };

  await usersCollection(database).insertOne(doc);
  return toPublicUser(doc);
}

/** Authenticates a standard UI user by email and password. */
export async function authenticateStandardUser(
  email: string,
  password: string,
  db?: Db
): Promise<PublicUser | null> {
  const database = db ?? (await getDb());
  const doc = await usersCollection(database).findOne({
    email: email.trim().toLowerCase(),
  });
  if (!doc || !doc.password_hash) {
    return null;
  }
  if (!verifyPassword(password, doc.password_hash)) {
    return null;
  }
  return toPublicUser(doc);
}

/** Updates the authenticated user's profile and/or default address. */
export async function updateUserProfile(
  userId: string,
  updates: z.infer<typeof updateProfileSchema>,
  db?: Db
): Promise<PublicUser | null> {
  const database = db ?? (await getDb());
  const existing = await usersCollection(database).findOne({ _id: userId });
  if (!existing) {
    return null;
  }

  const nextProfile: UserProfile = {
    diet: updates.profile?.diet ?? existing.profile.diet,
    allergens: updates.profile?.allergens
      ? [...updates.profile.allergens]
      : [...existing.profile.allergens],
    city: updates.profile?.city ?? existing.profile.city,
    budget:
      updates.profile?.budget !== undefined
        ? updates.profile.budget
        : existing.profile.budget,
  };

  const nextAddress =
    updates.default_address !== undefined
      ? updates.default_address
      : existing.default_address;

  const now = new Date();
  await usersCollection(database).updateOne(
    { _id: userId },
    {
      $set: {
        profile: nextProfile,
        default_address: nextAddress,
        updated_at: now,
      },
    }
  );

  return toPublicUser({
    ...existing,
    profile: nextProfile,
    default_address: nextAddress,
    updated_at: now,
  });
}
