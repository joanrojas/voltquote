import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SANDBOX_DISTRIBUTOR_ID, USER_ROLES, type UserRole } from "@voltquote/schema";
import { isDemoActorId, provisionSupabaseAuthUser } from "./demo-session";
import { ApiError } from "./errors";
import { postgresStoreEnabled, sandboxStoreDir, withAmbientClient } from "./store";
import { SANDBOX_REP_ID, SANDBOX_SUPERVISOR_ID, TENANT_B_ID, type AppUser } from "./types";

const LOCAL_DEV_ACTOR_ID = "local-dev";
const TEAM_SNAPSHOT_KEY = "team_directory";

export interface DirectoryActor {
  actor_id: string;
  email: string;
  viewer_mode: "hosted" | "local_dev";
  simulated: boolean;
}

export const SANDBOX_OWNER_ID = "00000000-0000-4000-8000-000000000103";
export const SANDBOX_INACTIVE_ID = "00000000-0000-4000-8000-000000000104";
export const TENANT_B_REP_ID = "00000000-0000-4000-8000-000000000199";

const UNAUTHENTICATED_MESSAGE = "Inicia sesión para continuar";

export interface DirectoryPerson extends AppUser {
  active: boolean;
  identity_subs: string[];
}

interface DirectoryRecordInput {
  email?: unknown;
  identity_sub?: unknown;
  identity_subs?: unknown;
  user_id?: unknown;
  id?: unknown;
  distributor_id?: unknown;
  full_name?: unknown;
  role?: unknown;
  active?: unknown;
  max_discount_override_pct?: unknown;
}

interface TeamOverlay {
  revision: number;
  people: DirectoryPerson[];
}

const BUILTIN_DIRECTORY: DirectoryPerson[] = [
  {
    id: SANDBOX_REP_ID,
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    email: "ventas@norte.demo",
    full_name: "Mariana Ventas Internas",
    role: "REP",
    max_discount_override_pct: 3,
    active: true,
    identity_subs: [],
  },
  {
    id: SANDBOX_SUPERVISOR_ID,
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    email: "supervisor@norte.demo",
    full_name: "Carlos Supervisor",
    role: "SUPERVISOR",
    max_discount_override_pct: 15,
    active: true,
    identity_subs: [],
  },
  {
    id: SANDBOX_OWNER_ID,
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    email: "dueno@norte.demo",
    full_name: "Elena Dueña",
    role: "OWNER",
    max_discount_override_pct: 25,
    active: true,
    identity_subs: [],
  },
  {
    id: SANDBOX_INACTIVE_ID,
    distributor_id: SANDBOX_DISTRIBUTOR_ID,
    email: "inactivo@norte.demo",
    full_name: "Persona Inactiva",
    role: "REP",
    max_discount_override_pct: 0,
    active: false,
    identity_subs: [],
  },
  {
    id: TENANT_B_REP_ID,
    distributor_id: TENANT_B_ID,
    email: "otro@tenant.demo",
    full_name: "Usuario de la otra distribuidora",
    role: "REP",
    max_discount_override_pct: 0,
    active: true,
    identity_subs: [],
  },
];

const overlays = new Map<string, TeamOverlay>();
const loadInflight = new Map<string, Promise<void>>();

function unauthenticated(): never {
  throw new ApiError(401, "UNAUTHENTICATED", UNAUTHENTICATED_MESSAGE);
}

export function normalizeIdentityEmail(email: string | null | undefined): string {
  return email?.trim().toLowerCase() ?? "";
}

function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && (USER_ROLES as readonly string[]).includes(value);
}

