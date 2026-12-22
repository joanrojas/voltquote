import { z } from "zod";
import { COMMERCIAL_TERMS } from "./types";

const optionalTrimmed = z
  .string()
  .trim()
  .max(160)
  .optional()
  .nullable()
  .transform((value) => (value ? value : null));

export const CreateCustomerSchema = z
  .object({
    commercial_name: z
      .string({ required_error: "El nombre comercial es obligatorio" })
      .trim()
      .min(2, "El nombre comercial es obligatorio")
      .max(160, "El nombre comercial es demasiado largo"),
    rfc: z
      .string()
      .trim()
      .max(13, "El RFC debe tener máximo 13 caracteres")
      .optional()
      .nullable()
      .transform((value) => (value ? value.toUpperCase() : null)),
    commercial_terms: z.enum(COMMERCIAL_TERMS, {
      errorMap: () => ({ message: "Las condiciones comerciales no son válidas" }),
    }),
    default_discount_pct: z
      .number({ invalid_type_error: "El descuento predeterminado debe ser un número" })
      .finite("El descuento predeterminado debe ser un número")
      .min(0, "El descuento no puede ser negativo")
      .lt(100, "El descuento debe ser menor a 100%"),
    contact_name: optionalTrimmed,
    whatsapp_phone: z
      .string()
      .trim()
      .max(20, "El teléfono de WhatsApp es demasiado largo")
      .regex(/^[+0-9\s()-]*$/, "El teléfono de WhatsApp no es válido")
      .optional()
      .nullable()
      .transform((value) => (value ? value : null)),
    email: z
      .union([z.literal(""), z.string().trim().toLowerCase().max(160).email()], {
        errorMap: () => ({ message: "El correo no es válido" }),
      })
      .optional()
      .nullable()
      .transform((value) => (value ? value : null)),
  })
  .strict();

export const ListCustomersQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
});

export const ListRfqsQuerySchema = z.object({
  status: z.string().trim().max(40).optional(),
  quote_status: z.enum(["DRAFT", "APPROVED", "SENT", "WON", "LOST"]).optional(),
  channel: z.string().trim().max(40).optional(),
  q: z.string().trim().max(120).optional(),
  customer_id: z.string().trim().max(80).optional(),
  project: z.string().trim().max(160).optional(),
});

export const CreateRfqJsonSchema = z
  .object({
    golden_rfq_id: z.string().trim().min(1).optional(),
    pasted_text: z.string().max(200_000).optional(),
    customer_erp_id: z.string().trim().max(80).optional(),
    customer_id: z.string().trim().max(80).optional(),
    customer_unassigned: z.boolean().optional(),
    project_name: z.string().trim().max(160).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const chosen = Boolean(value.customer_id || value.customer_erp_id);
    if (chosen && value.customer_unassigned) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Elige un cliente o «Cliente sin asignar», no ambos.",
      });
    }
    // Golden RFQs carry their own explicit customer.
    if (!chosen && !value.customer_unassigned && !value.golden_rfq_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Elige el cliente o crea la cotización como «Cliente sin asignar».",
      });
    }
  });

export const AssignCustomerSchema = z
  .object({
    expected_quote_version: z
      .number({ required_error: "expected_quote_version es obligatorio" })
      .int()
      .positive(),
    customer_id: z
      .string({ required_error: "Elige un cliente" })
      .trim()
      .min(1, "Elige un cliente")
      .max(80),
  })
  .strict();

export function spanishZodMessage(error: z.ZodError, fallback: string): string {
  const first = error.issues[0];
  return first?.message && first.message !== "Required" ? first.message : fallback;
}
