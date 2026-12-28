import { z } from "zod";
import { spanishZodMessage } from "@/lib/customer-schemas";
import { isDemoViewer } from "@/lib/demo-mode";
import { runDemoInboundSimulator } from "@/lib/demo-inbound-simulator";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse, withTenant } from "@/lib/http";
import { readRequestBytesWithinCap } from "@/lib/upload-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SimulatorBodySchema = z
  .object({
    scenario: z.enum(["email", "whatsapp_voice", "whatsapp_photo"], {
      required_error: "Elige correo, nota de voz o foto de WhatsApp",
      invalid_type_error: "Elige correo, nota de voz o foto de WhatsApp",
    }),
  })
  .strict();

export async function POST(request: Request) {
  return withTenant(request, async (tenant) => {
    if (!isDemoViewer(tenant)) {
      throw new ApiError(
        403,
        "DEMO_SIMULATOR_FORBIDDEN",
        "El simulador solo está disponible en la demo de Distribuidora Eléctrica del Norte.",
      );
    }
    const raw = await readRequestBytesWithinCap(request);
    let body: unknown;
    try {
      body = JSON.parse(Buffer.from(raw).toString("utf8"));
    } catch {
      throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos");
    }
    const parsed = SimulatorBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        spanishZodMessage(parsed.error, "El simulador recibió datos inválidos"),
      );
    }
    const result = await runDemoInboundSimulator(tenant, parsed.data.scenario);
    return json(result);
  });
}

export async function GET(request: Request) {
  try {
    return await withTenant(request, async () => {
      throw new ApiError(405, "METHOD_NOT_ALLOWED", "Usa POST para simular una solicitud.");
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
