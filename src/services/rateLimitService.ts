import { prisma } from '../lib/prisma';

export interface RateLimitConsumeResult {
  allowed: boolean;
  count: number;
  remaining: number;
  retryAfterSeconds: number;
}

interface MemoryBucket {
  count: number;
  resetAtMs: number;
}

const MAX_MEMORY_BUCKETS = 10_000;
const memoryFallbackBuckets = new Map<string, MemoryBucket>();

const pruneMemoryBuckets = (now = Date.now()) => {
  for (const [key, bucket] of memoryFallbackBuckets) {
    if (bucket.resetAtMs <= now) {
      memoryFallbackBuckets.delete(key);
    }
  }
  while (memoryFallbackBuckets.size >= MAX_MEMORY_BUCKETS) {
    const oldestKey = memoryFallbackBuckets.keys().next().value;
    if (!oldestKey) break;
    memoryFallbackBuckets.delete(oldestKey);
  }
};

const consumeMemoryRateLimit = (key: string, limit: number, windowMs: number): RateLimitConsumeResult => {
  const now = Date.now();
  const existing = memoryFallbackBuckets.get(key);
  let bucket: MemoryBucket;

  if (!existing || existing.resetAtMs <= now) {
    if (memoryFallbackBuckets.size >= MAX_MEMORY_BUCKETS) {
      pruneMemoryBuckets(now);
    }
    bucket = { count: 1, resetAtMs: now + windowMs };
    memoryFallbackBuckets.set(key, bucket);
  } else {
    existing.count += 1;
    bucket = existing;
  }

  const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000));
  return {
    allowed: bucket.count <= limit,
    count: bucket.count,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds,
  };
};

export const resetInMemoryRateLimits = () => {
  memoryFallbackBuckets.clear();
};

/**
 * Atomically consumes one unit from a PostgreSQL-backed fixed-window rate-limit bucket.
 * Falls back to a bounded in-memory bucket if the database table is unavailable.
 */
export const consumeRateLimit = async (
  key: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitConsumeResult> => {
  const now = Date.now();
  const nextResetAt = new Date(now + windowMs);

  try {
    const rows = await prisma.$queryRaw<Array<{ count: number; resetAt: Date }>>`
      INSERT INTO "AuthRateLimit" ("key", "count", "resetAt", "updatedAt")
      VALUES (${key}, 1, ${nextResetAt}, NOW())
      ON CONFLICT ("key") DO UPDATE
      SET
        "count" = CASE
          WHEN "AuthRateLimit"."resetAt" <= NOW() THEN 1
          ELSE "AuthRateLimit"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "AuthRateLimit"."resetAt" <= NOW() THEN ${nextResetAt}
          ELSE "AuthRateLimit"."resetAt"
        END,
        "updatedAt" = NOW()
      RETURNING "count", "resetAt"
    `;

    const row = rows[0];
    if (!row) {
      return consumeMemoryRateLimit(key, limit, windowMs);
    }

    const count = Number(row.count);
    const resetAtMs = new Date(row.resetAt).getTime();
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - Date.now()) / 1000));

    return {
      allowed: count <= limit,
      count,
      remaining: Math.max(0, limit - count),
      retryAfterSeconds,
    };
  } catch (error) {
    console.warn('Database rate limit check failed, using in-memory fallback:', error instanceof Error ? error.message : error);
    return consumeMemoryRateLimit(key, limit, windowMs);
  }
};

export const pruneExpiredRateLimits = async (): Promise<void> => {
  try {
    await prisma.authRateLimit.deleteMany({
      where: { resetAt: { lt: new Date() } },
    });
  } catch (error) {
    console.error('Failed to prune expired rate limits:', error);
  }
};
