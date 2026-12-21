import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors";
import type { ViewerActor } from "./viewer-identity";

export const DEMO_SESSION_COOKIE = "vq_demo_session";
export const DEMO_SESSION_MAX_AGE_SECONDS = 4 * 60 * 60;
export const DEMO_LOGIN_MAX_FAILURES = 5;
export const DEMO_LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const DEMO_LOGIN_MAX_BUCKETS = 10_000;
export const DEMO_ACTOR_PREFIX = "demo:";

const COOKIE_VERSION = "v1";

interface DemoLoginBucket {
  failures: number[];
  lockedUntil: number | null;
}

const loginBuckets = new Map<string, DemoLoginBucket>();

export interface DemoSessionPayload {
  actor_id: string;
  exp: number;
}

export function demoAccessCode(): string {
  return process.env.VOLTQUOTE_DEMO_ACCESS_CODE?.trim() ?? "";
}

export function demoSessionSecret(): string {
  return process.env.VOLTQUOTE_SESSION_SECRET?.trim() ?? "";
}

export function isDemoAuthConfigured(): boolean {
  return demoAccessCode().length > 0 && demoSessionSecret().length > 0;
}

export function assertDemoAuthConfigured(): void {
  if (!isDemoAuthConfigured()) {
    throw new ApiError(
      503,
      "DEMO_AUTH_UNCONFIGURED",
      "La demo no está configurada. Pide al administrador que defina el código de acceso.",
    );
  }
}

export function timingSafeEqualUtf8(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function verifyDemoAccessCode(candidate: string): boolean {
  const expected = demoAccessCode();
  if (!expected) return false;
  return timingSafeEqualUtf8(candidate, expected);
}

/** Mint a fresh opaque `demo:<uuid>` for every successful login. Never reuse a static actor UUID. */
export function newDemoActorId(): string {
  return `${DEMO_ACTOR_PREFIX}${randomUUID()}`;
}

export function isDemoActorId(actorId: string): boolean {
  return actorId.startsWith(DEMO_ACTOR_PREFIX) && actorId.length > DEMO_ACTOR_PREFIX.length;
}

export function demoViewerActor(actorId: string): ViewerActor {
  return {
    actor_id: actorId,
    email: "demo@viewer.invalid",
    full_name: "Demo VoltQuote",
    viewer_mode: "hosted",
    simulated: false,
  };
}

function hmacSignature(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload, "utf8").digest();
}

function encodePayload(payload: DemoSessionPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodePayload(encoded: string): DemoSessionPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const actorId = (parsed as { actor_id?: unknown }).actor_id;
    const exp = (parsed as { exp?: unknown }).exp;
    if (typeof actorId !== "string" || !isDemoActorId(actorId)) return null;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    return { actor_id: actorId, exp };
  } catch {
    return null;
  }
}

export function signDemoSession(
  actorId: string,
  now = Date.now(),
  maxAgeSeconds = DEMO_SESSION_MAX_AGE_SECONDS,
): string {
  const secret = demoSessionSecret();
  if (!secret) {
    throw new ApiError(
      503,
      "DEMO_AUTH_UNCONFIGURED",
      "La demo no está configurada. Pide al administrador que defina el código de acceso.",
    );
  }
  const payload = encodePayload({
    actor_id: actorId,
    exp: Math.floor(now / 1000) + maxAgeSeconds,
  });
  const signature = hmacSignature(secret, `${COOKIE_VERSION}.${payload}`).toString("base64url");
  return `${COOKIE_VERSION}.${payload}.${signature}`;
}

export function verifyDemoSessionCookie(cookieValue: string | null | undefined, now = Date.now()): DemoSessionPayload | null {
  if (!cookieValue || !isDemoAuthConfigured()) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return null;
  const [version, payload, signature] = parts;
  if (version !== COOKIE_VERSION || !payload || !signature) return null;

  const secret = demoSessionSecret();
  const expected = hmacSignature(secret, `${COOKIE_VERSION}.${payload}`);
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length) return null;
  if (!timingSafeEqual(actual, expected)) return null;

  const decoded = decodePayload(payload);
  if (!decoded) return null;
  if (decoded.exp * 1000 <= now) return null;
  return decoded;
}

