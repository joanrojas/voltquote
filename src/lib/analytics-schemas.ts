import { LOST_SALE_REASONS, QUOTE_STATUSES } from "@voltquote/schema";
import { z } from "zod";
import { spanishZodMessage } from "./customer-schemas";
import { ApiError } from "./errors";

export const ANALYTICS_PERIODS = ["7d", "30d", "90d", "all"] as const;
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

export const ANALYTICS_DETAILS = ["quoted", "status", "speed", "lost", "sku", "brand"] as const;
export type AnalyticsDetail = (typeof ANALYTICS_DETAILS)[number];

const PERIOD_DAYS: Record<Exclude<AnalyticsPeriod, "all">, number> = { "7d": 7, "30d": 30, "90d": 90 };
const DAY_MS = 24 * 3_600_000;
/** Central Mexico has had no daylight saving time since October 2022. */
const MX_OFFSET = "-06:00";

/** People type dd/mm/aaaa. Links and the API use AAAA-MM-DD, and so does everything after this point. */
const calendarDate = z
  .string()
  .transform((value) => value.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, (_, day: string, month: string, year: string) =>
    `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`,
  ))
  .refine((value) => /^\d{4}-\d{2}-\d{2}$/.test(value), "Escribe las fechas como dd/mm/aaaa, por ejemplo 23/12/2026")
  .refine((value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return true;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, "La fecha no existe en el calendario");

const AnalyticsFieldsSchema = z.object({
  customerId: z.string().trim().max(80, "El identificador del comprador es demasiado largo").optional(),
  period: z
    .enum(ANALYTICS_PERIODS, { errorMap: () => ({ message: "El periodo debe ser 7d, 30d, 90d o all" }) })
    .optional(),
  from: calendarDate.optional(),
  to: calendarDate.optional(),
  detail: z
    .enum(ANALYTICS_DETAILS, { errorMap: () => ({ message: "El detalle solicitado no es válido" }) })
    .optional(),
  value: z.string().trim().max(160, "El valor del detalle es demasiado largo").optional(),
});

export const AnalyticsQuerySchema = AnalyticsFieldsSchema.superRefine((query, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (query.period && (query.from || query.to)) {
    fail("Usa un periodo predefinido o un rango de fechas, no ambos");
  }
  if (query.from && query.to && query.from > query.to) {
    fail("La fecha inicial no puede ser posterior a la fecha final");
  }
  if ((query.detail === "sku" || query.detail === "brand") && !query.value) {
    fail("Indica el SKU o la marca del detalle");
  }
  if (query.detail === "status" && !(QUOTE_STATUSES as readonly string[]).includes(query.value ?? "")) {
    fail("El estado de cotización no es válido");
  }
  if (query.detail === "lost" && query.value && !(LOST_SALE_REASONS as readonly string[]).includes(query.value)) {
    fail("El motivo de pérdida no es válido");
  }
});

export type AnalyticsQuery = z.infer<typeof AnalyticsQuerySchema>;

/** Shared by the API route and the page. Blank form fields count as absent. */
export function parseAnalyticsQuery(params: URLSearchParams): AnalyticsQuery {
  const raw = Object.fromEntries(
    Object.keys(AnalyticsFieldsSchema.shape).map((key) => [key, params.get(key)?.trim() || undefined]),
  );
  const parsed = AnalyticsQuerySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Filtros del tablero inválidos"));
  }
  return parsed.data;
}

export interface AnalyticsWindow {
  /** Inclusive epoch ms, or null when open. */
  start: number | null;
  /** Exclusive epoch ms, or null when open. */
  end: number | null;
}

export function analyticsWindow(query: AnalyticsQuery, now: Date): AnalyticsWindow {
  if (query.from || query.to) {
    return {
      start: query.from ? Date.parse(`${query.from}T00:00:00${MX_OFFSET}`) : null,
      end: query.to ? Date.parse(`${query.to}T00:00:00${MX_OFFSET}`) + DAY_MS : null,
    };
  }
  if (!query.period || query.period === "all") return { start: null, end: null };
  return { start: now.getTime() - PERIOD_DAYS[query.period] * DAY_MS, end: null };
}
