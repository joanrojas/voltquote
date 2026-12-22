import { isDemoActorId } from "./demo-session";
import type { ViewerActor } from "./viewer-identity";

/**
 * Demo tools are for people trying the product: the hosted demo login (`demo:<uuid>`) and local
 * development. Anyone signed in with their own identity works on the daily screens without them.
 */
export function isDemoViewer(actor: Pick<ViewerActor, "actor_id" | "viewer_mode">): boolean {
  return actor.viewer_mode === "local_dev" || isDemoActorId(actor.actor_id);
}
