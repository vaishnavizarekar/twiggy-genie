import { Db, MongoClient, MongoClientOptions } from "mongodb";
import { getMongoEnv } from "./env";

/**
 * Serverless-safe MongoDB connection options.
 * Keeping maxPoolSize small avoids exhausting Atlas connections across Vercel
 * lambda instances and Next.js hot reloads.
 */
export const MONGO_CLIENT_OPTIONS: MongoClientOptions = {
  maxPoolSize: 10,
  minPoolSize: 0,
  serverSelectionTimeoutMS: 5000,
  connectTimeoutMS: 10000,
};

interface MongoGlobalCache {
  clientPromise?: Promise<MongoClient>;
  uri?: string;
}

const globalForMongo = globalThis as typeof globalThis & {
  __twiggyMongoCache?: MongoGlobalCache;
};

function getCache(): MongoGlobalCache {
  if (!globalForMongo.__twiggyMongoCache) {
    globalForMongo.__twiggyMongoCache = {};
  }
  return globalForMongo.__twiggyMongoCache;
}

/**
 * Returns a shared MongoClient promise, reusing existing connections across
 * warm serverless invocations and Next.js dev hot reloads.
 */
export async function getMongoClient(): Promise<MongoClient> {
  const { MONGODB_URI } = getMongoEnv();
  const cache = getCache();

  if (cache.clientPromise && cache.uri === MONGODB_URI) {
    return cache.clientPromise;
  }

  const client = new MongoClient(MONGODB_URI, MONGO_CLIENT_OPTIONS);
  const promise = client.connect().catch((error: unknown) => {
    // Clear cached rejected promise so subsequent requests can retry cleanly
    if (cache.clientPromise === promise) {
      cache.clientPromise = undefined;
      cache.uri = undefined;
    }
    throw error;
  });

  cache.clientPromise = promise;
  cache.uri = MONGODB_URI;

  return promise;
}

/** Returns the configured MongoDB database handle. */
export async function getDb(dbNameOverride?: string): Promise<Db> {
  const { MONGODB_DB_NAME } = getMongoEnv();
  const client = await getMongoClient();
  return client.db(dbNameOverride ?? MONGODB_DB_NAME);
}

/** Sends a lightweight ping command to confirm connectivity. */
export async function pingDatabase(): Promise<boolean> {
  const db = await getDb();
  const result = await db.command({ ping: 1 });
  return result.ok === 1;
}

/** Closes the cached client cleanly (for CLI scripts and test teardown). */
export async function closeMongoClient(): Promise<void> {
  const cache = getCache();
  if (!cache.clientPromise) {
    return;
  }
  const client = await cache.clientPromise;
  cache.clientPromise = undefined;
  cache.uri = undefined;
  await client.close();
}