function parseDirectoryRecord(raw: DirectoryRecordInput): DirectoryPerson | null {
  const email = typeof raw.email === "string" ? normalizeIdentityEmail(raw.email) : "";
  const userId =
    typeof raw.user_id === "string" ? raw.user_id.trim() : typeof raw.id === "string" ? raw.id.trim() : "";
  const distributorId = typeof raw.distributor_id === "string" ? raw.distributor_id.trim() : "";
  const fullName = typeof raw.full_name === "string" ? raw.full_name.trim() : "";
  if (!email || !userId || !distributorId || !fullName || !isUserRole(raw.role)) return null;
  const extraSubs = Array.isArray(raw.identity_subs)
    ? raw.identity_subs.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
  const identitySub = typeof raw.identity_sub === "string" ? raw.identity_sub.trim() : "";
  const maxDiscount =
    typeof raw.max_discount_override_pct === "number" && Number.isFinite(raw.max_discount_override_pct)
      ? raw.max_discount_override_pct
      : 0;
  return {
    id: userId,
    distributor_id: distributorId,
    email,
    full_name: fullName,
    role: raw.role,
    max_discount_override_pct: maxDiscount,
    active: raw.active !== false,
    identity_subs: [...(identitySub ? [identitySub] : []), ...extraSubs],
  };
}

/** Optional hosted directory. Invalid JSON fails closed: extra people are ignored. */
export function envDirectoryPeople(raw = process.env.VOLTQUOTE_USER_DIRECTORY): DirectoryPerson[] {
  const text = raw?.trim() ?? "";
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => (entry && typeof entry === "object" ? parseDirectoryRecord(entry as DirectoryRecordInput) : null))
      .filter((entry): entry is DirectoryPerson => entry !== null);
  } catch {
    return [];
  }
}

function clonePerson(person: DirectoryPerson): DirectoryPerson {
  return { ...person, identity_subs: [...person.identity_subs] };
}

function baseDirectoryPeople(): DirectoryPerson[] {
  const extras = envDirectoryPeople();
  const unique = new Map<string, DirectoryPerson>();
  for (const person of [...BUILTIN_DIRECTORY, ...extras]) {
    unique.set(`${person.distributor_id}::${person.id}`, clonePerson(person));
  }
  return [...unique.values()];
}

function knownDistributorIds(): string[] {
  const ids = new Set<string>([SANDBOX_DISTRIBUTOR_ID, TENANT_B_ID]);
  for (const person of baseDirectoryPeople()) ids.add(person.distributor_id);
  for (const id of overlays.keys()) ids.add(id);
  return [...ids];
}

function teamFilePath(distributorId: string): string {
  return join(sandboxStoreDir(), `team-directory-${distributorId}.json`);
}

function parseOverlay(raw: unknown): TeamOverlay | null {
  if (!raw || typeof raw !== "object") return null;
  const revision = (raw as { revision?: unknown }).revision;
  const peopleRaw = (raw as { people?: unknown }).people;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) return null;
  if (!Array.isArray(peopleRaw)) return null;
  const people = peopleRaw
    .map((entry) => (entry && typeof entry === "object" ? parseDirectoryRecord(entry as DirectoryRecordInput) : null))
    .filter((entry): entry is DirectoryPerson => entry !== null);
  return { revision, people };
}

function teamPostgresEnabled(): boolean {
  try {
    return postgresStoreEnabled();
  } catch {
    return false;
  }
}

async function readOverlay(distributorId: string): Promise<TeamOverlay | null> {
  if (teamPostgresEnabled()) {
    return withAmbientClient(distributorId, async (client) => {
      const result = await client.query<{ payload: unknown }>(
        "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = $2",
        [distributorId, TEAM_SNAPSHOT_KEY],
      );
      return parseOverlay(result.rows[0]?.payload ?? null);
    });
  }
  const path = teamFilePath(distributorId);
  if (!existsSync(path)) return null;
  try {
    const overlay = parseOverlay(JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (!overlay) {
      throw new ApiError(
        503,
        "TEAM_DIRECTORY_UNREADABLE",
        "No pudimos leer el equipo. Recarga la página; no abrimos accesos que no están al día.",
      );
    }
    return overlay;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      "TEAM_DIRECTORY_UNREADABLE",
      "No pudimos leer el equipo. Recarga la página; no abrimos accesos que no están al día.",
    );
  }
}

