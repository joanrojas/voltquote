import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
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
const fixtureRoots = [];

after(() => {
  for (const root of fixtureRoots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function runCli(args, root = repoRoot) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, VOLTQUOTE_ROADMAP_ROOT: root },
  });
}

function writeFixture(mutator) {
  const root = mkdtempSync(join(tmpdir(), "voltquote-roadmap-"));
  fixtureRoots.push(root);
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
    assert.deepEqual(ready.map((task) => task.id), ["EM-01", "EM-03", "WA-01"]);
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
    assert.ok(after.ready.some((task) => task.id === "EM-03"));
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
    assert.ok(route.remaining.some((task) => task.id === "EM-03"));
    assert.ok(!route.remaining.some((task) => task.id === "W2-UX"));
    assert.ok(!route.remaining.some((task) => task.id === "W2-E2E"));
    assert.ok(route.pending_gates.includes("PILOT-DISTRIBUTOR"));

    const cliResult = runCli(["route", "P1-CATALOG"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /Route to P1-CATALOG/);
    assert.match(cliResult.stdout, /PILOT-DISTRIBUTOR/);
  });

  it("reports unknown route dependencies instead of throwing TypeError", () => {
    const { backlog } = loadRoadmap(repoRoot);
    backlog.tasks.find((task) => task.id === "W1-PRICING").depends_on = ["NO-SUCH-TASK"];
    assert.throws(() => routeTask(backlog, "W1-PRICING"), /unknown dependency: NO-SUCH-TASK/);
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

    const { root } = writeFixture(() => {});
    const cliResult = runCli(["render"], root);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    const rerendered = readFileSync(join(root, "roadmap", "Mapa_VoltQuote.html"), "utf8");
    assert.equal(rerendered, first);
  });

  it("escapes HTML in titles and neutralizes javascript: PR URLs", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const payload = '<img src=x onerror=alert(1)>';
    backlog.tasks[0].title = payload;
    backlog.tasks[0].track = payload;
    backlog.tasks[0].pr_url = "javascript:alert(1)";
    backlog.phases[0].title = payload;
    backlog.gates[0].title = payload;
    backlog.tasks.find((task) => task.id === "P1-TENANT").gates = [backlog.gates[0].id];

    const html = renderHtml(backlog);
    const viewer = executeViewer(html, "P1-TENANT");
    assert.match(viewer.listHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(viewer.listHtml, /<img src=x onerror=alert\(1\)>/);
    assert.match(viewer.detailHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(viewer.detailHtml, /<img src=x onerror=alert\(1\)>/);
    assert.doesNotMatch(viewer.detailHtml, /href="javascript:/i);
    assert.match(viewer.detailHtml, /javascript:alert\(1\)/);

    const firstTask = executeViewer(html, backlog.tasks[0].id);
    assert.doesNotMatch(firstTask.detailHtml, /<a /);
    assert.match(firstTask.detailHtml, /javascript:alert\(1\)/);
    assert.doesNotMatch(firstTask.detailHtml, /href="\/\^https/);
  });
});

function executeViewer(html, selectedHint) {
  const scriptMatch = html.match(/<script>\n([\s\S]*?)\n  <\/script>\n<\/body>/);
  assert.ok(scriptMatch, "viewer script missing");
  const dataMatch = html.match(/<script type="application\/json" id="backlog-data">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch, "embedded backlog missing");

  const elements = new Map();
  function makeEl(id) {
    const el = {
      id,
      value: "",
      textContent: "",
      _innerHTML: "",
      className: "",
      children: [],
      listeners: {},
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(value) {
        this._innerHTML = String(value);
        if (value === "") this.children = [];
      },
      appendChild(child) {
        this.children.push(child);
        if (child.id) elements.set(child.id, child);
        return child;
      },
      addEventListener(type, handler) {
        this.listeners[type] = handler;
      },
      setAttribute(name, value) {
        this[name] = value;
      },
      getAttribute(name) {
        return this[name];
      },
      querySelectorAll() {
        return [];
      },
      select() {},
      remove() {},
    };
    if (id) elements.set(id, el);
    return el;
  }

  for (const id of ["backlog-data", "subtitle", "counters", "search", "phase", "status", "gate", "task-list", "detail"]) {
    makeEl(id);
  }
  elements.get("backlog-data").textContent = dataMatch[1];

  const document = {
    getElementById(id) {
      return elements.get(id) || makeEl(id);
    },
    createElement() {
      return makeEl();
    },
    body: makeEl("body"),
  };

  vm.runInNewContext(scriptMatch[1], {
    document,
    navigator: { clipboard: { writeText: async () => {} } },
  });

  if (selectedHint) {
    const buttons = elements.get("task-list").children.flatMap((li) => li.children);
    const match = buttons.find((button) => String(button.innerHTML).includes(selectedHint) || String(button.innerHTML).includes("&lt;img"));
    if (match?.listeners.click) match.listeners.click();
  }

  return {
    listHtml: elements.get("task-list").children.map((li) => li.children.map((button) => button.innerHTML).join("")).join(""),
    detailHtml: elements.get("detail").innerHTML,
  };
}
