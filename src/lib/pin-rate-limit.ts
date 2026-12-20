import { ApiError } from "./errors";

export const PIN_MAX_FAILURES = 5;
export const PIN_WINDOW_MS = 15 * 60 * 1000;

interface PinBucket {
  failures: number[];
  lockedUntil: number | null;
}

const buckets = new Map<string, PinBucket>();

export function pinAttemptKey(actorId: string, rfqId: string): string {
  return `${actorId}::${rfqId}`;
}

function prune(bucket: PinBucket, now: number): void {
  bucket.failures = bucket.failures.filter((ts) => now - ts < PIN_WINDOW_MS);
  if (bucket.lockedUntil !== null && bucket.lockedUntil <= now) {
    bucket.lockedUntil = null;
  }
}

function getBucket(key: string): PinBucket {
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
  const bucket = getBucket(key);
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
  const bucket = getBucket(key);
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
