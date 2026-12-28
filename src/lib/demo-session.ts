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

/** Personal OTP session wins over the demo access-code cookie when both are present. */
export function resolveHostedCookieActor(input: Request | Headers, now = Date.now()): ViewerActor | null {
  return resolvePersonalSessionActor(input, now) ?? resolveDemoSessionActor(input, now);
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

export const PERSONAL_SESSION_COOKIE = "vq_session";
export const PERSONAL_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;
export const OTP_MAX_FAILURES = 5;
export const OTP_WINDOW_MS = 15 * 60 * 1000;
export const OTP_MAX_BUCKETS = 10_000;
export const PERSONAL_ACTOR_PREFIX = "otp:";

const PERSONAL_COOKIE_VERSION = "p1";

export interface PersonalSessionPayload {
  actor_id: string;
  email: string;
  exp: number;
}

interface OtpLoginBucket {
  failures: number[];
  lockedUntil: number | null;
}

interface StubOtpRecord {
  code_hash: string;
  expires_at: number;
  plain?: string;
}

const otpBuckets = new Map<string, OtpLoginBucket>();
const stubOtps = new Map<string, StubOtpRecord>();

type AuthFetch = typeof fetch;
let authFetch: AuthFetch = fetch;

export function setAuthFetch(next: AuthFetch | null): void {
  authFetch = next ?? fetch;
}

export function isPersonalActorId(actorId: string): boolean {
  return actorId.startsWith(PERSONAL_ACTOR_PREFIX) && actorId.length > PERSONAL_ACTOR_PREFIX.length;
}

export function personalSessionSecret(): string {
  return demoSessionSecret();
}

export function supabaseAuthUrl(): string {
  return (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
}

export function supabaseAnonKey(): string {
  return (process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "").trim();
}

export function isSupabaseAuthConfigured(): boolean {
  return supabaseAuthUrl().length > 0 && supabaseAnonKey().length > 0;
}

function isVercelDeploy(): boolean {
  return Boolean(process.env.VERCEL?.trim() || process.env.VERCEL_ENV?.trim());
}

/** In-memory OTP for tests and file-store e2e. Never enabled when VERCEL or VERCEL_ENV is set. */
export function isAuthStubEnabled(): boolean {
  if (isVercelDeploy()) return false;
  if (process.env.VOLTQUOTE_AUTH_STUB === "1") return true;
  return process.env.VOLTQUOTE_STORE === "file" && !isSupabaseAuthConfigured();
}

export function isStubInboxEnabled(): boolean {
  return !isVercelDeploy() && process.env.VOLTQUOTE_AUTH_STUB === "1";
}

export function supabaseServiceRoleKey(): string {
  return process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
}

export function assertPersonalAuthConfigured(): void {
  if (!personalSessionSecret()) {
    throw new ApiError(
      503,
      "PERSONAL_AUTH_UNCONFIGURED",
      "El acceso personal no está configurado. Pide al administrador que defina la sesión.",
    );
  }
  if (isVercelDeploy() && process.env.VOLTQUOTE_AUTH_STUB === "1" && !isSupabaseAuthConfigured()) {
    throw new ApiError(
      503,
      "PERSONAL_AUTH_UNCONFIGURED",
      "El acceso por correo no está configurado. Pide al administrador que conecte el envío de códigos.",
    );
  }
  if (!isSupabaseAuthConfigured() && !isAuthStubEnabled()) {
    throw new ApiError(
      503,
      "PERSONAL_AUTH_UNCONFIGURED",
      "El acceso por correo no está configurado. Pide al administrador que conecte el envío de códigos.",
    );
  }
}

export async function provisionSupabaseAuthUser(email: string): Promise<void> {
  if (isAuthStubEnabled()) return;
  const url = supabaseAuthUrl();
  const serviceKey = supabaseServiceRoleKey();
  if (!url || !serviceKey) {
    throw new ApiError(
      503,
      "PERSONAL_AUTH_UNCONFIGURED",
      "No se puede dar de alta el acceso por correo. Pide al administrador que configure el envío de códigos.",
    );
  }
  const response = await authFetch(`${url}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email: email.trim().toLowerCase(), email_confirm: true }),
  });
  if (response.ok || response.status === 422) return;
  throw new ApiError(
    503,
    "OTP_PROVISION_FAILED",
    "No se pudo preparar el acceso de esa persona. Inténtalo de nuevo.",
  );
}

function encodePersonalPayload(payload: PersonalSessionPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodePersonalPayload(encoded: string): PersonalSessionPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const actorId = (parsed as { actor_id?: unknown }).actor_id;
    const email = (parsed as { email?: unknown }).email;
    const exp = (parsed as { exp?: unknown }).exp;
    if (typeof actorId !== "string" || !isPersonalActorId(actorId)) return null;
    if (typeof email !== "string" || !email.includes("@")) return null;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    return { actor_id: actorId, email: email.trim().toLowerCase(), exp };
  } catch {
    return null;
  }
}

export function signPersonalSession(
  actorId: string,
  email: string,
  now = Date.now(),
  maxAgeSeconds = PERSONAL_SESSION_MAX_AGE_SECONDS,
): string {
  const secret = personalSessionSecret();
  if (!secret) {
    throw new ApiError(
      503,
      "PERSONAL_AUTH_UNCONFIGURED",
      "El acceso personal no está configurado. Pide al administrador que defina la sesión.",
    );
  }
  const payload = encodePersonalPayload({
    actor_id: actorId,
    email: email.trim().toLowerCase(),
    exp: Math.floor(now / 1000) + maxAgeSeconds,
  });
  const signature = hmacSignature(secret, `${PERSONAL_COOKIE_VERSION}.${payload}`).toString("base64url");
  return `${PERSONAL_COOKIE_VERSION}.${payload}.${signature}`;
}

export function verifyPersonalSessionCookie(
  cookieValue: string | null | undefined,
  now = Date.now(),
): PersonalSessionPayload | null {
  if (!cookieValue || !personalSessionSecret()) return null;
  const parts = cookieValue.split(".");
  if (parts.length !== 3) return null;
  const [version, payload, signature] = parts;
  if (version !== PERSONAL_COOKIE_VERSION || !payload || !signature) return null;

  const expected = hmacSignature(personalSessionSecret(), `${PERSONAL_COOKIE_VERSION}.${payload}`);
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length) return null;
  if (!timingSafeEqual(actual, expected)) return null;

  const decoded = decodePersonalPayload(payload);
  if (!decoded) return null;
  if (decoded.exp * 1000 <= now) return null;
  return decoded;
}

export function personalViewerActor(payload: PersonalSessionPayload): ViewerActor {
  return {
    actor_id: payload.actor_id,
    email: payload.email,
    full_name: payload.email,
    viewer_mode: "hosted",
    simulated: false,
  };
}

export function resolvePersonalSessionActor(input: Request | Headers, now = Date.now()): ViewerActor | null {
  const cookie = readCookieValue(cookieHeaderFrom(input), PERSONAL_SESSION_COOKIE);
  const payload = verifyPersonalSessionCookie(cookie, now);
  if (!payload) return null;
  return personalViewerActor(payload);
}

export function serializePersonalSessionCookie(
  value: string,
  maxAgeSeconds = PERSONAL_SESSION_MAX_AGE_SECONDS,
): string {
  const parts = [
    `${PERSONAL_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (demoSessionCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function serializeClearedPersonalSessionCookie(): string {
  const parts = [
    `${PERSONAL_SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (demoSessionCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

/** Trust only platform edge headers. Never key OTP lockout on spoofable X-Forwarded-For alone. */
export function otpAttemptKeys(request: Request, email: string): string[] {
  const keys = [`otp-email::${email.trim().toLowerCase()}`];
  const vercel = request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  const ip = vercel || realIp || "";
  if (ip) keys.push(`otp-ip::${ip}`);
  return keys;
}

function pruneOtpBucket(bucket: OtpLoginBucket, now: number): void {
  bucket.failures = bucket.failures.filter((ts) => now - ts < OTP_WINDOW_MS);
  if (bucket.lockedUntil !== null && bucket.lockedUntil <= now) {
    bucket.lockedUntil = null;
  }
}

function otpBucketIdle(bucket: OtpLoginBucket): boolean {
  return bucket.failures.length === 0 && bucket.lockedUntil === null;
}

function evictExpiredOtpBuckets(now: number): void {
  for (const [key, bucket] of otpBuckets) {
    pruneOtpBucket(bucket, now);
    if (otpBucketIdle(bucket)) otpBuckets.delete(key);
  }
  if (otpBuckets.size <= OTP_MAX_BUCKETS) return;
  const overflow = otpBuckets.size - OTP_MAX_BUCKETS;
  let removed = 0;
  for (const key of otpBuckets.keys()) {
    otpBuckets.delete(key);
    removed += 1;
    if (removed >= overflow) break;
  }
}

function getOtpBucket(key: string, now: number): OtpLoginBucket {
  evictExpiredOtpBuckets(now);
  const existing = otpBuckets.get(key);
  if (existing) return existing;
  const created: OtpLoginBucket = { failures: [], lockedUntil: null };
  otpBuckets.set(key, created);
  return created;
}

export function assertOtpAttemptsAllowed(keys: string[], now = Date.now()): void {
  for (const key of keys) {
    const bucket = getOtpBucket(key, now);
    pruneOtpBucket(bucket, now);
    if (bucket.lockedUntil !== null && bucket.lockedUntil > now) {
      const retryAfter = retryAfterSeconds(bucket.lockedUntil, now);
      throw new ApiError(
        429,
        "OTP_RATE_LIMITED",
        "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
        { retry_after_seconds: retryAfter, max_failures: OTP_MAX_FAILURES },
        { "Retry-After": String(retryAfter) },
      );
    }
  }
}

export function recordOtpFailure(keys: string[], now = Date.now()): void {
  for (const key of keys) {
    const bucket = getOtpBucket(key, now);
    pruneOtpBucket(bucket, now);
    bucket.failures.push(now);
    if (bucket.failures.length >= OTP_MAX_FAILURES) {
      bucket.lockedUntil = now + OTP_WINDOW_MS;
    }
  }
}

export function recordOtpSuccess(keys: string[]): void {
  for (const key of keys) otpBuckets.delete(key);
}

export function otpSendKeys(request: Request, email: string): string[] {
  return otpAttemptKeys(request, email).map((key) => key.replace(/^otp-/, "otp-send-"));
}

export function recordOtpSend(keys: string[], now = Date.now()): void {
  recordOtpFailure(keys, now);
}

export function resetOtpRateLimit(): void {
  otpBuckets.clear();
}

function hashOtp(email: string, code: string): string {
  return createHash("sha256").update(`${email.trim().toLowerCase()}:${code}`, "utf8").digest("hex");
}

function randomOtpCode(): string {
  const value = Number.parseInt(createHash("sha256").update(randomUUID(), "utf8").digest("hex").slice(0, 8), 16);
  return String(value % 1_000_000).padStart(6, "0");
}

export function peekStubOtp(email: string): string | null {
  if (!isStubInboxEnabled()) return null;
  const record = stubOtps.get(email.trim().toLowerCase());
  if (!record || record.expires_at <= Date.now()) return null;
  return record.plain ?? null;
}

async function sendSupabaseOtp(email: string): Promise<void> {
  const url = `${supabaseAuthUrl()}/auth/v1/otp`;
  const response = await authFetch(url, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey(),
      Authorization: `Bearer ${supabaseAnonKey()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, create_user: false }),
  });
  if (!response.ok) {
    throw new ApiError(
      503,
      "OTP_SEND_FAILED",
      "No pudimos enviar el código. Espera un momento e inténtalo de nuevo.",
    );
  }
}

async function verifySupabaseOtp(email: string, token: string): Promise<{ actor_id: string; email: string }> {
  const url = `${supabaseAuthUrl()}/auth/v1/verify`;
  const response = await authFetch(url, {
    method: "POST",
    headers: {
      apikey: supabaseAnonKey(),
      Authorization: `Bearer ${supabaseAnonKey()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ type: "email", email, token }),
  });
  if (!response.ok) {
    throw new ApiError(401, "UNAUTHENTICATED", "Código incorrecto o vencido. Pide uno nuevo e inténtalo de nuevo.");
  }
  const body = (await response.json().catch(() => null)) as { user?: { id?: unknown; email?: unknown } } | null;
  const userId = typeof body?.user?.id === "string" ? body.user.id.trim() : "";
  const verifiedEmail = typeof body?.user?.email === "string" ? body.user.email.trim().toLowerCase() : email;
  if (!userId) {
    throw new ApiError(401, "UNAUTHENTICATED", "Código incorrecto o vencido. Pide uno nuevo e inténtalo de nuevo.");
  }
  return { actor_id: `${PERSONAL_ACTOR_PREFIX}${userId}`, email: verifiedEmail };
}

export async function sendPersonalOtp(email: string): Promise<void> {
  assertPersonalAuthConfigured();
  const normalized = email.trim().toLowerCase();
  if (isAuthStubEnabled()) {
    const code = randomOtpCode();
    stubOtps.set(normalized, {
      code_hash: hashOtp(normalized, code),
      expires_at: Date.now() + 10 * 60 * 1000,
      plain: isStubInboxEnabled() ? code : undefined,
    });
    return;
  }
  await sendSupabaseOtp(normalized);
}

export async function verifyPersonalOtp(email: string, token: string): Promise<{ actor_id: string; email: string }> {
  assertPersonalAuthConfigured();
  const normalized = email.trim().toLowerCase();
  const code = token.trim();
  if (isAuthStubEnabled()) {
    const record = stubOtps.get(normalized);
    stubOtps.delete(normalized);
    if (!record || record.expires_at <= Date.now()) {
      throw new ApiError(401, "UNAUTHENTICATED", "Código incorrecto o vencido. Pide uno nuevo e inténtalo de nuevo.");
    }
    if (!timingSafeEqualUtf8(hashOtp(normalized, code), record.code_hash)) {
      throw new ApiError(401, "UNAUTHENTICATED", "Código incorrecto o vencido. Pide uno nuevo e inténtalo de nuevo.");
    }
    const actorId = `${PERSONAL_ACTOR_PREFIX}${createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 32)}`;
    return { actor_id: actorId, email: normalized };
  }
  return verifySupabaseOtp(normalized, code);
}

export function resetAuthStub(): void {
  stubOtps.clear();
  setAuthFetch(null);
}
