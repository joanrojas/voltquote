import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  DEMO_SESSION_COOKIE,
  PERSONAL_SESSION_COOKIE,
  demoSessionCookieSecure,
  isDemoActorId,
  isPersonalActorId,
} from "@/lib/demo-session";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

async function logoutDemoSession() {
  "use server";
  const store = await cookies();
  store.set(DEMO_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: demoSessionCookieSecure(),
    path: "/",
    maxAge: 0,
  });
  store.set(PERSONAL_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: demoSessionCookieSecure(),
    path: "/",
    maxAge: 0,
  });
  redirect("/entrar");
}

export async function ActorIdentity() {
  try {
    const actor = await resolveViewerActor(await headers());
    const canLogout = isDemoActorId(actor.actor_id) || isPersonalActorId(actor.actor_id);
    return (
      <span className="flex shrink-0 items-center gap-2 text-slate-200" data-testid="actor-identity">
        <span className="max-w-[140px] truncate text-sm sm:max-w-[180px]">{actor.full_name}</span>
        {canLogout ? (
          <form action={logoutDemoSession}>
            <button type="submit" className="text-xs text-orange-200 underline-offset-2 hover:underline">
              Salir
            </button>
          </form>
        ) : null}
      </span>
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return (
        <span className="flex shrink-0 items-center gap-2 text-slate-200" data-testid="actor-identity-signed-out">
          <span className="text-sm">Sin sesión</span>
          <Link
            href="/entrar"
            className="rounded bg-orange-500/20 px-2 py-0.5 text-xs text-orange-100 underline-offset-2 hover:underline"
          >
            Entrar a la demo
          </Link>
        </span>
      );
    }
    throw error;
  }
}