export async function writeTeamDirectoryOverlay(distributorId: string, overlay: TeamOverlay): Promise<void> {
  if (teamPostgresEnabled()) {
    await withAmbientClient(distributorId, async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`voltquote-team:${distributorId}`]);
      const current = await client.query<{ payload: unknown }>(
        "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = $2 FOR UPDATE",
        [distributorId, TEAM_SNAPSHOT_KEY],
      );
      const existing = parseOverlay(current.rows[0]?.payload ?? null);
      if (!existing) {
        const inserted = await client.query(
          `INSERT INTO workspace_snapshot (distributor_id, snapshot_key, payload, updated_at)
           VALUES ($1, $2, $3::jsonb, NOW())
           ON CONFLICT (distributor_id, snapshot_key) DO NOTHING
           RETURNING snapshot_key`,
          [distributorId, TEAM_SNAPSHOT_KEY, JSON.stringify(overlay)],
        );
        if (inserted.rowCount !== 1) {
          throw new ApiError(
            409,
            "STALE_STORE_REVISION",
            "Alguien más actualizó el equipo al mismo tiempo. Recarga la página e inténtalo de nuevo.",
          );
        }
        return;
      }
      if (existing.revision !== overlay.revision - 1) {
        throw new ApiError(
          409,
          "STALE_STORE_REVISION",
          "Alguien más actualizó el equipo al mismo tiempo. Recarga la página e inténtalo de nuevo.",
        );
      }
      const updated = await client.query(
        `UPDATE workspace_snapshot
         SET payload = $3::jsonb, updated_at = NOW()
         WHERE distributor_id = $1 AND snapshot_key = $2
           AND COALESCE((payload->>'revision')::int, 0) = $4
         RETURNING snapshot_key`,
        [distributorId, TEAM_SNAPSHOT_KEY, JSON.stringify(overlay), existing.revision],
      );
      if (updated.rowCount !== 1) {
        throw new ApiError(
          409,
          "STALE_STORE_REVISION",
          "Alguien más actualizó el equipo al mismo tiempo. Recarga la página e inténtalo de nuevo.",
        );
      }
    });
    return;
  }
  const dir = sandboxStoreDir();
  mkdirSync(dir, { recursive: true });
  const path = teamFilePath(distributorId);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(overlay));
  renameSync(tmp, path);
}

async function loadDistributorOverlay(distributorId: string): Promise<void> {
  const inflight = loadInflight.get(distributorId);
  if (inflight) {
    await inflight;
    return;
  }
  const run = (async () => {
    const overlay = await readOverlay(distributorId);
    if (overlay) overlays.set(distributorId, overlay);
  })();
  loadInflight.set(distributorId, run);
  try {
    await run;
  } finally {
    loadInflight.delete(distributorId);
  }
}

/** Load owner-managed team overlays before identity resolution. */
export async function ensureTeamDirectoryLoaded(): Promise<void> {
  await Promise.all(knownDistributorIds().map((distributorId) => loadDistributorOverlay(distributorId)));
}

export function listDirectoryPeople(): DirectoryPerson[] {
  const unique = new Map<string, DirectoryPerson>();
  for (const person of baseDirectoryPeople()) {
    unique.set(`${person.distributor_id}::${person.id}`, person);
  }
  for (const [distributorId, overlay] of overlays) {
    for (const key of [...unique.keys()]) {
      if (key.startsWith(`${distributorId}::`)) unique.delete(key);
    }
    for (const person of overlay.people) {
      unique.set(`${person.distributor_id}::${person.id}`, clonePerson(person));
    }
  }
  return [...unique.values()];
}

export function listTeamPeople(distributorId: string): DirectoryPerson[] {
  return listDirectoryPeople()
    .filter((person) => person.distributor_id === distributorId)
    .map(clonePerson)
    .sort((left, right) => left.full_name.localeCompare(right.full_name, "es"));
}

export function directoryPersonById(distributorId: string, userId: string): DirectoryPerson | null {
  return listDirectoryPeople().find((person) => person.distributor_id === distributorId && person.id === userId) ?? null;
}

