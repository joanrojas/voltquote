export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type") && init?.body && !(init.body instanceof FormData)) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(path, { ...init, headers });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as
      | { error?: string | { message?: string; code?: string; details?: unknown } }
      | null;
    const nested = payload?.error && typeof payload.error === "object" ? payload.error : null;
    const message =
      (typeof payload?.error === "string" && payload.error.trim()) ||
      nested?.message ||
      `Error ${response.status}`;
    const error = new Error(message) as Error & {
      status?: number;
      code?: string;
      details?: unknown;
    };
    error.status = response.status;
    error.code = nested?.code;
    error.details = nested?.details;
    throw error;
  }
  return (await response.json()) as T;
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
