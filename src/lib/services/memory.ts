import type { Db } from "mongodb";
import type { AuthContext } from "../auth";
import { usersCollection } from "../collections";
import { CUISINES, type Cuisine } from "../constants";
import { getDb } from "../mongodb";

export interface UserPreferences {
  preferred_cuisines: Cuisine[];
  preferred_spice: "mild" | "medium" | "spicy" | null;
  notes: string[];
}

const EMPTY_PREFERENCES: UserPreferences = {
  preferred_cuisines: [],
  preferred_spice: null,
  notes: [],
};

/**
 * Reads soft preference memory strictly for the authenticated user.
 * Preference memory is advisory ONLY and NEVER overrides hard diet/allergen rules.
 */
export async function getUserPreferences(
  auth: AuthContext,
  db?: Db
): Promise<UserPreferences> {
  const database = db ?? (await getDb());
  const user = await usersCollection(database).findOne(
    { _id: auth.userId },
    { projection: { preferences: 1 } }
  );

  const raw = user?.preferences as Partial<UserPreferences> | undefined;
  if (!raw || typeof raw !== "object") {
    return { ...EMPTY_PREFERENCES, preferred_cuisines: [], notes: [] };
  }

  const validCuisines = Array.isArray(raw.preferred_cuisines)
    ? raw.preferred_cuisines.filter((c): c is Cuisine =>
        (CUISINES as readonly string[]).includes(String(c))
      )
    : [];

  const validSpice =
    raw.preferred_spice === "mild" ||
    raw.preferred_spice === "medium" ||
    raw.preferred_spice === "spicy"
      ? raw.preferred_spice
      : null;

  const validNotes = Array.isArray(raw.notes)
    ? raw.notes
        .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
        .slice(-5)
    : [];

  return {
    preferred_cuisines: Array.from(new Set(validCuisines)).slice(0, 5),
    preferred_spice: validSpice,
    notes: validNotes,
  };
}

/**
 * Extracts durable soft preferences from a user message (never diet or allergens,
 * which are strictly controlled by user.profile).
 */
export function extractSoftPreferencesFromMessage(
  message: string
): Partial<UserPreferences> {
  const lower = message.toLowerCase();
  const matchedCuisines: Cuisine[] = [];

  for (const cuisine of CUISINES) {
    if (lower.includes(cuisine.toLowerCase())) {
      matchedCuisines.push(cuisine);
    }
  }

  let preferred_spice: UserPreferences["preferred_spice"] | undefined;
  if (/\b(extra spicy|very spicy|spicy food|love spicy|like it spicy)\b/i.test(lower)) {
    preferred_spice = "spicy";
  } else if (/\b(mild|not spicy|less spicy|light)\b/i.test(lower)) {
    preferred_spice = "mild";
  } else if (/\bmedium spice\b/i.test(lower)) {
    preferred_spice = "medium";
  }

  return {
    ...(matchedCuisines.length > 0 ? { preferred_cuisines: matchedCuisines } : {}),
    ...(preferred_spice !== undefined ? { preferred_spice } : {}),
  };
}

/**
 * Persists soft preferences strictly onto the authenticated user's document.
 * Never modifies `profile.diet` or `profile.allergens`.
 */
export async function mergeUserPreferences(
  auth: AuthContext,
  updates: Partial<UserPreferences>,
  db?: Db
): Promise<UserPreferences> {
  const database = db ?? (await getDb());
  const current = await getUserPreferences(auth, database);

  const next: UserPreferences = {
    preferred_cuisines: Array.from(
      new Set([
        ...current.preferred_cuisines,
        ...(updates.preferred_cuisines ?? []),
      ])
    )
      .filter((c): c is Cuisine =>
        (CUISINES as readonly string[]).includes(c)
      )
      .slice(-5),
    preferred_spice:
      updates.preferred_spice !== undefined
        ? updates.preferred_spice
        : current.preferred_spice,
    notes: Array.from(new Set([...current.notes, ...(updates.notes ?? [])]))
      .map((n) => n.trim().slice(0, 120))
      .filter((n) => n.length > 0)
      .slice(-5),
  };

  await usersCollection(database).updateOne(
    { _id: auth.userId },
    {
      $set: {
        preferences: next as unknown as Record<string, unknown>,
        updated_at: new Date(),
      },
    }
  );

  return next;
}
