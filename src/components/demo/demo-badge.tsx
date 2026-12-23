import { headers } from "next/headers";
import { isDemoViewer } from "@/lib/demo-mode";
import { ApiError } from "@/lib/errors";
import { resolveViewerActor } from "@/lib/viewer-identity";

export async function DemoBadge() {
  try {
    if (!isDemoViewer(await resolveViewerActor(await headers()))) return null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
  return (
    <span
      className="hidden rounded-full bg-orange-500/20 px-3 py-1 text-orange-200 sm:inline"
      data-testid="demo-badge"
    >
      Modo demo
    </span>
  );
}
