import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { DEMO_SESSION_COOKIE, isDemoActorId, serializeClearedDemoSessionCookie } from "@/lib/demo-session";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

async function logoutDemoSession() {
  "use server";
  const store = await cookies();
  store.set(DEMO_SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: serializeClearedDemoSessionCookie().includes("Secure"),
    path: "/",
    maxAge: 0,
  });
  redirect("/entrar");
}

export async function ActorIdentity() {
  try {
    const actor = await resolveViewerActor(await headers());
    const demoSession = isDemoActorId(actor.actor_id);
    return (
      <span className="flex items-center gap-2 text-slate-300">
        <span>{actor.full_name}</span>
        {demoSession ? (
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
        <span className="flex items-center gap-2 text-slate-300">
          <span>Sin sesión</span>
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
