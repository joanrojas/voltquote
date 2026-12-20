import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkRoadmap,
  formatAgentBrief,
  listReady,
  loadRoadmap,
  renderHtml,
  routeTask,
} from "../scripts/roadmap.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(repoRoot, "scripts", "roadmap.mjs");

function runCli(args, root = repoRoot) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, VOLTQUOTE_ROADMAP_ROOT: root },
  });
}

function writeFixture(mutator) {
  const root = mkdtempSync(join(tmpdir(), "voltquote-roadmap-"));
  mkdirSync(join(root, "roadmap"), { recursive: true });
  cpSync(join(repoRoot, "roadmap", "BACKLOG.schema.json"), join(root, "roadmap", "BACKLOG.schema.json"));
  const backlog = JSON.parse(readFileSync(join(repoRoot, "roadmap", "BACKLOG.json"), "utf8"));
  mutator(backlog);
  writeFileSync(join(root, "roadmap", "BACKLOG.json"), `${JSON.stringify(backlog, null, 2)}\n`);
  writeFileSync(join(root, "roadmap", "Mapa_VoltQuote.html"), renderHtml(backlog));
  return { root, backlog };
}

describe("roadmap check", () => {
  it("accepts the committed VoltQuote backlog graph", () => {
    const result = checkRoadmap(repoRoot);
    assert.equal(result.ok, true, result.errors.join("\n"));
    const cliResult = runCli(["check"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /roadmap check OK/);
  });

  it("detects circular dependencies", () => {
    const { root } = writeFixture((backlog) => {
      const schema = backlog.tasks.find((task) => task.id === "W1-SCHEMA");
      schema.depends_on = ["W1-WEB"];
    });
    const result = checkRoadmap(root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes("circular dependency")));
    const cliResult = runCli(["check"], root);
    assert.notEqual(cliResult.status, 0);
    assert.match(cliResult.stderr, /circular dependency/);
  });

  it("rejects done tasks with empty evidence", () => {
    const { root } = writeFixture((backlog) => {
      const task = backlog.tasks.find((item) => item.id === "W1-SCHEMA");
      task.evidence = [];
    });
    const result = checkRoadmap(root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes("done tasks require non-empty evidence")));
  });

  it("rejects unknown gate references", () => {
    const { root } = writeFixture((backlog) => {
      const task = backlog.tasks.find((item) => item.id === "P1-TENANT");
      task.gates = ["NO-SUCH-GATE"];
    });
    const result = checkRoadmap(root);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.includes("unknown gate NO-SUCH-GATE")));
  });
});

describe("roadmap ready/route/show", () => {
  it("lists ready tasks and gated tasks separately", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const { ready, gated } = listReady(backlog);
    assert.equal(ready.length, 0);
    assert.equal(gated.length, 0);

    const cliResult = runCli(["ready"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /Ready tasks:/);
    assert.match(cliResult.stdout, /Unblocked by code, waiting on gates:/);

    const { backlog: unlocked } = writeFixture((draft) => {
      draft.tasks.find((task) => task.id === "W2-E2E").status = "done";
      draft.tasks.find((task) => task.id === "W2-E2E").evidence = [
        "https://github.com/joanrojas/voltquote/pull/7",
      ];
      draft.gates.find((gate) => gate.id === "PILOT-DISTRIBUTOR").status = "confirmed";
      draft.gates.find((gate) => gate.id === "PILOT-DISTRIBUTOR").record =
        "fixture confirmation for ready() coverage";
    });
    const after = listReady(unlocked);
    assert.ok(after.ready.some((task) => task.id === "W2-UX"));
    assert.ok(!after.ready.some((task) => task.id === "P1-TENANT"));
  });

  it("computes the predecessor chain for a gated pilot task", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const route = routeTask(backlog, "P1-CATALOG");
    const ids = route.chain.map((task) => task.id);
    assert.ok(ids.includes("W1-SCHEMA"));
    assert.ok(ids.includes("W2-SIGNOFF"));
    assert.ok(ids.includes("P1-TENANT"));
    assert.equal(ids.at(-1), "P1-CATALOG");
    assert.ok(route.remaining.some((task) => task.id === "W2-E2E"));
    assert.ok(route.pending_gates.includes("PILOT-DISTRIBUTOR"));

    const cliResult = runCli(["route", "P1-CATALOG"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /Route to P1-CATALOG/);
    assert.match(cliResult.stdout, /PILOT-DISTRIBUTOR/);
  });

  it("prints a self-contained agent brief", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const brief = formatAgentBrief(backlog, "W2-UX");
    assert.match(brief, /Agent brief: W2-UX/);
    assert.match(brief, /AGENTS\.md/);
    assert.match(brief, /## Acceptance/);
    assert.match(brief, /## Rollback/);
    assert.match(brief, /Zero LLM|packages\/pricing|HALF_UP/);

    const cliResult = runCli(["show", "W2-UX"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.equal(cliResult.stdout, brief);
  });
});

describe("roadmap render", () => {
  it("is deterministic and matches the committed HTML viewer", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const first = renderHtml(backlog);
    const second = renderHtml(backlog);
    assert.equal(first, second);
    assert.match(first, /Content-Security-Policy/);
    assert.match(first, /default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'/);
    assert.match(first, /Copy Agent Brief/);
    assert.doesNotMatch(first, /https:\/\/cdn\./);
    assert.doesNotMatch(first, /fonts\.googleapis/);

    const committed = readFileSync(join(repoRoot, "roadmap", "Mapa_VoltQuote.html"), "utf8");
    assert.equal(committed, first);

    const cliResult = runCli(["render"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    const rerendered = readFileSync(join(repoRoot, "roadmap", "Mapa_VoltQuote.html"), "utf8");
    assert.equal(rerendered, first);
  });
});
