#!/usr/bin/env node
/**
 * VoltQuote MX structured roadmap CLI.
 * Zero external dependencies. Node 22 ESM.
 *
 *   node scripts/roadmap.mjs check [--strict-html]
 *   node scripts/roadmap.mjs ready
 *   node scripts/roadmap.mjs route <TASK_ID>
 *   node scripts/roadmap.mjs show <TASK_ID>
 *   node scripts/roadmap.mjs render
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(SCRIPT_DIR, "..");

const GATE_STATUSES = new Set(["pending", "confirmed", "denied"]);
const TASK_STATUSES = new Set(["todo", "active", "blocked", "done"]);
const EFFORTS = new Set(["S", "M", "L"]);

export function resolveRoot(explicitRoot) {
  if (explicitRoot) return resolve(explicitRoot);
  if (process.env.VOLTQUOTE_ROADMAP_ROOT) return resolve(process.env.VOLTQUOTE_ROADMAP_ROOT);
  return DEFAULT_ROOT;
}

export function pathsFor(root) {
  return {
    root,
    schema: join(root, "roadmap", "BACKLOG.schema.json"),
    backlog: join(root, "roadmap", "BACKLOG.json"),
    html: join(root, "roadmap", "Mapa_VoltQuote.html"),
  };
}

export function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function loadRoadmap(root = DEFAULT_ROOT) {
  const paths = pathsFor(root);
  if (!existsSync(paths.schema)) {
    throw new Error(`missing schema: ${paths.schema}`);
  }
  if (!existsSync(paths.backlog)) {
    throw new Error(`missing backlog: ${paths.backlog}`);
  }
  return {
    paths,
    schema: loadJson(paths.schema),
    backlog: loadJson(paths.backlog),
  };
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function resolveRef(schema, rootSchema) {
  if (!schema || typeof schema !== "object" || !schema.$ref) return schema;
  const ref = schema.$ref;
  if (!ref.startsWith("#/")) {
    throw new Error(`unsupported $ref: ${ref}`);
  }
  let current = rootSchema;
  for (const part of ref.slice(2).split("/")) {
    current = current?.[part];
  }
  if (!current) throw new Error(`unresolved $ref: ${ref}`);
  return current;
}

export function validateSchema(schema, data, rootSchema = schema, path = "$") {
  const resolved = resolveRef(schema, rootSchema);
  const errors = [];
  if (!resolved || typeof resolved !== "object") {
    errors.push(`${path}: invalid schema node`);
    return errors;
  }

  if (resolved.enum && !resolved.enum.includes(data)) {
    errors.push(`${path}: expected one of ${resolved.enum.join(", ")}, got ${JSON.stringify(data)}`);
  }

  if (resolved.type) {
    const expected = resolved.type;
    const actual = typeOf(data);
    const ok =
      expected === "integer"
        ? actual === "number" && Number.isInteger(data)
        : actual === expected;
    if (!ok) {
      errors.push(`${path}: expected ${expected}, got ${actual}`);
      return errors;
    }
  }

  if (typeof data === "string") {
    if (typeof resolved.minLength === "number" && data.length < resolved.minLength) {
      errors.push(`${path}: string shorter than minLength ${resolved.minLength}`);
    }
    if (resolved.pattern) {
      const re = new RegExp(resolved.pattern);
      if (!re.test(data)) {
        errors.push(`${path}: does not match pattern ${resolved.pattern}`);
      }
    }
  }

  if (Array.isArray(data)) {
    if (typeof resolved.minItems === "number" && data.length < resolved.minItems) {
      errors.push(`${path}: array shorter than minItems ${resolved.minItems}`);
    }
    if (resolved.items) {
      data.forEach((item, index) => {
        errors.push(...validateSchema(resolved.items, item, rootSchema, `${path}[${index}]`));
      });
    }
  }

  if (data && typeof data === "object" && !Array.isArray(data)) {
    const properties = resolved.properties || {};
    const required = resolved.required || [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(data, key)) {
        errors.push(`${path}: missing required property ${key}`);
      }
    }
    if (resolved.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          errors.push(`${path}: unknown property ${key}`);
        }
      }
    }
    for (const [key, childSchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        errors.push(...validateSchema(childSchema, data[key], rootSchema, `${path}.${key}`));
      }
    }
  }

  return errors;
}

function indexById(items, kind, errors) {
  const map = new Map();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || item.id.length === 0) {
      errors.push(`${kind}: missing id`);
      continue;
    }
    if (map.has(item.id)) {
      errors.push(`${kind}: duplicate id ${item.id}`);
      continue;
    }
    map.set(item.id, item);
  }
  return map;
}

function detectCycles(tasksById) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map([...tasksById.keys()].map((id) => [id, WHITE]));
  const stack = [];
  const cycles = [];

  function dfs(id) {
    color.set(id, GRAY);
    stack.push(id);
    const task = tasksById.get(id);
    for (const dep of task?.depends_on || []) {
      if (!tasksById.has(dep)) continue;
      const state = color.get(dep);
      if (state === GRAY) {
        const start = stack.indexOf(dep);
        cycles.push([...stack.slice(start), dep]);
      } else if (state === WHITE) {
        dfs(dep);
      }
    }
    stack.pop();
    color.set(id, BLACK);
  }

  for (const id of tasksById.keys()) {
    if (color.get(id) === WHITE) dfs(id);
  }
  return cycles;
}

function ancestorsOf(taskId, tasksById) {
  const seen = new Set();
  const visit = (id) => {
    const task = tasksById.get(id);
    if (!task) return;
    for (const dep of task.depends_on || []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      visit(dep);
    }
  };
  visit(taskId);
  return seen;
}

function redundantTransitiveDeps(tasksById) {
  const findings = [];
  for (const task of tasksById.values()) {
    const deps = task.depends_on || [];
    for (const dep of deps) {
      const ancestors = ancestorsOf(dep, tasksById);
      for (const other of deps) {
        if (other !== dep && ancestors.has(other)) {
          findings.push(
            `task ${task.id}: redundant transitive dependency ${other} (already required via ${dep})`,
          );
        }
      }
    }
  }
  return findings;
}

function jsonForScript(value) {
  return JSON.stringify(value).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function taskIsReady(task, tasksById, gatesById) {
  if (task.status !== "todo") return false;
  const depsDone = (task.depends_on || []).every((id) => tasksById.get(id)?.status === "done");
  const gatesConfirmed = (task.gates || []).every((id) => gatesById.get(id)?.status === "confirmed");
  return depsDone && gatesConfirmed;
}

export function taskWaitingOnGates(task, tasksById, gatesById) {
  if (task.status !== "todo") return false;
  const depsDone = (task.depends_on || []).every((id) => tasksById.get(id)?.status === "done");
  if (!depsDone) return false;
  const pending = (task.gates || []).filter((id) => gatesById.get(id)?.status !== "confirmed");
  return pending.length > 0;
}

export function listReady(backlog) {
  const tasksById = new Map(backlog.tasks.map((task) => [task.id, task]));
  const gatesById = new Map(backlog.gates.map((gate) => [gate.id, gate]));
  const ready = [];
  const gated = [];
  for (const task of backlog.tasks) {
    if (taskIsReady(task, tasksById, gatesById)) ready.push(task);
    else if (taskWaitingOnGates(task, tasksById, gatesById)) {
      gated.push({
        task,
        pending_gates: (task.gates || []).filter((id) => gatesById.get(id)?.status !== "confirmed"),
      });
    }
  }
  return { ready, gated };
}

export function routeTask(backlog, taskId) {
  const tasksById = new Map(backlog.tasks.map((task) => [task.id, task]));
  const gatesById = new Map(backlog.gates.map((gate) => [gate.id, gate]));
  const target = tasksById.get(taskId);
  if (!target) {
    throw new Error(`unknown task id: ${taskId}`);
  }

  const needed = new Set();
  const visit = (id) => {
    if (needed.has(id)) return;
    needed.add(id);
    const task = tasksById.get(id);
    for (const dep of task?.depends_on || []) visit(dep);
  };
  visit(taskId);

  const remaining = [];
  const pendingGates = new Set();
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();

  function topo(id) {
    if (visited.has(id) || !needed.has(id)) return;
    if (visiting.has(id)) return;
    visiting.add(id);
    const task = tasksById.get(id);
    if (!task) {
      throw new Error(`unknown dependency: ${id}`);
    }
    for (const dep of task.depends_on || []) topo(dep);
    visiting.delete(id);
    visited.add(id);
    ordered.push(task);
  }
  topo(taskId);

  for (const task of ordered) {
    if (task.status !== "done") remaining.push(task);
    for (const gateId of task.gates || []) {
      const gate = gatesById.get(gateId);
      if (gate && gate.status !== "confirmed") pendingGates.add(gateId);
    }
  }

  return {
    target,
    chain: ordered,
    remaining,
    pending_gates: [...pendingGates],
  };
}

export function formatAgentBrief(backlog, taskId) {
  const tasksById = new Map(backlog.tasks.map((task) => [task.id, task]));
  const gatesById = new Map(backlog.gates.map((gate) => [gate.id, gate]));
  const phasesById = new Map(backlog.phases.map((phase) => [phase.id, phase]));
  const task = tasksById.get(taskId);
  if (!task) throw new Error(`unknown task id: ${taskId}`);
  const phase = phasesById.get(task.phase);
  const lines = [
    `# Agent brief: ${task.id} — ${task.title}`,
    "",
    `Read AGENTS.md in full before editing. Pointer: AGENTS.md`,
    `Repo: ${backlog.project.repo}`,
    `Live app: ${backlog.project.live_app}`,
    "",
    `Phase: ${task.phase}${phase ? ` — ${phase.title}` : ""}`,
    `Track: ${task.track}`,
    `Effort: ${task.effort}`,
    `Status: ${task.status}`,
    `PR: ${task.pr_url || "(none)"}`,
    "",
    "## Context",
    task.context,
    "",
    "## Decision",
    task.decision,
    "",
    "## Dependencies",
    ...(task.depends_on.length
      ? task.depends_on.map((id) => {
          const dep = tasksById.get(id);
          return `- ${id}${dep ? ` [${dep.status}] ${dep.title}` : " [MISSING]"}`;
        })
      : ["- (none)"]),
    "",
    "## Gates",
    ...(task.gates.length
      ? task.gates.map((id) => {
          const gate = gatesById.get(id);
          return `- ${id}${gate ? ` [${gate.status}] ${gate.title}` : " [MISSING]"}`;
        })
      : ["- (none)"]),
    "",
    "## Acceptance",
    ...task.acceptance.map((item) => `- ${item}`),
    "",
    "## Tests",
    ...task.tests.map((item) => `- ${item}`),
    "",
    "## Evidence required",
    ...task.evidence_required.map((item) => `- ${item}`),
    "",
    "## Evidence",
    ...(task.evidence.length ? task.evidence.map((item) => `- ${item}`) : ["- (none)"]),
    "",
    "## Rollback",
    task.rollback,
    "",
    "## Contracts",
    `- pricing: ${backlog.contracts.pricing}`,
    `- state_separation: ${backlog.contracts.state_separation}`,
    `- freshness: ${backlog.contracts.freshness}`,
    `- isolation: ${backlog.contracts.isolation}`,
    `- gates_rule: ${backlog.contracts.gates_rule}`,
  ];
  if (task.blocked_reason) {
    lines.push("", "## Blocked reason", task.blocked_reason);
  }
  return `${lines.join("\n")}\n`;
}

export function renderHtml(backlog) {
  const payload = jsonForScript(backlog);
  return `<!DOCTYPE html>
<html lang="es-MX">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>Mapa VoltQuote MX</title>
  <style>
    :root {
      --bg: #10151c;
      --panel: #18212c;
      --panel-2: #1f2b38;
      --line: #314152;
      --text: #e8eef4;
      --muted: #9aabbb;
      --amber: #e0a100;
      --green: #3dbe7a;
      --red: #e15b5b;
      --blue: #5aa7e0;
      --todo: #8ea0b3;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); font: 15px/1.45 "Segoe UI", sans-serif; }
    header { padding: 20px 24px 12px; border-bottom: 1px solid var(--line); }
    h1 { margin: 0 0 6px; font-size: 22px; }
    .sub { color: var(--muted); margin: 0 0 14px; }
    .counters { display: flex; flex-wrap: wrap; gap: 10px; }
    .counter { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; min-width: 120px; }
    .counter b { display: block; font-size: 20px; }
    .counter span { color: var(--muted); font-size: 12px; }
    .layout { display: grid; grid-template-columns: 340px 1fr; min-height: calc(100vh - 150px); }
    aside { border-right: 1px solid var(--line); padding: 16px; background: var(--panel); }
    main { padding: 20px 24px 40px; }
    label { display: block; color: var(--muted); font-size: 12px; margin: 10px 0 4px; }
    input, select, button { width: 100%; background: var(--panel-2); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
    button { cursor: pointer; }
    button.primary { background: var(--amber); color: #1a1404; border-color: #c48c00; font-weight: 700; }
    .task-list { list-style: none; margin: 14px 0 0; padding: 0; max-height: calc(100vh - 430px); overflow: auto; }
    .task-list li { margin: 0 0 6px; }
    .task-list button { text-align: left; }
    .task-list button.active { outline: 2px solid var(--amber); }
    .pill { display: inline-block; border-radius: 999px; padding: 1px 8px; font-size: 11px; margin-right: 6px; border: 1px solid var(--line); }
    .done { color: var(--green); }
    .active { color: var(--blue); }
    .blocked { color: var(--red); }
    .todo { color: var(--todo); }
    .gated { color: var(--amber); }
    h2 { margin-top: 0; }
    .meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; margin: 12px 0 18px; }
    .meta div { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; overflow-wrap: anywhere; }
    .meta span { display: block; color: var(--muted); font-size: 12px; }
    section { margin: 0 0 16px; }
    section h3 { margin: 0 0 6px; font-size: 14px; color: var(--amber); }
    ul { margin: 0; padding-left: 18px; }
    a { color: var(--blue); }
    .dep { background: none; border: 0; color: var(--blue); padding: 0; width: auto; text-decoration: underline; }
    .empty { color: var(--muted); }
    @media (max-width: 860px) {
      .layout { grid-template-columns: 1fr; }
      aside { border-right: 0; border-bottom: 1px solid var(--line); }
      .task-list { max-height: 280px; }
    }
  </style>
</head>
<body>
  <header>
    <h1>Mapa VoltQuote MX</h1>
    <p class="sub" id="subtitle"></p>
    <div class="counters" id="counters"></div>
  </header>
  <div class="layout">
    <aside>
      <label for="search">Buscar</label>
      <input id="search" type="search" placeholder="ID, titulo, contexto">
      <label for="phase">Fase</label>
      <select id="phase"><option value="">Todas</option></select>
      <label for="status">Estado</label>
      <select id="status">
        <option value="">Todos</option>
        <option value="todo">todo</option>
        <option value="active">active</option>
        <option value="blocked">blocked</option>
        <option value="done">done</option>
      </select>
      <label for="gate">Gate</label>
      <select id="gate"><option value="">Todos</option></select>
      <ul class="task-list" id="task-list"></ul>
    </aside>
    <main id="detail"><p class="empty">Selecciona una tarea.</p></main>
  </div>
  <script type="application/json" id="backlog-data">${payload}</script>
  <script>
    const backlog = JSON.parse(document.getElementById("backlog-data").textContent);
    const tasksById = Object.fromEntries(backlog.tasks.map((task) => [task.id, task]));
    const gatesById = Object.fromEntries(backlog.gates.map((gate) => [gate.id, gate]));
    const phasesById = Object.fromEntries(backlog.phases.map((phase) => [phase.id, phase]));

    function depsDone(task) {
      return (task.depends_on || []).every((id) => tasksById[id] && tasksById[id].status === "done");
    }
    function gatesConfirmed(task) {
      return (task.gates || []).every((id) => gatesById[id] && gatesById[id].status === "confirmed");
    }
    function isReady(task) {
      return task.status === "todo" && depsDone(task) && gatesConfirmed(task);
    }
    function isGated(task) {
      return task.status === "todo" && depsDone(task) && !gatesConfirmed(task);
    }
    function briefFor(task) {
      const phase = phasesById[task.phase];
      const lines = [
        "# Agent brief: " + task.id + " — " + task.title,
        "",
        "Read AGENTS.md in full before editing. Pointer: AGENTS.md",
        "Repo: " + backlog.project.repo,
        "Live app: " + backlog.project.live_app,
        "",
        "Phase: " + task.phase + (phase ? " — " + phase.title : ""),
        "Track: " + task.track,
        "Effort: " + task.effort,
        "Status: " + task.status,
        "PR: " + (task.pr_url || "(none)"),
        "",
        "## Context",
        task.context,
        "",
        "## Decision",
        task.decision,
        "",
        "## Dependencies",
      ];
      if (!task.depends_on.length) lines.push("- (none)");
      else task.depends_on.forEach((id) => {
        const dep = tasksById[id];
        lines.push("- " + id + (dep ? " [" + dep.status + "] " + dep.title : " [MISSING]"));
      });
      lines.push("", "## Gates");
      if (!task.gates.length) lines.push("- (none)");
      else task.gates.forEach((id) => {
        const gate = gatesById[id];
        lines.push("- " + id + (gate ? " [" + gate.status + "] " + gate.title : " [MISSING]"));
      });
      lines.push("", "## Acceptance");
      task.acceptance.forEach((item) => lines.push("- " + item));
      lines.push("", "## Tests");
      task.tests.forEach((item) => lines.push("- " + item));
      lines.push("", "## Evidence required");
      task.evidence_required.forEach((item) => lines.push("- " + item));
      lines.push("", "## Evidence");
      if (!task.evidence.length) lines.push("- (none)");
      else task.evidence.forEach((item) => lines.push("- " + item));
      lines.push("", "## Rollback", task.rollback, "", "## Contracts");
      lines.push("- pricing: " + backlog.contracts.pricing);
      lines.push("- state_separation: " + backlog.contracts.state_separation);
      lines.push("- freshness: " + backlog.contracts.freshness);
      lines.push("- isolation: " + backlog.contracts.isolation);
      lines.push("- gates_rule: " + backlog.contracts.gates_rule);
      if (task.blocked_reason) lines.push("", "## Blocked reason", task.blocked_reason);
      return lines.join("\\n") + "\\n";
    }

    const searchEl = document.getElementById("search");
    const phaseEl = document.getElementById("phase");
    const statusEl = document.getElementById("status");
    const gateEl = document.getElementById("gate");
    const listEl = document.getElementById("task-list");
    const detailEl = document.getElementById("detail");
    let selectedId = backlog.tasks[0] ? backlog.tasks[0].id : "";

    document.getElementById("subtitle").textContent =
      backlog.project.name + " · " + backlog.project.repo + " · " + backlog.project.demo_tenant;

    const readyCount = backlog.tasks.filter(isReady).length;
    const blockedCount = backlog.tasks.filter((task) => task.status === "blocked" || isGated(task)).length;
    const confirmedGates = backlog.gates.filter((gate) => gate.status === "confirmed").length;
    const counters = [
      ["Tareas", backlog.tasks.length],
      ["Done", backlog.tasks.filter((task) => task.status === "done").length],
      ["Ready", readyCount],
      ["Blocked/gated", blockedCount],
      ["Gates confirmed", confirmedGates + "/" + backlog.gates.length],
    ];
    document.getElementById("counters").innerHTML = counters.map(([label, value]) =>
      '<div class="counter"><b>' + value + "</b><span>" + label + "</span></div>"
    ).join("");

    backlog.phases.forEach((phase) => {
      const option = document.createElement("option");
      option.value = phase.id;
      option.textContent = phase.id + " — " + phase.title;
      phaseEl.appendChild(option);
    });
    backlog.gates.forEach((gate) => {
      const option = document.createElement("option");
      option.value = gate.id;
      option.textContent = gate.id + " [" + gate.status + "]";
      gateEl.appendChild(option);
    });

    function matches(task) {
      const q = searchEl.value.trim().toLowerCase();
      if (phaseEl.value && task.phase !== phaseEl.value) return false;
      if (statusEl.value && task.status !== statusEl.value) return false;
      if (gateEl.value && !(task.gates || []).includes(gateEl.value)) return false;
      if (!q) return true;
      const hay = [task.id, task.title, task.context, task.decision, task.track].join(" ").toLowerCase();
      return hay.includes(q);
    }

    function renderList() {
      const visible = backlog.tasks.filter(matches);
      listEl.innerHTML = "";
      visible.forEach((task) => {
        const li = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        if (task.id === selectedId) button.className = "active";
        const extra = isReady(task) ? " ready" : isGated(task) ? " gated" : "";
        button.innerHTML = '<span class="pill ' + escapeHtml(task.status) + extra + '">' + escapeHtml(task.status) +
          (isReady(task) ? " · ready" : isGated(task) ? " · gated" : "") +
          "</span>" + escapeHtml(task.id) + " · " + escapeHtml(task.title);
        button.addEventListener("click", () => {
          selectedId = task.id;
          renderList();
          renderDetail();
        });
        li.appendChild(button);
        listEl.appendChild(li);
      });
      if (!visible.length) {
        const li = document.createElement("li");
        li.className = "empty";
        li.textContent = "Sin tareas para este filtro.";
        listEl.appendChild(li);
      }
    }

    function renderDetail() {
      const task = tasksById[selectedId];
      if (!task) {
        detailEl.innerHTML = '<p class="empty">Selecciona una tarea.</p>';
        return;
      }
      const phase = phasesById[task.phase];
      const depHtml = task.depends_on.length
        ? "<ul>" + task.depends_on.map((id) => {
            const dep = tasksById[id];
            return '<li><button class="dep" type="button" data-task="' + escapeHtml(id) + '">' + escapeHtml(id) + "</button> " +
              (dep ? "[" + escapeHtml(dep.status) + "] " + escapeHtml(dep.title) : "[MISSING]") + "</li>";
          }).join("") + "</ul>"
        : '<p class="empty">Ninguna</p>';
      const gateHtml = task.gates.length
        ? "<ul>" + task.gates.map((id) => {
            const gate = gatesById[id];
            return "<li>" + escapeHtml(id) + (gate ? " [" + escapeHtml(gate.status) + "] " + escapeHtml(gate.title) : " [MISSING]") + "</li>";
          }).join("") + "</ul>"
        : '<p class="empty">Ninguno</p>';
      const list = (items) => items.length ? "<ul>" + items.map((item) => "<li>" + escapeHtml(item) + "</li>").join("") + "</ul>" : '<p class="empty">Ninguno</p>';
      detailEl.innerHTML =
        "<h2>" + escapeHtml(task.id + " — " + task.title) + "</h2>" +
        '<div class="meta">' +
          meta("Fase", escapeHtml(task.phase + (phase ? " — " + phase.title : ""))) +
          meta("Track", escapeHtml(task.track)) +
          meta("Esfuerzo", escapeHtml(task.effort)) +
          meta("Estado", escapeHtml(task.status)) +
          meta("PR", prLinkHtml(task.pr_url)) +
        "</div>" +
        "<section><h3>Contexto</h3><p>" + escapeHtml(task.context) + "</p></section>" +
        "<section><h3>Decision</h3><p>" + escapeHtml(task.decision) + "</p></section>" +
        "<section><h3>Dependencias</h3>" + depHtml + "</section>" +
        "<section><h3>Gates</h3>" + gateHtml + "</section>" +
        "<section><h3>Aceptacion</h3>" + list(task.acceptance) + "</section>" +
        "<section><h3>Tests</h3>" + list(task.tests) + "</section>" +
        "<section><h3>Evidencia requerida</h3>" + list(task.evidence_required) + "</section>" +
        "<section><h3>Evidencia</h3>" + list(task.evidence) + "</section>" +
        "<section><h3>Rollback</h3><p>" + escapeHtml(task.rollback) + "</p></section>" +
        (task.blocked_reason ? "<section><h3>Blocked reason</h3><p>" + escapeHtml(task.blocked_reason) + "</p></section>" : "") +
        '<p><button class="primary" type="button" id="copy-brief">Copy Agent Brief</button></p>';
      detailEl.querySelectorAll("[data-task]").forEach((button) => {
        button.addEventListener("click", () => {
          selectedId = button.getAttribute("data-task");
          renderList();
          renderDetail();
        });
      });
      const copy = document.getElementById("copy-brief");
      copy.addEventListener("click", async () => {
        const text = briefFor(task);
        try {
          await navigator.clipboard.writeText(text);
          copy.textContent = "Copied";
        } catch {
          const area = document.createElement("textarea");
          area.value = text;
          document.body.appendChild(area);
          area.select();
          document.execCommand("copy");
          area.remove();
          copy.textContent = "Copied";
        }
      });
    }

    function meta(label, value) {
      return "<div><span>" + escapeHtml(label) + "</span>" + value + "</div>";
    }
    function escapeHtml(value) {
      return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
    }
    function safeHttpUrl(value) {
      const raw = String(value || "").trim();
      const lower = raw.toLowerCase();
      return lower.startsWith("https://") || lower.startsWith("http://") ? raw : "";
    }
    function prLinkHtml(value) {
      const safe = safeHttpUrl(value);
      if (!safe) return value ? escapeHtml(value) : "—";
      return '<a href="' + escapeHtml(safe) + '" rel="noopener noreferrer">' + escapeHtml(safe) + "</a>";
    }

    searchEl.addEventListener("input", renderList);
    phaseEl.addEventListener("change", renderList);
    statusEl.addEventListener("change", renderList);
    gateEl.addEventListener("change", renderList);
    renderList();
    renderDetail();
  </script>
</body>
</html>
`;
}

export function checkRoadmap(root = DEFAULT_ROOT, options = {}) {
  const errors = [];
  const paths = pathsFor(root);
  let schema;
  let backlog;
  try {
    ({ schema, backlog } = loadRoadmap(root));
  } catch (error) {
    return { ok: false, errors: [error.message] };
  }

  errors.push(...validateSchema(schema, backlog, schema, "$"));

  const gates = Array.isArray(backlog.gates) ? backlog.gates : [];
  const phases = Array.isArray(backlog.phases) ? backlog.phases : [];
  const tasks = Array.isArray(backlog.tasks) ? backlog.tasks : [];

  const gatesById = indexById(gates, "gate", errors);
  const phasesById = indexById(phases, "phase", errors);
  const tasksById = indexById(tasks, "task", errors);

  for (const gate of gates) {
    if (gate.status && !GATE_STATUSES.has(gate.status)) {
      errors.push(`gate ${gate.id}: invalid status ${gate.status}`);
    }
    if (gate.status === "confirmed" && !String(gate.record || "").trim()) {
      errors.push(`gate ${gate.id}: confirmed gates require a non-empty record`);
    }
  }

  for (const phase of phases) {
    if (phase.exit_task && !tasksById.has(phase.exit_task)) {
      errors.push(`phase ${phase.id}: unknown exit_task ${phase.exit_task}`);
    } else if (phase.exit_task && tasksById.get(phase.exit_task)?.phase !== phase.id) {
      errors.push(`phase ${phase.id}: exit_task ${phase.exit_task} belongs to another phase`);
    }
  }

  for (const task of tasks) {
    if (task.phase && !phasesById.has(task.phase)) {
      errors.push(`task ${task.id}: unknown phase ${task.phase}`);
    }
    if (task.effort && !EFFORTS.has(task.effort)) {
      errors.push(`task ${task.id}: invalid effort ${task.effort}`);
    }
    if (task.status && !TASK_STATUSES.has(task.status)) {
      errors.push(`task ${task.id}: invalid status ${task.status}`);
    }
    for (const dep of task.depends_on || []) {
      if (!tasksById.has(dep)) errors.push(`task ${task.id}: unknown dependency ${dep}`);
      if (dep === task.id) errors.push(`task ${task.id}: cannot depend on itself`);
    }
    for (const gateId of task.gates || []) {
      if (!gatesById.has(gateId)) errors.push(`task ${task.id}: unknown gate ${gateId}`);
    }
    if (task.status === "done") {
      const evidence = Array.isArray(task.evidence) ? task.evidence.filter((item) => String(item).trim()) : [];
      if (evidence.length === 0) {
        errors.push(`task ${task.id}: done tasks require non-empty evidence`);
      }
      for (const dep of task.depends_on || []) {
        const depStatus = tasksById.get(dep)?.status;
        if (depStatus && depStatus !== "done") {
          errors.push(`task ${task.id}: done tasks cannot depend on ${dep}, which is ${depStatus}`);
        }
      }
    }
    if (task.status === "blocked" && !String(task.blocked_reason || "").trim()) {
      errors.push(`task ${task.id}: blocked tasks require blocked_reason`);
    }
  }

  for (const cycle of detectCycles(tasksById)) {
    errors.push(`circular dependency: ${cycle.join(" -> ")}`);
  }
  errors.push(...redundantTransitiveDeps(tasksById));

  const htmlExists = existsSync(paths.html);
  if (!htmlExists) {
    errors.push(`missing HTML viewer: ${paths.html}`);
  } else {
    const expected = renderHtml(backlog);
    const actual = readFileSync(paths.html, "utf8");
    if (actual !== expected) {
      errors.push("roadmap/Mapa_VoltQuote.html is out of sync with roadmap/BACKLOG.json; run npm run roadmap:render");
    }
    if (options.strictHtml) {
      const htmlMtime = statSync(paths.html).mtimeMs;
      const jsonMtime = statSync(paths.backlog).mtimeMs;
      if (htmlMtime < jsonMtime) {
        errors.push("roadmap/Mapa_VoltQuote.html is older than roadmap/BACKLOG.json (--strict-html)");
      }
    }
  }

  return { ok: errors.length === 0, errors, backlog, paths };
}

function printCheck(result) {
  if (result.ok) {
    console.log("roadmap check OK");
    return 0;
  }
  console.error("roadmap check failed:");
  for (const error of result.errors) console.error(`- ${error}`);
  return 1;
}

function parseArgs(argv) {
  const args = { command: argv[2] || "check", flags: new Set(), rest: [] };
  for (const token of argv.slice(3)) {
    if (token.startsWith("--")) args.flags.add(token);
    else args.rest.push(token);
  }
  if (args.command.startsWith("--")) {
    args.flags.add(args.command);
    args.command = "check";
  }
  return args;
}

export function runCli(argv = process.argv, root = resolveRoot()) {
  const args = parseArgs(argv);
  const paths = pathsFor(root);

  if (args.command === "check") {
    return printCheck(checkRoadmap(root, { strictHtml: args.flags.has("--strict-html") }));
  }

  const loaded = loadRoadmap(root);

  if (args.command === "ready") {
    const { ready, gated } = listReady(loaded.backlog);
    console.log("Ready tasks:");
    if (!ready.length) console.log("- (none)");
    for (const task of ready) console.log(`- ${task.id} ${task.title}`);
    console.log("");
    console.log("Unblocked by code, waiting on gates:");
    if (!gated.length) console.log("- (none)");
    for (const item of gated) {
      console.log(`- ${item.task.id} ${item.task.title} [gates: ${item.pending_gates.join(", ")}]`);
    }
    return 0;
  }

  if (args.command === "route") {
    const taskId = args.rest[0];
    if (!taskId) {
      console.error("usage: node scripts/roadmap.mjs route <TASK_ID>");
      return 1;
    }
    try {
      const route = routeTask(loaded.backlog, taskId);
      console.log(`Route to ${route.target.id} — ${route.target.title}`);
      console.log("Predecessor chain:");
      for (const task of route.chain) {
        console.log(`- ${task.id} [${task.status}] ${task.title}`);
      }
      console.log("Remaining tasks:");
      if (!route.remaining.length) console.log("- (none)");
      for (const task of route.remaining) console.log(`- ${task.id} [${task.status}] ${task.title}`);
      console.log("Pending gates:");
      if (!route.pending_gates.length) console.log("- (none)");
      for (const gateId of route.pending_gates) console.log(`- ${gateId}`);
      return 0;
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }

  if (args.command === "show") {
    const taskId = args.rest[0];
    if (!taskId) {
      console.error("usage: node scripts/roadmap.mjs show <TASK_ID>");
      return 1;
    }
    try {
      process.stdout.write(formatAgentBrief(loaded.backlog, taskId));
      return 0;
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }

  if (args.command === "render") {
    mkdirSync(dirname(paths.html), { recursive: true });
    const html = renderHtml(loaded.backlog);
    writeFileSync(paths.html, html);
    console.log(`wrote ${paths.html}`);
    return 0;
  }

  console.error("usage: node scripts/roadmap.mjs <check|ready|route|show|render> [--strict-html] [TASK_ID]");
  return 1;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = runCli(process.argv, resolveRoot());
}
