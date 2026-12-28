import { getIdentity } from "@cursor/identity";
import { isDemoActorId, resolveHostedCookieActor } from "./demo-session";
import { ApiError } from "./errors";
import { assertActiveMember, ensureTeamDirectoryLoaded } from "./user-directory";

export type ViewerMode = "hosted" | "local_dev";

export interface VerifiedViewer {
  verified: true;
  sub: string;
  email: string;
  name: string;
  kind: "person" | "key";
  simulated: boolean;
}

export interface ViewerActor {
  actor_id: string;
  email: string;
  full_name: string;
  viewer_mode: ViewerMode;
  simulated: boolean;
}

export const LOCAL_DEV_ACTOR_ID = "local-dev";
export const LOCAL_DEV_DISPLAY_NAME = "Local Dev (sandbox)";

export function isHostedViewerMode(): boolean {
  return Boolean(process.env.CURSOR_APP_ID?.trim() || process.env.VERCEL);
}

/** Public provider webhooks authenticate with signatures only, never viewer cookies or identity headers. */
export function isPublicWebhookIngressPath(pathname: string): boolean {
  return pathname === "/api/webhooks" || pathname.startsWith("/api/webhooks/");
}

/** Liveness probe used by hosts and uptime checks; it never returns tenant data. */
export function isPublicHealthPath(pathname: string): boolean {
  return pathname === "/api/health";
}

export function isHostedViewerProtectedApiPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") &&
    !isPublicWebhookIngressPath(pathname) &&
    !isPublicHealthPath(pathname)
  );
}

function asIdentityRequest(input: Request | Headers): Request {
  if (input instanceof Request) return input;
  return new Request("http://voltquote.local/identity", { headers: input });
}

export function displayNameForIdentity(identity: VerifiedViewer): string {
  const raw =
    identity.name?.trim() ||
    identity.email?.trim() ||
    (identity.kind === "key" ? "API key" : "Usuario");
  if (identity.simulated || !isHostedViewerMode()) {
    return raw.endsWith("(local/dev)") ? raw : `${raw} (local/dev)`;
  }
  return raw;
}

export function actorFromIdentity(identity: VerifiedViewer): ViewerActor {
  return {
    actor_id: identity.sub,
    email: identity.email?.trim() || `${identity.kind}@viewer.invalid`,
    full_name: displayNameForIdentity(identity),
    viewer_mode: identity.simulated || !isHostedViewerMode() ? "local_dev" : "hosted",
    simulated: identity.simulated,
  };
}

export function localDevActor(): ViewerActor {
  return {
    actor_id: LOCAL_DEV_ACTOR_ID,
    email: "local-dev@sandbox.invalid",
    full_name: LOCAL_DEV_DISPLAY_NAME,
    viewer_mode: "local_dev",
    simulated: true,
  };
}

export async function resolveViewerActor(request: Request | Headers): Promise<ViewerActor> {
  const identity = await getIdentity(asIdentityRequest(request));
  let actor: ViewerActor | null = null;
  if (identity.verified) {
    actor = actorFromIdentity(identity as VerifiedViewer);
  } else {
    const cookieActor = resolveHostedCookieActor(request);
    if (cookieActor) {
      actor = cookieActor;
    } else if (!isHostedViewerMode()) {
      actor = localDevActor();
    }
  }
  if (!actor) {
    throw new ApiError(401, "UNAUTHENTICATED", "Inicia sesión para continuar");
  }
  await ensureTeamDirectoryLoaded();
  const member = assertActiveMember(actor);
  if (isDemoActorId(actor.actor_id) || actor.viewer_mode === "local_dev" || actor.simulated) {
    return actor;
  }
  return {
    ...actor,
    email: member.email,
    full_name: member.full_name,
  };
}
