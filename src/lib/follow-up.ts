import type { Currency, QuoteStatus } from "@voltquote/schema";

const HOUR_MS = 3_600_000;

/** A quote counts as "por vencer" when it has this much validity left, or less. */
export const EXPIRING_SOON_HOURS = 24;

export type ValidityState = "VIGENTE" | "POR_VENCER" | "VENCIDA";

export interface QuoteValidity {
  state: ValidityState;
  expires_at: string;
  limited_by: "COBRE" | "COTIZACION";
}

export interface FollowUpSource {
  rfq_id: string;
  folio: string;
  customer_name: string | null;
  project_name: string | null;
  total: number;
  currency: Currency;
  status: QuoteStatus;
  /** Null when the send date was never stored. */
  sent_at: string | null;
  approved_at: string | null;
  received_at: string;
  valid_until: string;
  copper_expires_at: string | null;
}

export interface FollowUpItem extends FollowUpSource {
  validity: QuoteValidity | null;
}

export interface FollowUpLists {
  /** Sent, no result yet. Oldest first. */
  waiting: FollowUpItem[];
  /** Approved, not sent, and expiring or expired. Earliest deadline first. */
  unsent_expiring: FollowUpItem[];
}

export interface FollowUpResponse extends FollowUpLists {
  generated_at: string;
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

/** `valid_until` is a calendar date, good through the end of that day in Mexico City (UTC-6, no DST). */
function endOfValidity(validUntil: string): number | null {
  const start = parseTime(`${validUntil.slice(0, 10)}T00:00:00-06:00`);
  return start === null ? null : start + 24 * HOUR_MS;
}

/**
 * Earliest moment a copper price of the quote stops being good. Each price counts from its
 * confirmation, or from the ERP price date, and never from later than the approval: a catalog
 * refresh after approval does not renew the price the buyer received.
 */
export function copperExpiresAt(
  lines: Array<{ confirmed_at: string | null; price_updated_at: string | null }>,
  approvedAt: string | null,
  ttlHours: number,
): string | null {
  const approved = parseTime(approvedAt);
  const starts = lines.flatMap((line) => {
    const known = [parseTime(line.confirmed_at) ?? parseTime(line.price_updated_at), approved].filter(
      (time): time is number => time !== null,
    );
    return known.length > 0 ? [Math.min(...known)] : [];
  });
  return starts.length > 0 ? new Date(Math.min(...starts) + ttlHours * HOUR_MS).toISOString() : null;
}

export function quoteValidity(
  quote: Pick<FollowUpSource, "valid_until" | "copper_expires_at">,
  now: Date,
): QuoteValidity | null {
  const quoteEnd = endOfValidity(quote.valid_until);
  const copperEnd = parseTime(quote.copper_expires_at);
  const expires = Math.min(quoteEnd ?? Infinity, copperEnd ?? Infinity);
  if (!Number.isFinite(expires)) return null;
  const remaining = expires - now.getTime();
  return {
    state: remaining <= 0 ? "VENCIDA" : remaining <= EXPIRING_SOON_HOURS * HOUR_MS ? "POR_VENCER" : "VIGENTE",
    expires_at: new Date(expires).toISOString(),
    limited_by: expires === quoteEnd ? "COTIZACION" : "COBRE",
  };
}

function waitingSince(item: FollowUpSource): number {
  return parseTime(item.sent_at) ?? parseTime(item.approved_at) ?? parseTime(item.received_at) ?? 0;
}

export function buildFollowUp(quotes: FollowUpSource[], now: Date): FollowUpLists {
  const items = quotes.map((quote) => ({ ...quote, validity: quoteValidity(quote, now) }));
  return {
    waiting: items
      .filter((item) => item.status === "SENT")
      .sort((a, b) => waitingSince(a) - waitingSince(b) || a.folio.localeCompare(b.folio)),
    unsent_expiring: items
      .filter((item) => item.status === "APPROVED" && item.validity !== null && item.validity.state !== "VIGENTE")
      .sort(
        (a, b) =>
          Date.parse(a.validity!.expires_at) - Date.parse(b.validity!.expires_at) || a.folio.localeCompare(b.folio),
      ),
  };
}

export function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} días`;
}

/** Only a draft still owes the buyer an answer. */
export function draftWaitingLabel(status: QuoteStatus, receivedAt: string, now = Date.now()): string | null {
  const received = parseTime(receivedAt);
  return status === "DRAFT" && received !== null ? `Recibida hace ${formatElapsed(now - received)}` : null;
}

export function validityLabel(validity: QuoteValidity | null, now: Date): string {
  if (!validity) return "Sin vigencia registrada";
  const subject = validity.limited_by === "COBRE" ? "Cobre: " : "";
  const remaining = Date.parse(validity.expires_at) - now.getTime();
  if (validity.state === "VENCIDA") return `${subject}venció hace ${formatElapsed(-remaining)}`;
  return `${subject}vence en ${formatElapsed(remaining)}`;
}

/** What the rep can do next. The server enforces the same rules. */
export function quoteActions(status: QuoteStatus) {
  return {
    markSent: status === "APPROVED",
    /** The buyer accepted before anyone marked the quote as sent. */
    confirmOrderEarly: status === "APPROVED",
    recordResult: status === "SENT",
    loseLine: status === "SENT" || status === "WON",
  };
}
