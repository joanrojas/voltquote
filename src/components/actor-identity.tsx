import { headers } from "next/headers";
import { resolveViewerActor } from "@/lib/viewer-identity";

export async function ActorIdentity() {
  const actor = await resolveViewerActor(await headers());
  return <span className="text-slate-300">{actor.full_name}</span>;
}
