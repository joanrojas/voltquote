"use client";

import { FormEvent, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { ActionButton } from "@/components/ui/action-button";
import { AlertBanner } from "@/components/ui/feedback";

interface TeamPerson {
  id: string;
  email: string;
  full_name: string;
  role: "OWNER" | "SUPERVISOR" | "REP" | "ADMIN";
  max_discount_override_pct: number;
  active: boolean;
}

interface AuditRow {
  id: string;
  action: string;
  created_at: string;
  actor_name: string;
}

const ROLE_LABEL: Record<TeamPerson["role"], string> = {
  OWNER: "Dueño",
  SUPERVISOR: "Supervisor",
  REP: "Vendedor",
  ADMIN: "Administrador",
};

export function TeamDirectory() {
  const [people, setPeople] = useState<TeamPerson[]>([]);
  const [events, setEvents] = useState<AuditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState<TeamPerson["role"]>("REP");
  const [discount, setDiscount] = useState("0");

  async function reload() {
    const team = await api<{ people: TeamPerson[] }>("/api/auth/team");
    setPeople(team.people);
    const audit = await api<{ events: AuditRow[] }>("/api/auth/audit");
    setEvents(audit.events);
  }

  useEffect(() => {
    reload().catch((caught) => {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo cargar el equipo. Recarga la página.");
    });
  }, []);

  async function onAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/team", {
        method: "POST",
        body: JSON.stringify({
          email,
          full_name: fullName,
          role,
          max_discount_override_pct: Number(discount),
        }),
      });
      setEmail("");
      setFullName("");
      setRole("REP");
      setDiscount("0");
      await reload();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo agregar a la persona. Revisa los datos e inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function onSave(person: TeamPerson, nextRole: TeamPerson["role"], nextDiscount: string) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/team", {
        method: "PATCH",
        body: JSON.stringify({
          user_id: person.id,
          role: nextRole,
          max_discount_override_pct: Number(nextDiscount),
        }),
      });
      await reload();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo guardar el cambio. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  async function onRemove(person: TeamPerson) {
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/team", {
        method: "DELETE",
        body: JSON.stringify({ user_id: person.id }),
      });
      await reload();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "";
      setError(message || "No se pudo quitar el acceso. Inténtalo de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-testid="equipo-page">
      <h2 className="text-2xl font-semibold">Equipo</h2>
      <p className="mt-2 text-sm text-slate-600">
        Agrega personas, cambia su rol y su límite de descuento, o quita el acceso al momento.
      </p>
      {error ? (
        <div className="mt-4">
          <AlertBanner>{error}</AlertBanner>
        </div>
      ) : null}

      <form className="mt-6 grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2" onSubmit={onAdd}>
        <label className="text-sm font-medium text-slate-700">
          Nombre
          <input
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-base"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
            disabled={busy}
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Correo
          <input
            type="email"
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-base"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={busy}
          />
        </label>
        <label className="text-sm font-medium text-slate-700">
          Rol
          <select
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-base"
            value={role}
            onChange={(event) => setRole(event.target.value as TeamPerson["role"])}
            disabled={busy}
          >
            <option value="REP">Vendedor</option>
            <option value="SUPERVISOR">Supervisor</option>
            <option value="OWNER">Dueño</option>
          </select>
        </label>
        <label className="text-sm font-medium text-slate-700">
          Límite de descuento %
          <input
            type="number"
            min={0}
            max={99}
            step="0.01"
            className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-base"
            value={discount}
            onChange={(event) => setDiscount(event.target.value)}
            disabled={busy}
          />
        </label>
        <ActionButton type="submit" className="sm:col-span-2" busy={busy} busyLabel="Guardando…" disabled={!email.trim() || !fullName.trim()}>
          Agregar persona
        </ActionButton>
      </form>

      <ul className="mt-6 space-y-3" data-testid="equipo-list">
        {people.map((person) => (
          <TeamRow key={person.id} person={person} busy={busy} onSave={onSave} onRemove={onRemove} />
        ))}
      </ul>

      <section className="mt-8" data-testid="equipo-audit">
        <h3 className="text-lg font-semibold">Actividad reciente</h3>
        {events.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">Todavía no hay movimientos registrados.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {events.map((event) => (
              <li key={event.id} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <span className="font-medium">{event.actor_name}</span>
                <span className="text-slate-600"> · {event.action}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function TeamRow({
  person,
  busy,
  onSave,
  onRemove,
}: {
  person: TeamPerson;
  busy: boolean;
  onSave: (person: TeamPerson, role: TeamPerson["role"], discount: string) => Promise<void>;
  onRemove: (person: TeamPerson) => Promise<void>;
}) {
  const [role, setRole] = useState(person.role);
  const [discount, setDiscount] = useState(String(person.max_discount_override_pct));

  useEffect(() => {
    setRole(person.role);
    setDiscount(String(person.max_discount_override_pct));
  }, [person.role, person.max_discount_override_pct]);

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-4" data-testid={`equipo-person-${person.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{person.full_name}</p>
          <p className="text-sm text-slate-600">{person.email}</p>
          <p className="text-xs text-slate-500">{person.active ? ROLE_LABEL[person.role] : "Sin acceso"}</p>
        </div>
        {person.active ? (
          <ActionButton variant="danger" disabled={busy} onClick={() => onRemove(person)}>
            Quitar acceso
          </ActionButton>
        ) : null}
      </div>
      {person.active ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <select
            className="rounded-lg border border-slate-300 p-2 text-base"
            value={role}
            onChange={(event) => setRole(event.target.value as TeamPerson["role"])}
            disabled={busy}
            aria-label={`Rol de ${person.full_name}`}
          >
            <option value="REP">Vendedor</option>
            <option value="SUPERVISOR">Supervisor</option>
            <option value="OWNER">Dueño</option>
          </select>
          <input
            type="number"
            min={0}
            max={99}
            step="0.01"
            className="rounded-lg border border-slate-300 p-2 text-base"
            value={discount}
            onChange={(event) => setDiscount(event.target.value)}
            disabled={busy}
            aria-label={`Límite de descuento de ${person.full_name}`}
          />
          <ActionButton variant="secondary" disabled={busy} onClick={() => onSave(person, role, discount)}>
            Guardar
          </ActionButton>
        </div>
      ) : null}
    </li>
  );
}
