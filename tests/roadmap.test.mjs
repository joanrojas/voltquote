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

// Self-contained backlog for behavior tests, so shipping real tasks never breaks them.
function fixtureTask(id, overrides = {}) {
  return {
    id,
    title: `Fixture task ${id}`,
    phase: "FX",
    track: "docs",
    effort: "S",
    depends_on: [],
    gates: [],
    status: "todo",
    pr_url: "",
    context: "Fixture context.",
    decision: "Fixture decision.",
    acceptance: ["Fixture acceptance."],
    tests: ["Fixture test."],
    evidence_required: ["Fixture evidence."],
    rollback: "Fixture rollback.",
    evidence: [],
    blocked_reason: "",
    ...overrides,
  };
}

function fixtureBacklog() {
  const stamp = "2026-01-01T00:00:00Z";
  return {
    project: {
      id: "FIXTURE",
      name: "Fixture roadmap",
      repo: "example/fixture",
      live_app: "https://example.invalid",
      demo_tenant: "Fixture tenant",
      updated_at: stamp,
    },
    contracts: {
      pricing: "fixture",
      state_separation: "fixture",
      freshness: "fixture",
      isolation: "fixture",
      gates_rule: "fixture",
    },
    gates: [
      { id: "FX-GATE", title: "Fixture gate", description: "Fixture gate.", status: "pending", owner: "Fixture owner", record: "", updated_at: stamp },
    ],
    phases: [{ id: "FX", title: "Fixture phase", goal: "Fixture goal.", exit_task: "FX-EXIT" }],
    tasks: [
      fixtureTask("FX-BASE", { status: "done", evidence: ["Fixture PR #1"] }),
      fixtureTask("FX-READY-A", { depends_on: ["FX-BASE"] }),
      fixtureTask("FX-READY-B"),
      fixtureTask("FX-ACTIVE", { depends_on: ["FX-BASE"], status: "active" }),
      fixtureTask("FX-GATED", { depends_on: ["FX-BASE"], gates: ["FX-GATE"] }),
      fixtureTask("FX-WAITING", { depends_on: ["FX-READY-A"] }),
      fixtureTask("FX-EXIT", { depends_on: ["FX-WAITING", "FX-GATED"] }),
    ],
  };
}

function writeSelfContainedFixture(backlog = fixtureBacklog()) {
  const root = mkdtempSync(join(tmpdir(), "voltquote-roadmap-fx-"));
  fixtureRoots.push(root);
  mkdirSync(join(root, "roadmap"), { recursive: true });
  cpSync(join(repoRoot, "roadmap", "BACKLOG.schema.json"), join(root, "roadmap", "BACKLOG.schema.json"));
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

  it("rejects done tasks that depend on unfinished tasks", () => {
    for (const status of ["todo", "active", "blocked"]) {
      const backlog = fixtureBacklog();
      const base = backlog.tasks.find((task) => task.id === "FX-BASE");
      base.depends_on = ["FX-READY-B"];
      const dep = backlog.tasks.find((task) => task.id === "FX-READY-B");
      dep.status = status;
      dep.blocked_reason = status === "blocked" ? "Fixture blocker." : "";
      const { root } = writeSelfContainedFixture(backlog);
      const result = checkRoadmap(root);
      assert.equal(result.ok, false);
      assert.deepEqual(result.errors, [
        `task FX-BASE: done tasks cannot depend on FX-READY-B, which is ${status}`,
      ]);
      const cliResult = runCli(["check"], root);
      assert.notEqual(cliResult.status, 0);
      assert.match(cliResult.stderr, /done tasks cannot depend on FX-READY-B/);
    }

    const backlog = fixtureBacklog();
    backlog.tasks.find((task) => task.id === "FX-BASE").depends_on = ["FX-READY-B"];
    Object.assign(backlog.tasks.find((task) => task.id === "FX-READY-B"), {
      status: "done",
      evidence: ["Fixture PR #2"],
    });
    const done = checkRoadmap(writeSelfContainedFixture(backlog).root);
    assert.equal(done.ok, true, done.errors.join("; "));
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
    const { root, backlog } = writeSelfContainedFixture();
    const check = checkRoadmap(root);
    assert.equal(check.ok, true, check.errors.join("; "));

    const { ready, gated } = listReady(backlog);
    assert.deepEqual(ready.map((task) => task.id), ["FX-READY-A", "FX-READY-B"]);
    assert.deepEqual(
      gated.map((entry) => [entry.task.id, entry.pending_gates]),
      [["FX-GATED", ["FX-GATE"]]],
    );

    const cliResult = runCli(["ready"], root);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /Ready tasks:\r?\n- FX-READY-A .*\r?\n- FX-READY-B /);
    assert.match(cliResult.stdout, /Unblocked by code, waiting on gates:\r?\n- FX-GATED /);
    assert.doesNotMatch(cliResult.stdout, /FX-BASE|FX-ACTIVE|FX-WAITING|FX-EXIT/);

    const unlocked = fixtureBacklog();
    Object.assign(unlocked.gates[0], { status: "confirmed", record: "fixture confirmation" });
    Object.assign(unlocked.tasks.find((task) => task.id === "FX-READY-A"), {
      status: "done",
      evidence: ["Fixture PR #2"],
    });
    const after = listReady(unlocked);
    assert.deepEqual(after.ready.map((task) => task.id), ["FX-READY-B", "FX-GATED", "FX-WAITING"]);
    assert.equal(after.gated.length, 0);
  });

  it("never advertises done work from the committed backlog as ready", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const { ready, gated } = listReady(backlog);
    for (const task of [...ready, ...gated.map((entry) => entry.task)]) {
      assert.equal(task.status, "todo", task.id);
    }
    const cliResult = runCli(["ready"]);
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.match(cliResult.stdout, /Ready tasks:/);
    assert.match(cliResult.stdout, /Unblocked by code, waiting on gates:/);
  });

  it("computes the predecessor chain for a gated pilot task", () => {
    const { backlog } = loadRoadmap(repoRoot);
    const route = routeTask(backlog, "P1-CATALOG");
    const ids = route.chain.map((task) => task.id);
    assert.ok(ids.includes("W1-SCHEMA"));
    assert.ok(ids.includes("W2-SIGNOFF"));
    assert.ok(ids.includes("P1-TENANT"));
    assert.equal(ids.at(-1), "P1-CATALOG");
    assert.ok(route.remaining.some((task) => task.id === "P1-CATALOG"));
    assert.ok(route.remaining.every((task) => task.status !== "done"));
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
