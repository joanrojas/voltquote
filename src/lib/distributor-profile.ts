import { inflateSync } from "node:zlib";
import { z } from "zod";
import { ApiError } from "./errors";

/**
 * Optional buyer-facing branding, read server-side from
 * VOLTQUOTE_DISTRIBUTOR_PROFILES: a JSON object keyed by distributor_id.
 * Errors name the field, never its value.
 */
export const DISTRIBUTOR_PROFILES_ENV = "VOLTQUOTE_DISTRIBUTOR_PROFILES";

/** Vercel caps all environment variables of a deployment at 64 KB. */
export const MAX_LOGO_BYTES = 32 * 1024;
const MAX_LOGO_SIDE_PX = 1200;

export interface ProfileLogo {
  data: Buffer;
  format: "png" | "jpg";
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function validSide(px: number): boolean {
  return px > 0 && px <= MAX_LOGO_SIDE_PX;
}

/**
 * Decodes the pixels here because png-js throws inside a zlib callback, where
 * a damaged logo would crash the process instead of failing the request.
 */
function isUsablePng(data: Buffer): boolean {
  let header: { width: number; height: number; colorType: number } | null = null;
  let palette = false;
  let ended = false;
  const idat: Buffer[] = [];
  for (let at = 8; at + 12 <= data.length && !ended; ) {
    const length = data.readUInt32BE(at);
    if (at + 12 + length > data.length) return false;
    const body = data.subarray(at + 8, at + 8 + length);
    const type = data.toString("latin1", at + 4, at + 8);
    if (type === "IHDR") {
      if (length !== 13 || body[8] !== 8 || body[12] !== 0) return false;
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), colorType: body[9]! };
    } else if (type === "PLTE") palette = true;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") ended = true;
    at += 12 + length;
  }
  if (!header || !ended || !validSide(header.width) || !validSide(header.height)) return false;
  const channels = PNG_CHANNELS[header.colorType];
  if (!channels || (header.colorType === 3 && !palette)) return false;
  const expected = (header.width * channels + 1) * header.height;
  try {
    return inflateSync(Buffer.concat(idat), { maxOutputLength: expected }).length === expected;
  } catch {
    return false;
  }
}

function isUsableJpeg(data: Buffer): boolean {
  if (data[data.length - 2] !== 0xff || data[data.length - 1] !== 0xd9) return false;
  for (let at = 2; at + 9 <= data.length; ) {
    if (data[at] !== 0xff) return false;
    const marker = data[at + 1]!;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return validSide(data.readUInt16BE(at + 5)) && validSide(data.readUInt16BE(at + 7));
    }
    const length = data.readUInt16BE(at + 2);
    if (length < 2 || marker === 0xda) return false;
    at += 2 + length;
  }
  return false;
}

export function decodeLogo(base64: string): ProfileLogo | null {
  if (base64.length > Math.ceil(MAX_LOGO_BYTES / 3) * 4) return null;
  const data = Buffer.from(base64, "base64");
  if (data.length > MAX_LOGO_BYTES) return null;
  if (data.subarray(0, 8).equals(PNG_SIGNATURE)) return isUsablePng(data) ? { data, format: "png" } : null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return isUsableJpeg(data) ? { data, format: "jpg" } : null;
  }
  return null;
}

function hasValidClabeCheckDigit(clabe: string): boolean {
  const weights = [3, 7, 1];
  const sum = [...clabe.slice(0, 17)].reduce((acc, digit, i) => acc + ((Number(digit) * weights[i % 3]!) % 10), 0);
  return (10 - (sum % 10)) % 10 === Number(clabe[17]);
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "no puede estar vacío")
    .max(max, `admite máximo ${max} caracteres`)
    .regex(/^\P{Cc}*$/u, "no admite saltos de línea ni caracteres de control");
const phone = z
  .string()
  .trim()
  .regex(/^\+?[\d ()-]{8,25}$/, "debe ser un teléfono válido");
const email = z.string().trim().max(120, "admite máximo 120 caracteres").email("debe ser un correo válido");

const bankAccountSchema = z
  .object({
    bank: text(60),
    holder: text(120),
    account_number: z
      .string()
      .regex(/^\d{6,20}$/, "debe tener de 6 a 20 dígitos")
      .optional(),
    clabe: z
      .string()
      .regex(/^\d{18}$/, "debe tener 18 dígitos")
      .refine(hasValidClabeCheckDigit, "tiene un dígito verificador incorrecto")
      .optional(),
    currency: z.enum(["MXN", "USD"], { message: "debe ser MXN o USD" }),
  })
  .strict()
  .refine((account) => account.account_number || account.clabe, "requiere account_number o clabe");

const distributorProfileSchema = z
  .object({
    trade_name: text(120).optional(),
    phone: phone.optional(),
    email: email.optional(),
    address: text(240).optional(),
    delivery_time: text(200).optional(),
    bank_accounts: z.array(bankAccountSchema).max(4, "admite máximo 4 cuentas").default([]),
    /** Matched by email with the signed-in user who exports the PDF. */
    salespeople: z
      .array(z.object({ email, name: text(120), phone: phone.optional() }).strict())
      .max(50, "admite máximo 50 vendedores")
      .default([]),
    logo_base64: z
      .string()
      .transform((value, ctx) => {
        const logo = decodeLogo(value);
        if (logo) return logo;
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `debe ser un PNG de 8 bits sin entrelazado o un JPEG, en base64, de máximo ${MAX_LOGO_BYTES / 1024} KB y ${MAX_LOGO_SIDE_PX} px por lado`,
        });
        return z.NEVER;
      })
      .optional(),
  })
  .strict();

export type DistributorProfile = z.output<typeof distributorProfileSchema>;
export type Salesperson = DistributorProfile["salespeople"][number];
export type BankAccount = DistributorProfile["bank_accounts"][number];

function invalidProfile(detail: string): ApiError {
  return new ApiError(
    500,
    "DISTRIBUTOR_PROFILE_INVALID",
    `Los datos del distribuidor para el PDF no son válidos. Pide al administrador revisar ${DISTRIBUTOR_PROFILES_ENV}: ${detail}`,
  );
}

function issueText(issue: z.ZodIssue): string {
  if (issue.code === "unrecognized_keys") return "tiene campos desconocidos";
  if (issue.code === "invalid_type") return "falta o no es del tipo esperado";
  return issue.message;
}

/** Returns null when this tenant has no profile. Other tenants' entries are never validated or returned. */
export function loadDistributorProfile(
  distributorId: string,
  env: NodeJS.ProcessEnv = process.env,
): DistributorProfile | null {
  const raw = env[DISTRIBUTOR_PROFILES_ENV]?.trim();
  if (!raw) return null;
  let profiles: unknown;
  try {
    profiles = JSON.parse(raw);
  } catch {
    throw invalidProfile("no es JSON válido");
  }
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles)) {
    throw invalidProfile("debe ser un objeto con distributor_id como llave");
  }
  const own = Object.entries(profiles).find(([id]) => id === distributorId);
  if (!own) return null;
  const parsed = distributorProfileSchema.safeParse(own[1]);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw invalidProfile(`${issue.path.join(".") || "perfil"} ${issueText(issue)}`);
  }
  return parsed.data;
}

export function salespersonFor(profile: DistributorProfile | null, userEmail: string): Salesperson | null {
  const wanted = userEmail.trim().toLowerCase();
  return profile?.salespeople.find((person) => person.email.toLowerCase() === wanted) ?? null;
}
