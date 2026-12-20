import type { AuditEvent } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import type { IdempotencyRecord, StoredRfq } from "./types";

export interface MemoryStore {
  rfqs: Map<string, StoredRfq>;
  goldenIndex: Map<string, string>;
  audit: AuditEvent[];
  idempotency: Map<string, IdempotencyRecord>;
  folioSeq: number;
  seeded: boolean;
}

const globalStore = globalThis as typeof globalThis & { __voltquoteStore?: MemoryStore };

export function getStore(): MemoryStore {
  if (!globalStore.__voltquoteStore) {
    globalStore.__voltquoteStore = {
      rfqs: new Map(),
      goldenIndex: new Map(),
      audit: [],
      idempotency: new Map(),
      folioSeq: 1,
      seeded: false,
    };
  }
  return globalStore.__voltquoteStore;
}

export function resetStore() {
  globalStore.__voltquoteStore = {
    rfqs: new Map(),
    goldenIndex: new Map(),
    audit: [],
    idempotency: new Map(),
    folioSeq: 1,
    seeded: false,
  };
}

export function nextFolio(): string {
  const store = getStore();
  const n = store.folioSeq++;
  return `COT-2026-${String(n).padStart(4, "0")}`;
}

export function appendAudit(event: AuditEvent) {
  getStore().audit.push(Object.freeze({ ...event, payload: { ...event.payload } }));
}

export function listAudit(distributorId = SANDBOX_DISTRIBUTOR_ID): AuditEvent[] {
  return getStore().audit.filter((event) => event.distributor_id === distributorId);
}

export function idempotencyKey(distributorId: string, route: string, key: string): string {
  return `${distributorId}::${route}::${key}`;
}