export function readCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== name) continue;
    return trimmed.slice(eq + 1).trim();
  }
  return null;
}

export function cookieHeaderFrom(input: Request | Headers): string | null {
  if (input instanceof Request) return input.headers.get("cookie");
  return input.get("cookie");
}

export function resolveDemoSessionActor(input: Request | Headers, now = Date.now()): ViewerActor | null {
  const cookie = readCookieValue(cookieHeaderFrom(input), DEMO_SESSION_COOKIE);
  const payload = verifyDemoSessionCookie(cookie, now);
  if (!payload) return null;
  return demoViewerActor(payload.actor_id);
}

export function demoSessionCookieSecure(): boolean {
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}

export function serializeDemoSessionCookie(value: string, maxAgeSeconds = DEMO_SESSION_MAX_AGE_SECONDS): string {
  const parts = [
    `${DEMO_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (demoSessionCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function serializeClearedDemoSessionCookie(): string {
  const parts = [
    `${DEMO_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (demoSessionCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function demoLoginAttemptKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  const ip = forwarded || realIp || "unknown";
  return `demo-login::${ip}`;
}

function pruneLoginBucket(bucket: DemoLoginBucket, now: number): void {
  bucket.failures = bucket.failures.filter((ts) => now - ts < DEMO_LOGIN_WINDOW_MS);
  if (bucket.lockedUntil !== null && bucket.lockedUntil <= now) {
    bucket.lockedUntil = null;
  }
}

function loginBucketIdle(bucket: DemoLoginBucket): boolean {
  return bucket.failures.length === 0 && bucket.lockedUntil === null;
}

function evictExpiredLoginBuckets(now: number): void {
  for (const [key, bucket] of loginBuckets) {
    pruneLoginBucket(bucket, now);
    if (loginBucketIdle(bucket)) loginBuckets.delete(key);
  }
  if (loginBuckets.size <= DEMO_LOGIN_MAX_BUCKETS) return;
  const overflow = loginBuckets.size - DEMO_LOGIN_MAX_BUCKETS;
  let removed = 0;
  for (const key of loginBuckets.keys()) {
    loginBuckets.delete(key);
    removed += 1;
    if (removed >= overflow) break;
  }
}

function getLoginBucket(key: string, now: number): DemoLoginBucket {
  evictExpiredLoginBuckets(now);
  const existing = loginBuckets.get(key);
  if (existing) return existing;
  const created: DemoLoginBucket = { failures: [], lockedUntil: null };
  loginBuckets.set(key, created);
  return created;
}

export function retryAfterSeconds(lockedUntil: number, now: number): number {
  return Math.max(1, Math.ceil((lockedUntil - now) / 1000));
}

export function assertDemoLoginAllowed(key: string, now = Date.now()): void {
  const bucket = getLoginBucket(key, now);
  pruneLoginBucket(bucket, now);
  if (bucket.lockedUntil !== null && bucket.lockedUntil > now) {
    const retryAfter = retryAfterSeconds(bucket.lockedUntil, now);
    throw new ApiError(
      429,
      "DEMO_LOGIN_RATE_LIMITED",
      "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
      { retry_after_seconds: retryAfter, max_failures: DEMO_LOGIN_MAX_FAILURES },
      { "Retry-After": String(retryAfter) },
    );
  }
}

export function recordDemoLoginFailure(key: string, now = Date.now()): void {
  const bucket = getLoginBucket(key, now);
  pruneLoginBucket(bucket, now);
  bucket.failures.push(now);
  if (bucket.failures.length >= DEMO_LOGIN_MAX_FAILURES) {
    bucket.lockedUntil = now + DEMO_LOGIN_WINDOW_MS;
  }
}

export function recordDemoLoginSuccess(key: string): void {
  loginBuckets.delete(key);
}

export function resetDemoLoginRateLimit(): void {
  loginBuckets.clear();
}
