import { headers } from "next/headers";
import Link from "next/link";
import { isDemoViewer } from "@/lib/demo-mode";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export async function DemoSimulatorNav() {
  try {
    if (!isDemoViewer(await resolveViewerActor(await headers()))) return null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
  return (
    <Link
      href="/demo/simulador"
      className="shrink-0 text-slate-200 underline-offset-2 hover:underline"
      data-testid="demo-simulator-nav"
    >
      Simulador
    </Link>
  );
}