export function directoryDisplayName(distributorId: string, userId: string | null | undefined): string | null {
  if (!userId) return null;
  return directoryPersonById(distributorId, userId)?.full_name ?? null;
}

export function findDirectoryPersonByEmail(email: string): DirectoryPerson | null {
  const normalized = normalizeIdentityEmail(email);
  if (!normalized) return null;
  return listDirectoryPeople().find((person) => normalizeIdentityEmail(person.email) === normalized) ?? null;
}

function findDirectoryPerson(actor: Pick<DirectoryActor, "actor_id" | "email">): DirectoryPerson | null {
  const people = listDirectoryPeople();
  const sub = actor.actor_id.trim();
  const email = normalizeIdentityEmail(actor.email);
  const bySub = people.find((person) => person.identity_subs.includes(sub));
  if (bySub) return bySub;
  if (!email) return null;
  return people.find((person) => normalizeIdentityEmail(person.email) === email) ?? null;
}

function demoSeller(): DirectoryPerson {
  const seller = listDirectoryPeople().find((person) => person.id === SANDBOX_REP_ID);
  if (!seller) unauthenticated();
  return seller;
}

function isDemoTenantActor(actor: DirectoryActor): boolean {
  return isDemoActorId(actor.actor_id);
}

function isLocalDevActor(actor: DirectoryActor): boolean {
  return actor.actor_id === LOCAL_DEV_ACTOR_ID || actor.simulated || actor.viewer_mode === "local_dev";
}

/**
 * Map a verified viewer to an active directory person.
 * Demo cookies and local development stay on the demo tenant seller.
 * Hosted identities never inherit the demo seller unless they match the directory.
 */
export function resolveDirectoryMember(actor: DirectoryActor): AppUser {
  if (isDemoTenantActor(actor)) {
    const seller = demoSeller();
    if (seller.distributor_id !== SANDBOX_DISTRIBUTOR_ID) unauthenticated();
    if (!seller.active) unauthenticated();
    return seller;
  }

  const matched = findDirectoryPerson(actor);
  if (matched) {
    if (!matched.active) unauthenticated();
    return matched;
  }

  if (isLocalDevActor(actor)) {
    return demoSeller();
  }

  unauthenticated();
}

export function assertActiveMember(actor: DirectoryActor): AppUser {
  return resolveDirectoryMember(actor);
}

export function publicDirectoryUser(person: AppUser): AppUser {
  return {
    id: person.id,
    distributor_id: person.distributor_id,
    email: person.email,
    full_name: person.full_name,
    role: person.role,
    max_discount_override_pct: person.max_discount_override_pct,
  };
}

export function publicTeamPerson(person: DirectoryPerson) {
  return {
    id: person.id,
    email: person.email,
    full_name: person.full_name,
    role: person.role,
    max_discount_override_pct: person.max_discount_override_pct,
    active: person.active,
  };
}

function currentTenantPeople(distributorId: string): DirectoryPerson[] {
  const overlay = overlays.get(distributorId);
  if (overlay) return overlay.people.map(clonePerson);
  return baseDirectoryPeople()
    .filter((person) => person.distributor_id === distributorId)
    .map(clonePerson);
}

function assertDiscountLimit(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value >= 100) {
    throw new ApiError(400, "VALIDATION_ERROR", "El límite de descuento debe estar entre 0 y 99.99.");
  }
  return value;
}

function assertAssignableRole(role: UserRole): UserRole {
  if (role !== "REP" && role !== "SUPERVISOR" && role !== "OWNER") {
    throw new ApiError(400, "VALIDATION_ERROR", "El rol debe ser vendedor, supervisor o dueño.");
  }
  return role;
}

async function saveTenantPeople(distributorId: string, people: DirectoryPerson[]): Promise<DirectoryPerson[]> {
  const previous = overlays.get(distributorId);
  const overlay: TeamOverlay = {
    revision: (previous?.revision ?? 0) + 1,
    people: people.map(clonePerson),
  };
  await writeTeamDirectoryOverlay(distributorId, overlay);
  overlays.set(distributorId, overlay);
  return overlay.people.map(clonePerson);
}

