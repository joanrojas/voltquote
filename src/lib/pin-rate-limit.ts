import { ApiError } from "./errors";

export const PIN_MAX_FAILURES = 5;
export const PIN_WINDOW_MS = 15 * 60 * 1000;
export const PIN_MAX_BUCKETS = 10_000;

interface PinBucket {
  failures: number[];
  lockedUntil: number | null;
}

const buckets = new Map<string, PinBucket>();

/**
 * Shared supervisor PIN is tenant-wide. Always lock by distributor_id so a
 * fresh demo:<uuid> login or a rotated client IP cannot reset the bucket.
 * A trusted edge IP bucket is recorded alongside, never instead.
 */
export function pinAttemptKey(distributorId: string, _clientIp?: string | null): string {
  return distributorId;
}

export function pinAttemptKeys(distributorId: string, clientIp?: string | null): string[] {
  const keys = [distributorId];
  const ip = typeof clientIp === "string" ? clientIp.trim() : "";
  if (ip) keys.push(`${distributorId}::ip:${ip}`);
  return keys;
}

/** Trust only platform-set edge headers. Ignore spoofable X-Forwarded-For. */
export function clientIpFromHeaders(headers: Headers): string | null {
  const vercel = headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  const realIp = headers.get("x-real-ip")?.trim();
  return vercel || realIp || null;
}

export function assertPinAttemptsAllowed(keys: string[], now = Date.now()): void {
  for (const key of keys) assertPinAttemptAllowed(key, now);
}

export function recordPinFailures(keys: string[], now = Date.now()): void {
  for (const key of keys) recordPinFailure(key, now);
}

export function recordPinSuccesses(keys: string[]): void {
  for (const key of keys) recordPinSuccess(key);
}

function prune(bucket: PinBucket, now: number): void {
  bucket.failures = bucket.failures.filter((ts) => now - ts < PIN_WINDOW_MS);
  if (bucket.lockedUntil !== null && bucket.lockedUntil <= now) {
    bucket.lockedUntil = null;
  }
}

function bucketIsIdle(bucket: PinBucket): boolean {
  return bucket.failures.length === 0 && bucket.lockedUntil === null;
}

function evictExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    prune(bucket, now);
    if (bucketIsIdle(bucket)) buckets.delete(key);
  }
  if (buckets.size <= PIN_MAX_BUCKETS) return;
  const overflow = buckets.size - PIN_MAX_BUCKETS;
  let removed = 0;
  for (const key of buckets.keys()) {
    buckets.delete(key);
    removed += 1;
    if (removed >= overflow) break;
  }
}

function getBucket(key: string, now: number): PinBucket {
  evictExpired(now);
  const existing = buckets.get(key);
  if (existing) return existing;
  const created: PinBucket = { failures: [], lockedUntil: null };
  buckets.set(key, created);
  return created;
}

export function retryAfterSeconds(lockedUntil: number, now: number): number {
  return Math.max(1, Math.ceil((lockedUntil - now) / 1000));
}

export function assertPinAttemptAllowed(key: string, now = Date.now()): void {
  const bucket = getBucket(key, now);
  prune(bucket, now);
  if (bucket.lockedUntil !== null && bucket.lockedUntil > now) {
    const retryAfter = retryAfterSeconds(bucket.lockedUntil, now);
    throw new ApiError(
      429,
      "PIN_RATE_LIMITED",
      "Demasiados intentos de PIN. Intenta de nuevo más tarde.",
      { retry_after_seconds: retryAfter, max_failures: PIN_MAX_FAILURES },
      { "Retry-After": String(retryAfter) },
    );
  }
}

export function recordPinFailure(key: string, now = Date.now()): void {
  const bucket = getBucket(key, now);
  prune(bucket, now);
  bucket.failures.push(now);
  if (bucket.failures.length >= PIN_MAX_FAILURES) {
    bucket.lockedUntil = now + PIN_WINDOW_MS;
  }
}

export function recordPinSuccess(key: string): void {
  buckets.delete(key);
}

export function resetPinRateLimit(): void {
  buckets.clear();
}

export function pinFailureCount(key: string, now = Date.now()): number {
  const bucket = buckets.get(key);
  if (!bucket) return 0;
  prune(bucket, now);
  return bucket.failures.length;
}

export function pinBucketCount(): number {
  return buckets.size;
}
