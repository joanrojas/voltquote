#!/usr/bin/env node
/**
 * Deterministic AGENTS.md contract lint. Zero external dependencies.
 * Fails if required operating-contract files or invariant sections are missing.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

const files = {
  agents: "AGENTS.md",
  cursorRule: ".cursor/rules/agents-md-always.mdc",
  prTemplate: ".github/pull_request_template.md",
};

const required = {
  [files.agents]: [
    "Repo & Architecture Map",
    "packages/schema",
    "packages/pricing",
    "packages/sandbox",
    "services/ai-matching",
    "services/erp-connectors",
    "agents/windows-sync-agent",
    "app/",
    "src/",
    "scripts/",
    "roadmap/",
    "tests/",
    "https://voltquote-hazel.vercel.app",
    "Non-Negotiable Domain Invariants",
    "Zero LLM Math",
    "Decimal/centavos",
    "16% IVA",
    "USD/MXN",
    "RLL100",
    "CAR1000",
    "PZA",
    "48h copper",
    "margin floors",
    "One-Hop Enrichment",
    "BrandEquivalent",
    "Tenant Isolation & Security Baseline",
    "voltquote_app",
    "SET app.distributor_id",
    "fail-closed",
    "distributor_id",
    "client IP",
    "5 MB",
    "Content-Length",
    "actor_id",
    "PII",
    "Hard Electrical Safety",
    "Square D QO",
    "Siemens QP",
    "ABB SH200",
    "Eaton BR",
    "NOM-001-SEDE",
    "0%",
    "ERP & Channel Boundaries",
    "price_updated_at",
    "synced_at",
    "WON",
    "CFDI 4.0",
    "WhatsApp Business Cloud API",
    "Engineering & Quality Rules",
    "Deterministic scripts",
    "Zod",
    "401",
    "1-Bug = 1-Regression Test",
    "next start",
    "Spanish",
    "PR, Merge Train & QA-Approved Auto-Merge Protocol",
    "qa-approved",
    "needs-human-review",
    "do-not-merge",
    ".github/workflows/auto-merge.yml",
    "Fast Checks",
    "CI Gate",
    "Postgres & RLS",
    "Playwright E2E",
    "Go Windows Sync Agent",
    "Draft-first PR & batched QA review protocol",
    "/ready-for-qa",
    "scripts/ci-path-filter.mjs",
    "npm run typecheck",
    "npm test",
    "npm run lint:migrations",
    "npm run eval",
    "npm run test:e2e",
    "node scripts/check-agents-md.mjs",
    "src/lib/pin-rate-limit.ts",
    "src/lib/viewer-identity.ts",
    "Structured Roadmap & Gates",
    "roadmap/BACKLOG.json",
    "npm run roadmap -- ready",
    "npm run roadmap:check",
    "Anti-Drift & Fresh-Eyes Protocols",
    "Fresh-Eyes Audit",
    "re-read",
  ],
  [files.cursorRule]: [
    "alwaysApply: true",
    "description:",
    "Read `AGENTS.md` in full",
    "Zero LLM math",
    "One-hop enrichment",
    "voltquote_app",
    "SET app.distributor_id",
    "5 MB",
    "Content-Length",
    "actor_id",
    "NOM-001-SEDE",
    "WON",
    "CFDI 4.0",
    "WhatsApp Business Cloud API",
    "needs-human-review",
    "qa-approved",
  ],
  [files.prTemplate]: [
    "AGENTS.md compliance",
    "Zero LLM math",
    "One-hop enrichment",
    "distributor_id",
    "5 MB",
    "Content-Length",
    "actor_id",
    "NOM-001-SEDE",
    "WON",
    "CFDI 4.0",
    "WhatsApp Business Cloud API",
    "1-Bug = 1-Regression Test",
    "npm run typecheck",
    "npm test",
    "npm run lint:migrations",
    "npm run lint:agents",
    "npm run eval",
    "npm run test:e2e",
    "needs-human-review",
    "qa-approved",
    "packages/pricing",
    "AGENTS.md",
    ".github/workflows/",
    "Fast Checks",
    "CI Gate",
    "/ready-for-qa",
  ],
};

const failures = [];

const githubDir = join(repoRoot, ".github");
const githubEntries = existsSync(githubDir) ? readdirSync(githubDir) : [];
if (githubEntries.includes("PULL_REQUEST_TEMPLATE.md")) {
  failures.push(
    "duplicate PR template: remove .github/PULL_REQUEST_TEMPLATE.md and keep only .github/pull_request_template.md (case-insensitive filesystems collide)",
  );
}
if (!githubEntries.includes("pull_request_template.md")) {
  failures.push("missing file: .github/pull_request_template.md");
}

for (const relativePath of Object.values(files)) {
  const absolutePath = join(repoRoot, relativePath);
  if (!existsSync(absolutePath)) {
    failures.push(`missing file: ${relativePath}`);
    continue;
  }
  const contents = readFileSync(absolutePath, "utf8");
  const haystack = contents.toLowerCase();
  if (relativePath === files.cursorRule) {
    if (!/^---\r?\n[\s\S]*?\nalwaysApply:\s*true\r?\n[\s\S]*?---/m.test(contents)) {
      failures.push(`${relativePath}: frontmatter must set alwaysApply: true`);
    }
    if (!/^---\r?\n[\s\S]*?^description:\s*\S+/m.test(contents)) {
      failures.push(`${relativePath}: frontmatter must include a description`);
    }
  }
  for (const needle of required[relativePath]) {
    if (!haystack.includes(needle.toLowerCase())) {
      failures.push(`${relativePath}: missing required text: ${needle}`);
    }
  }
}

if (failures.length > 0) {
  console.error("AGENTS.md contract lint failed:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log(
  `AGENTS.md contract lint OK (${Object.values(files).length} files, ${Object.values(required).reduce((n, list) => n + list.length, 0)} required markers).`,
);
