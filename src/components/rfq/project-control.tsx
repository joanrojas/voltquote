"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import { api, newIdempotencyKey } from "@/lib/api-client";
import { requestTitle } from "@/lib/plain-copy";
import type { RfqWorkspaceResponse } from "@/lib/types";

/** Shows the obra and, while the quote is a draft, lets the rep correct it. */
export function ProjectControl({ data }: { data: RfqWorkspaceResponse }) {
  const queryClient = useQueryClient();
  const rfqId = data.rfq.id;
  const [name, setName] = useState<string | null>(null);

  const rename = useMutation({
    mutationFn: (project_name: string) =>
      api<RfqWorkspaceResponse>(`/api/rfqs/${rfqId}/project`, {
        method: "PATCH",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: JSON.stringify({ expected_quote_version: data.quote.version, project_name }),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] }),
        queryClient.invalidateQueries({ queryKey: ["rfqs"] }),
      ]);
      setName(null);
    },
    onError: async (error: Error & { status?: number }) => {
      if (error.status === 409) await queryClient.invalidateQueries({ queryKey: ["rfq", rfqId] });
    },
  });

  const draft = data.quote.status === "DRAFT";
  if (name === null || !draft) {
    if (!data.project_name && !draft) return null;
    return (
      <span className="flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5">
        {data.project_name ? `Obra: ${requestTitle(data.project_name)}` : "Sin obra"}
        {draft ? (
          <button
            type="button"
            className="text-copper-700 underline"
            onClick={() => {
              rename.reset();
              setName(requestTitle(data.project_name ?? ""));
            }}
          >
            Editar obra
          </button>
        ) : null}
      </span>
    );
  }

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !rename.isPending) rename.mutate(name.trim());
      }}
    >
      <input
        className="w-56 rounded border border-slate-300 px-2 py-1 text-xs"
        aria-label="Nombre de la obra"
        maxLength={160}
        autoFocus
        value={name}
        disabled={rename.isPending}
        onChange={(event) => setName(event.target.value)}
      />
      <ActionButton
        type="submit"
        variant="secondary"
        className="px-2 py-1 text-xs"
        disabled={!name.trim()}
        busy={rename.isPending}
        busyLabel="Guardando…"
      >
        Guardar
      </ActionButton>
      <ActionButton
        type="button"
        variant="secondary"
        className="px-2 py-1 text-xs"
        disabled={rename.isPending}
        onClick={() => setName(null)}
      >
        Cancelar
      </ActionButton>
      {rename.error ? (
        <span role="alert" className="text-rose-800">
          {(rename.error as Error).message || "No se pudo guardar la obra. Reintenta."}
        </span>
      ) : null}
    </form>
  );
}
