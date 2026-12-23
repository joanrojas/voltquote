import { SANDBOX_DISTRIBUTOR_ID, USER_ROLES, type UserRole } from "@voltquote/schema";
import { isDemoActorId } from "./demo-session";
import { ApiError } from "./errors";
import { SANDBOX_REP_ID, SANDBOX_SUPERVISOR_ID, TENANT_B_ID, type AppUser } from "./types";

const LOCAL_DEV_ACTOR_ID = "local-dev";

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
  distributor_id?: unknown;
  full_name?: unknown;
  role?: unknown;
  active?: unknown;
  max_discount_override_pct?: unknown;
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
  const userId = typeof raw.user_id === "string" ? raw.user_id.trim() : "";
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

export function listDirectoryPeople(): DirectoryPerson[] {
  const extras = envDirectoryPeople();
  const unique = new Map<string, DirectoryPerson>();
  for (const person of [...BUILTIN_DIRECTORY, ...extras]) {
    unique.set(`${person.distributor_id}::${person.id}`, person);
  }
  return [...unique.values()];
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
  const seller = BUILTIN_DIRECTORY.find((person) => person.id === SANDBOX_REP_ID);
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
