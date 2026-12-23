const MAX_FRAMES = 15;
/** "    at name (file:line:column)" and "    at file:line:column". */
const STACK_FRAME = /^\s+at .+:\d+:\d+\)?$/;
/** Postgres codes such as 23505, and Node codes such as ECONNRESET. */
const ERROR_CODE = /^(?:[0-9A-Z]{5}|[A-Z][A-Z_]{2,40})$/;
/** Collections whose next path segment is an id. */
const ID_PARENT = new Set(["rfqs", "customers", "lines", "revisions"]);

/**
 * Logs an unexpected error and returns the reference to show the seller.
 *
 * The error message is never logged: Postgres, JSON and Zod messages can quote
 * what the buyer wrote, a name, a phone or a price. The type, the code and the
 * stack frames say where it failed without any of that.
 */
export function logUnexpectedError(error: unknown, request: Request): string {
  const reference = crypto.randomUUID().slice(0, 8).toUpperCase();
  const cause = error instanceof Error ? error.cause : undefined;
  console.error(
    JSON.stringify({
      event: "unexpected_error",
      reference,
      method: request.method,
      route: safeRoute(request.url),
      error_type: errorType(error),
      error_code: errorCode(error),
      cause_type: cause === undefined ? null : errorType(cause),
      cause_code: errorCode(cause),
      stack: stackFrames(error),
    }),
  );
  return reference;
}

function safeRoute(url: string): string {
  let segments: string[];
  try {
    segments = new URL(url).pathname.split("/");
  } catch {
    return "unknown";
  }
  return segments
    .map((segment, idx) => {
      const isStatic = /^[a-z-]{0,24}$/.test(segment) && !ID_PARENT.has(segments[idx - 1] ?? "");
      return isStatic ? segment : ":id";
    })
    .join("/");
}

function errorType(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  return /^[A-Za-z]{1,60}$/.test(error.name) ? error.name : "Error";
}

function errorCode(error: unknown): string | null {
  const code = error instanceof Error ? (error as Error & { code?: unknown }).code : null;
  return typeof code === "string" && ERROR_CODE.test(code) ? code : null;
}

function stackFrames(error: unknown): string[] {
  if (!(error instanceof Error) || !error.stack) return [];
  // The stack opens with the message, and a message can hold several lines.
  const at = error.message ? error.stack.indexOf(error.message) : -1;
  const frames = at === -1 ? error.stack : error.stack.slice(at + error.message.length);
  return frames
    .split("\n")
    .filter((frame) => STACK_FRAME.test(frame))
    .slice(0, MAX_FRAMES)
    .map((frame) => frame.trim().replaceAll(process.cwd(), "."));
}