export async function addTeamPerson(
  distributorId: string,
  input: { email: string; full_name: string; role: UserRole; max_discount_override_pct: number },
): Promise<DirectoryPerson> {
  await ensureTeamDirectoryLoaded();
  const email = normalizeIdentityEmail(input.email);
  const fullName = input.full_name.trim();
  if (!email || !email.includes("@")) {
    throw new ApiError(400, "VALIDATION_ERROR", "Ingresa un correo válido.");
  }
  if (fullName.length < 2) {
    throw new ApiError(400, "VALIDATION_ERROR", "Ingresa el nombre de la persona.");
  }
  const existing = findDirectoryPersonByEmail(email);
  if (existing) {
    throw new ApiError(409, "TEAM_EMAIL_TAKEN", "No se puede agregar ese correo.");
  }
  await provisionSupabaseAuthUser(email);
  const person: DirectoryPerson = {
    id: randomUUID(),
    distributor_id: distributorId,
    email,
    full_name: fullName,
    role: assertAssignableRole(input.role),
    max_discount_override_pct: assertDiscountLimit(input.max_discount_override_pct),
    active: true,
    identity_subs: [],
  };
  await saveTenantPeople(distributorId, [...currentTenantPeople(distributorId), person]);
  return clonePerson(person);
}

export async function updateTeamPerson(
  distributorId: string,
  userId: string,
  patch: { role?: UserRole; max_discount_override_pct?: number; active?: boolean },
): Promise<DirectoryPerson> {
  await ensureTeamDirectoryLoaded();
  const people = currentTenantPeople(distributorId);
  const index = people.findIndex((person) => person.id === userId);
  if (index < 0) {
    throw new ApiError(404, "NOT_FOUND", "No encontramos a esa persona en tu equipo.");
  }
  const current = people[index]!;
  const next: DirectoryPerson = {
    ...current,
    role: patch.role ? assertAssignableRole(patch.role) : current.role,
    max_discount_override_pct:
      patch.max_discount_override_pct === undefined
        ? current.max_discount_override_pct
        : assertDiscountLimit(patch.max_discount_override_pct),
    active: patch.active ?? current.active,
  };
  if (current.role === "OWNER" && current.active && (next.role !== "OWNER" || !next.active)) {
    const otherOwners = people.filter((person) => person.id !== current.id && person.role === "OWNER" && person.active);
    if (otherOwners.length === 0) {
      throw new ApiError(422, "TEAM_LAST_OWNER", "Debe quedar al menos un dueño activo en el equipo.");
    }
  }
  people[index] = next;
  await saveTenantPeople(distributorId, people);
  return clonePerson(next);
}

export async function removeTeamPerson(distributorId: string, userId: string, actorUserId: string): Promise<DirectoryPerson> {
  if (userId === actorUserId) {
    throw new ApiError(422, "TEAM_SELF_REMOVE", "No puedes quitar tu propio acceso. Pide a otro dueño que lo haga.");
  }
  return updateTeamPerson(distributorId, userId, { active: false });
}

export async function bindTeamIdentitySub(email: string, actorId: string): Promise<void> {
  await ensureTeamDirectoryLoaded();
  const person = findDirectoryPersonByEmail(email);
  if (!person || !person.active) unauthenticated();
  if (person.identity_subs.includes(actorId)) return;
  const people = currentTenantPeople(person.distributor_id);
  const index = people.findIndex((entry) => entry.id === person.id);
  if (index < 0) unauthenticated();
  const current = people[index]!;
  people[index] = { ...current, identity_subs: [...current.identity_subs, actorId] };
  await saveTenantPeople(person.distributor_id, people);
}

export function resetTeamDirectory(): void {
  overlays.clear();
  loadInflight.clear();
  for (const distributorId of [SANDBOX_DISTRIBUTOR_ID, TENANT_B_ID]) {
    rmSync(teamFilePath(distributorId), { force: true });
  }
}
