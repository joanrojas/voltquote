import { z } from "zod";
import { ApiError } from "../errors";

/** Official Meta WhatsApp Business Cloud API only. Unofficial clients stay forbidden. */
export const WHATSAPP_CLOUD_PROVIDER = "meta_whatsapp_business_cloud_api" as const;

export const WHATSAPP_CLOUD_ENV_KEYS = [
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_ACCESS_TOKEN",
] as const;

export type WhatsAppCloudEnvKey = (typeof WHATSAPP_CLOUD_ENV_KEYS)[number];

export const WHATSAPP_WEBHOOK_ENV_KEYS = ["WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET"] as const;

/** Env names that indicate a personal-WhatsApp / unofficial session. Presence fails closed. */
export const WHATSAPP_UNOFFICIAL_ENV_KEYS = [
  "BAILEYS_SESSION",
  "BAILEYS_AUTH_STATE",
  "WHATSAPP_WEB_SESSION",
  "EVOLUTION_API_URL",
  "EVOLUTION_API_KEY",
  "WPPCONNECT_SESSION",
  "VENOM_SESSION",
] as const;

export const whatsappChallengeQuerySchema = z.object({
  "hub.mode": z.literal("subscribe"),
  "hub.verify_token": z.string().min(1),
  "hub.challenge": z.string().min(1),
});

export interface WhatsAppCloudReadiness {
  provider: typeof WHATSAPP_CLOUD_PROVIDER;
  unofficial_clients_forbidden: true;
  webhook_ready: boolean;
  routing_ready: boolean;
  media_ready: boolean;
  sandbox_ready: boolean;
  live_smoke_enabled: boolean;
  whatsapp_cloud_gate: "pending";
  missing: WhatsAppCloudEnvKey[];
  unofficial_env: string[];
  present: Record<WhatsAppCloudEnvKey, boolean>;
  diagnostics: string[];
}

const SETUP_HINTS: Record<WhatsAppCloudEnvKey, string> = {
  WHATSAPP_VERIFY_TOKEN:
    "Falta WHATSAPP_VERIFY_TOKEN. Cópialo del campo Verify Token del webhook de Meta; no registres el valor.",
  WHATSAPP_APP_SECRET:
    "Falta WHATSAPP_APP_SECRET. Cópialo del App Secret de la app de Meta; no registres el valor.",
  WHATSAPP_PHONE_NUMBER_ID:
    "Falta WHATSAPP_PHONE_NUMBER_ID. Usa el Phone number ID del número de prueba oficial de Cloud API.",
  WHATSAPP_ACCESS_TOKEN:
    "Falta WHATSAPP_ACCESS_TOKEN. Usa el token temporal o permanente de Cloud API; no registres el valor.",
};

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  return env[key]?.trim() ?? "";
}

function presentFlag(env: NodeJS.ProcessEnv, key: string): boolean {
  return envValue(env, key).length > 0;
}

/**
 * Inspect Meta WhatsApp Cloud API setup without returning or logging secret values.
 * Diagnostics name missing keys and next steps only.
 */
export function inspectWhatsAppCloudReadiness(
  env: NodeJS.ProcessEnv = process.env,
): WhatsAppCloudReadiness {
  const present = {
    WHATSAPP_VERIFY_TOKEN: presentFlag(env, "WHATSAPP_VERIFY_TOKEN"),
    WHATSAPP_APP_SECRET: presentFlag(env, "WHATSAPP_APP_SECRET"),
    WHATSAPP_PHONE_NUMBER_ID: presentFlag(env, "WHATSAPP_PHONE_NUMBER_ID"),
    WHATSAPP_ACCESS_TOKEN: presentFlag(env, "WHATSAPP_ACCESS_TOKEN"),
  };
  const missing = WHATSAPP_CLOUD_ENV_KEYS.filter((key) => !present[key]);
  const unofficial_env = WHATSAPP_UNOFFICIAL_ENV_KEYS.filter((key) => presentFlag(env, key));
  const webhook_ready = present.WHATSAPP_VERIFY_TOKEN && present.WHATSAPP_APP_SECRET;
  const routing_ready = present.WHATSAPP_PHONE_NUMBER_ID;
  const media_ready = present.WHATSAPP_ACCESS_TOKEN;
  const sandbox_ready = webhook_ready && routing_ready && media_ready && unofficial_env.length === 0;
  const liveFlag = envValue(env, "WHATSAPP_LIVE_SMOKE") === "1";

  const diagnostics: string[] = [];
  for (const key of missing) {
    diagnostics.push(SETUP_HINTS[key]);
  }
  if (unofficial_env.length > 0) {
    diagnostics.push(
      "Se detectó configuración de un cliente no oficial de WhatsApp. Usa solo Meta WhatsApp Business Cloud API.",
    );
  }
  if (sandbox_ready) {
    diagnostics.push(
      "Sandbox oficial de WhatsApp Cloud API listo. El envío a compradores sigue bloqueado hasta confirmar WHATSAPP-CLOUD.",
    );
  } else {
    diagnostics.push(
      "Configura las variables de Meta WhatsApp Business Cloud API. Esta revisión no incluye valores secretos.",
    );
  }
  if (!liveFlag) {
    diagnostics.push(
      "Las pruebas en vivo contra el sandbox de Meta permanecen apagadas hasta definir WHATSAPP_LIVE_SMOKE=1 y las credenciales.",
    );
  }

  return {
    provider: WHATSAPP_CLOUD_PROVIDER,
    unofficial_clients_forbidden: true,
    webhook_ready,
    routing_ready,
    media_ready,
    sandbox_ready,
    live_smoke_enabled: sandbox_ready && liveFlag,
    whatsapp_cloud_gate: "pending",
    missing,
    unofficial_env: [...unofficial_env],
    present,
    diagnostics,
  };
}

export function isWhatsAppLiveSmokeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return inspectWhatsAppCloudReadiness(env).live_smoke_enabled;
}

export function assertOfficialWhatsAppCloudOnly(env: NodeJS.ProcessEnv = process.env): void {
  const unofficial = WHATSAPP_UNOFFICIAL_ENV_KEYS.filter((key) => presentFlag(env, key));
  if (unofficial.length > 0) {
    throw new ApiError(
      403,
      "WHATSAPP_UNOFFICIAL_FORBIDDEN",
      "Solo se permite la API oficial de Meta WhatsApp Business Cloud. Los clientes no oficiales están prohibidos.",
    );
  }
}

export function parseWhatsAppChallengeQuery(url: URL): z.infer<typeof whatsappChallengeQuerySchema> {
  const parsed = whatsappChallengeQuerySchema.safeParse({
    "hub.mode": url.searchParams.get("hub.mode") ?? "",
    "hub.verify_token": url.searchParams.get("hub.verify_token") ?? "",
    "hub.challenge": url.searchParams.get("hub.challenge") ?? "",
  });
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Consulta de verificación de WhatsApp inválida");
  }
  return parsed.data;
}

/** True when a serialized readiness payload contains none of the configured secret values. */
export function readinessOmitsSecretValues(
  readiness: WhatsAppCloudReadiness,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const serialized = JSON.stringify(readiness);
  for (const key of [...WHATSAPP_CLOUD_ENV_KEYS, ...WHATSAPP_UNOFFICIAL_ENV_KEYS]) {
    const value = envValue(env, key);
    if (value && serialized.includes(value)) return false;
  }
  return true;
}
