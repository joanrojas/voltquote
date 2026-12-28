import { z } from "zod";
import { USER_ROLES } from "@voltquote/schema";
import { spanishZodMessage } from "@/lib/customer-schemas";
import { ApiError } from "@/lib/errors";
import { json, toErrorResponse, withTenant } from "@/lib/http";
import { requireTeamOwnerRole } from "@/lib/roles";
import {
  addTeamPerson,
  ensureTeamDirectoryLoaded,
  listTeamPeople,
  publicTeamPerson,
  removeTeamPerson,
  updateTeamPerson,
} from "@/lib/user-directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RoleSchema = z.enum(USER_ROLES);

const AddSchema = z
  .object({
    email: z.string().trim().email("Ingresa un correo válido").max(160, "El correo es demasiado largo"),
    full_name: z.string().trim().min(2, "Ingresa el nombre de la persona").max(160, "El nombre es demasiado largo"),
    role: RoleSchema,
    max_discount_override_pct: z.number().finite("El límite de descuento debe ser un número"),
  })
  .strict();

const PatchSchema = z
  .object({
    user_id: z.string().trim().min(1, "Falta la persona"),
    role: RoleSchema.optional(),
    max_discount_override_pct: z.number().finite("El límite de descuento debe ser un número").optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.role !== undefined || value.max_discount_override_pct !== undefined || value.active !== undefined, {
    message: "Indica el rol, el límite de descuento o el acceso",
  });

const DeleteSchema = z
  .object({
    user_id: z.string().trim().min(1, "Falta la persona"),
  })
  .strict();

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "Los datos enviados no son válidos. Recarga la página e inténtalo de nuevo.");
  }
}

export async function GET(request: Request) {
  return withTenant(request, async (tenant) => {
    requireTeamOwnerRole(tenant);
    await ensureTeamDirectoryLoaded();
    return json({
      people: listTeamPeople(tenant.distributor_id).map(publicTeamPerson),
    });
  });
}

export async function POST(request: Request) {
  try {
    return await withTenant(request, async (tenant) => {
      requireTeamOwnerRole(tenant);
      const parsed = AddSchema.safeParse(await readJson(request));
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Revisa los datos de la persona"), parsed.error.flatten());
      }
      const person = await addTeamPerson(tenant.distributor_id, parsed.data);
      return json({ person: publicTeamPerson(person) }, 201);
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

export async function PATCH(request: Request) {
  try {
    return await withTenant(request, async (tenant) => {
      requireTeamOwnerRole(tenant);
      const parsed = PatchSchema.safeParse(await readJson(request));
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Revisa el rol o el límite de descuento"), parsed.error.flatten());
      }
      const person = await updateTeamPerson(tenant.distributor_id, parsed.data.user_id, parsed.data);
      return json({ person: publicTeamPerson(person) });
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}

export async function DELETE(request: Request) {
  try {
    return await withTenant(request, async (tenant) => {
      requireTeamOwnerRole(tenant);
      const parsed = DeleteSchema.safeParse(await readJson(request));
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", spanishZodMessage(parsed.error, "Falta la persona"), parsed.error.flatten());
      }
      const person = await removeTeamPerson(tenant.distributor_id, parsed.data.user_id, tenant.user.id);
      return json({ person: publicTeamPerson(person) });
    });
  } catch (error) {
    return toErrorResponse(error, request);
  }
}
