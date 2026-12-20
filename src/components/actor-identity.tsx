import { headers } from "next/headers";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export async function ActorIdentity() {
  try {
    const actor = await resolveViewerActor(await headers());
    return <span className="text-slate-300">{actor.full_name}</span>;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return <span className="text-slate-300">Sin sesión</span>;
    }
    throw error;
  }
}
