import type { AuditEvent } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import {
  MAX_STORED_AUDIT_EVENTS,
  MAX_STORED_IDEMPOTENCY_KEYS,
  MAX_STORED_SANDBOX_RFQS,
} from "./upload-limits";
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
  const store = getStore();
  store.audit.push(Object.freeze({ ...event, payload: { ...event.payload } }));
  if (store.audit.length > MAX_STORED_AUDIT_EVENTS) {
    store.audit.splice(0, store.audit.length - MAX_STORED_AUDIT_EVENTS);
  }
}

export function boundStoredQuotes(): void {
  const store = getStore();
  if (store.rfqs.size <= MAX_STORED_SANDBOX_RFQS) return;
  const extras = [...store.rfqs.values()]
    .filter((stored) => !stored.golden_rfq_id)
    .sort((a, b) => a.rfq.received_at.localeCompare(b.rfq.received_at));
  while (store.rfqs.size > MAX_STORED_SANDBOX_RFQS && extras.length > 0) {
    const victim = extras.shift()!;
    store.rfqs.delete(victim.rfq.id);
  }
}

export function listAudit(distributorId = SANDBOX_DISTRIBUTOR_ID): AuditEvent[] {
  return getStore().audit.filter((event) => event.distributor_id === distributorId);
}

export function idempotencyKey(distributorId: string, route: string, key: string): string {
  return `${distributorId}::${route}::${key}`;
}

export function boundIdempotencyRecords(now = Date.now()): void {
  const store = getStore();
  for (const [key, record] of store.idempotency) {
    if (now - record.created_at > 24 * 3_600_000) {
      store.idempotency.delete(key);
    }
  }
  if (store.idempotency.size <= MAX_STORED_IDEMPOTENCY_KEYS) return;
  const extras = [...store.idempotency.entries()].sort((a, b) => a[1].created_at - b[1].created_at);
  while (store.idempotency.size > MAX_STORED_IDEMPOTENCY_KEYS && extras.length > 0) {
    const victim = extras.shift()!;
    store.idempotency.delete(victim[0]);
  }
}
