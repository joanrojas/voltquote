#!/usr/bin/env node
/**
 * VoltQuote MX Code-Mode SDLC board.
 * Zero external dependencies. Node 22 ESM.
 *
 * Pure helpers (no network):
 *   computeFileOverlaps, detectBacklogClaims, rankUnblockedBacklog, buildDevBoardReport
 *
 *   node scripts/dev-board.mjs [--json] [--fail-on-overlap]
 *   node scripts/dev-board.mjs --check-task TASK_ID --check-files path1,path2
 *   node scripts/dev-board.mjs --input fixture.json
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(SCRIPT_DIR, "..");

export const QA_LABELS = Object.freeze([
  "qa-approved",
  "changes-requested",
  "needs-human-review",
]);

const TASK_ID_PATTERN =
  /\b((?:W\d|P\d|IN|EM|WA|UX)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)\b/gi;

const NON_TASK_IDS = new Set([
  "NOM-001-SEDE",
  "NOM-001",
  "UTF-8",
  "UTF-16",
  "SHA-256",
  "ISO-8601",
  "CFDI-4",
  "HTTP-401",
  "HTTP-400",
  "HTTP-409",
  "USD-MXN",
]);

const GH_PR_FIELDS = [
  "number",
  "title",
  "body",
  "isDraft",
  "headRefName",
  "labels",
  "files",
  "statusCheckRollup",
  "changedFiles",
  "url",
].join(",");

export function resolveRoot(explicitRoot) {
  if (explicitRoot) return resolve(explicitRoot);
  if (process.env.VOLTQUOTE_DEV_BOARD_ROOT) {
    return resolve(process.env.VOLTQUOTE_DEV_BOARD_ROOT);
  }
  return DEFAULT_ROOT;
}

export function normalizePath(filePath) {
  return String(filePath ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .trim();
}

export function normalizeTaskId(value) {
  return String(value ?? "")
    .trim()
    .toUpperCase();
}

function uniqueSorted(values) {
  return [...new Set(values.filter(Boolean))].sort((a, b) =>
    String(a).localeCompare(String(b)),
  );
}

function labelNames(labels) {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((label) => (typeof label === "string" ? label : label?.name))
    .filter(Boolean);
}

function filePaths(files) {
  if (!Array.isArray(files)) return [];
  return uniqueSorted(
    files.map((file) =>
      normalizePath(typeof file === "string" ? file : file?.path || file?.filename),
    ),
  );
}

function ciGateStatus(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return "unknown";
  const gate = rollup.find((check) => {
    const name = check?.name || check?.context || "";
    return name === "CI Gate";
  });
  if (!gate) return "unknown";
  const conclusion = String(gate.conclusion || gate.state || "").toUpperCase();
  if (conclusion === "SUCCESS") return "success";
  if (conclusion === "FAILURE" || conclusion === "ERROR" || conclusion === "CANCELLED") {
    return "failure";
  }
  if (conclusion === "SKIPPED" || conclusion === "NEUTRAL") return conclusion.toLowerCase();
  const status = String(gate.status || "").toUpperCase();
  if (status === "IN_PROGRESS" || status === "QUEUED" || status === "PENDING") {
    return "pending";
  }
  return conclusion ? conclusion.toLowerCase() : "unknown";
}

export function normalizePullRequest(pr) {
  const files = filePaths(pr.files);
  const labels = uniqueSorted(labelNames(pr.labels));
  const branch = pr.headRefName || pr.branch || pr.head || "";
  return {
    number: Number(pr.number),
    title: String(pr.title || ""),
    body: String(pr.body || ""),
    branch: String(branch),
    draft: Boolean(pr.isDraft ?? pr.draft),
    labels,
    files,
    fileCount: files.length || Number(pr.changedFiles || 0),
    ciGate: pr.ciGate || ciGateStatus(pr.statusCheckRollup || pr.checks),
    url: pr.url || "",
  };
}

function looksLikeTaskId(id, knownIds) {
  if (!id || NON_TASK_IDS.has(id)) return false;
  if (knownIds?.has(id)) return true;
  if (/^PR-\d+$/.test(id)) return false;
  return /^(?:(?:W\d|P\d)-[A-Z][A-Z0-9]*|(?:IN|EM|WA)-\d{2}|UX-LIVE-\d{2}|UX-[A-Z][A-Z0-9]*)$/.test(
    id,
  );
}

function idOccurs(haystack, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:$|[^A-Za-z0-9])`, "i");
  return re.test(haystack);
}

function extractTaskIdsFromText(text, knownIds) {
  const found = new Set();
  const haystack = String(text || "");
  if (knownIds) {
    for (const id of knownIds) {
      if (idOccurs(haystack, id)) found.add(id);
    }
  }
  for (const match of haystack.matchAll(TASK_ID_PATTERN)) {
    const id = normalizeTaskId(match[1]);
    if (looksLikeTaskId(id, knownIds)) {
      found.add(id);
      continue;
    }
    const parts = id.split("-");
    if (parts.length === 3) {
      const shorter = parts.slice(0, 2).join("-");
      if (looksLikeTaskId(shorter, knownIds)) found.add(shorter);
    }
  }
  return uniqueSorted([...found]);
}

/**
 * Extract claimed backlog IDs from PR title, body, and head branch.
 * Accepts a single PR-like object or an array of them.
 */
export function detectBacklogClaims(input, options = {}) {
  const knownIds = options.knownIds
    ? new Set([...options.knownIds].map(normalizeTaskId))
    : null;

  const claimOne = (pr) => {
    const normalized = pr && typeof pr === "object" ? pr : {};
    const text = [
      normalized.title,
      normalized.body,
      normalized.branch,
      normalized.headRefName,
      normalized.head,
    ]
      .filter(Boolean)
      .join("\n");
    return extractTaskIdsFromText(text, knownIds);
  };

  if (Array.isArray(input)) {
    return input.map((pr) => ({
      number: Number(pr.number),
      claimedIds: claimOne(pr),
    }));
  }
  return claimOne(input);
}

/**
 * Return every file path touched by two or more open PRs.
 * Input: array of { number, files }.
 */
export function computeFileOverlaps(pullRequests) {
  const owners = new Map();
  for (const pr of pullRequests || []) {
    const number = Number(pr.number);
    for (const file of filePaths(pr.files)) {
      if (!owners.has(file)) owners.set(file, new Set());
      owners.get(file).add(number);
    }
  }
  const overlaps = [];
  for (const [path, prSet] of owners) {
    if (prSet.size < 2) continue;
    overlaps.push({
      path,
      pullRequests: [...prSet].sort((a, b) => a - b),
    });
  }
  overlaps.sort((a, b) => a.path.localeCompare(b.path));
  return overlaps;
}

function indexById(items) {
  return new Map((items || []).map((item) => [item.id, item]));
}

function depsDone(task, tasksById) {
  return (task.depends_on || []).every((id) => tasksById.get(id)?.status === "done");
}

function gatesSatisfied(task, gatesById) {
  return (task.gates || []).every((id) => gatesById.get(id)?.status === "confirmed");
}

/**
 * Rank `todo` tasks whose dependencies are done, that are unclaimed, and whose
 * gates do not require unprovided human assets (pending/denied gates).
 */
export function rankUnblockedBacklog(backlog, claimedIds = []) {
  const tasks = Array.isArray(backlog?.tasks) ? backlog.tasks : [];
  const tasksById = indexById(tasks);
  const gatesById = indexById(backlog?.gates || []);
  const claimed = new Set([...claimedIds].map(normalizeTaskId));
  const ranked = [];

  for (const task of tasks) {
    if (task.status !== "todo") continue;
    if (claimed.has(normalizeTaskId(task.id))) continue;
    if (!depsDone(task, tasksById)) continue;
    if (!gatesSatisfied(task, gatesById)) continue;
    ranked.push({
      id: task.id,
      title: task.title,
      phase: task.phase,
      track: task.track,
      effort: task.effort,
      depends_on: [...(task.depends_on || [])],
      gates: [...(task.gates || [])],
      rank: ranked.length + 1,
    });
  }
  return ranked;
}

export function collectClaimedIds(pullRequests, options = {}) {
  const claims = detectBacklogClaims(pullRequests, options);
  const ids = new Set();
  for (const claim of claims) {
    for (const id of claim.claimedIds) ids.add(id);
  }
  return ids;
}

export function checkPreflight({
  taskId,
  files = [],
  pullRequests = [],
  backlog,
} = {}) {
  const knownIds = (backlog?.tasks || []).map((task) => task.id);
  const normalizedPrs = (pullRequests || []).map(normalizePullRequest);
  const claims = detectBacklogClaims(normalizedPrs, { knownIds });
  const wantedTask = taskId ? normalizeTaskId(taskId) : "";
  const wantedFiles = uniqueSorted((files || []).map(normalizePath));
  const conflicts = [];

  if (wantedTask) {
    for (const claim of claims) {
      if (claim.claimedIds.includes(wantedTask)) {
        const pr = normalizedPrs.find((item) => item.number === claim.number);
        conflicts.push({
          type: "task",
          taskId: wantedTask,
          pullRequest: claim.number,
          branch: pr?.branch || "",
          title: pr?.title || "",
          message: `Backlog task ${wantedTask} is already claimed by open PR #${claim.number}`,
        });
      }
    }
  }

  if (wantedFiles.length > 0) {
    for (const pr of normalizedPrs) {
      const overlap = wantedFiles.filter((path) => pr.files.includes(path));
      if (overlap.length === 0) continue;
      conflicts.push({
        type: "files",
        pullRequest: pr.number,
        branch: pr.branch,
        title: pr.title,
        files: overlap,
        message: `Open PR #${pr.number} already touches ${overlap.join(", ")}`,
      });
    }
  }

  return {
    ok: conflicts.length === 0,
    taskId: wantedTask || null,
    files: wantedFiles,
    conflicts,
  };
}

export function buildDevBoardReport({
  backlog,
  pullRequests = [],
  checkTask,
  checkFiles,
} = {}) {
  const normalizedPrs = (pullRequests || []).map(normalizePullRequest);
  const knownIds = (backlog?.tasks || []).map((task) => task.id);
  const claims = detectBacklogClaims(normalizedPrs, { knownIds });
  const claimsByNumber = new Map(claims.map((claim) => [claim.number, claim.claimedIds]));
  const claimedIds = collectClaimedIds(normalizedPrs, { knownIds });
  const overlaps = computeFileOverlaps(normalizedPrs);
  const unblocked = rankUnblockedBacklog(backlog || { tasks: [], gates: [] }, claimedIds);
  const preflight =
    checkTask || (checkFiles && checkFiles.length)
      ? checkPreflight({
          taskId: checkTask,
          files: checkFiles,
          pullRequests: normalizedPrs,
          backlog,
        })
      : null;

  const openPullRequests = normalizedPrs
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((pr) => ({
      number: pr.number,
      draft: pr.draft,
      status: pr.draft ? "draft" : "ready",
      branch: pr.branch,
      ciGate: pr.ciGate,
      qaLabels: QA_LABELS.filter((label) => pr.labels.includes(label)),
      claimedIds: claimsByNumber.get(pr.number) || [],
      fileCount: pr.fileCount,
      title: pr.title,
      url: pr.url,
    }));

  return {
    generatedAt: new Date().toISOString(),
    openPullRequests,
    fileOverlaps: overlaps,
    claimedIds: uniqueSorted([...claimedIds]),
    unblockedBacklog: unblocked,
    preflight,
    overlapCount: overlaps.length,
    openCount: openPullRequests.length,
  };
}

export function formatTextReport(report) {
  const lines = [];
  lines.push("VoltQuote MX dev board");
  lines.push(`Open PRs: ${report.openCount}`);
  lines.push("");
  lines.push("Open pull requests");
  if (report.openPullRequests.length === 0) {
    lines.push("- (none)");
  } else {
    lines.push(
      padRow(["#", "State", "CI Gate", "QA labels", "Claims", "Files", "Branch"]),
    );
    for (const pr of report.openPullRequests) {
      lines.push(
        padRow([
          String(pr.number),
          pr.status,
          pr.ciGate,
          pr.qaLabels.join(",") || "—",
          pr.claimedIds.join(",") || "—",
          String(pr.fileCount),
          pr.branch,
        ]),
      );
    }
  }

  lines.push("");
  lines.push("File overlaps");
  if (report.fileOverlaps.length === 0) {
    lines.push("- none");
  } else {
    for (const overlap of report.fileOverlaps) {
      lines.push(
        `- ${overlap.path}  PRs ${overlap.pullRequests.map((n) => `#${n}`).join(", ")}`,
      );
    }
  }

  lines.push("");
  lines.push("Next unblocked backlog candidates");
  if (report.unblockedBacklog.length === 0) {
    lines.push("- (none)");
  } else {
    for (const task of report.unblockedBacklog) {
      lines.push(
        `- ${task.rank}. ${task.id} [${task.phase}/${task.track}/${task.effort}] ${task.title}`,
      );
    }
  }

  if (report.preflight) {
    lines.push("");
    lines.push("Pre-flight claim check");
    if (report.preflight.ok) {
      lines.push("- clear");
    } else {
      for (const conflict of report.preflight.conflicts) {
        lines.push(`- ${conflict.message}`);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

function padRow(cells) {
  const widths = [4, 6, 8, 28, 18, 5, 40];
  return cells
    .map((cell, index) => String(cell).padEnd(widths[index] || 12))
    .join(" ")
    .trimEnd();
}

export function parseArgs(argv) {
  const args = {
    json: false,
    help: false,
    failOnOverlap: false,
    checkTask: "",
    checkFiles: [],
    input: "",
    root: "",
  };
  const tokens = argv.slice(2);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === "--json") args.json = true;
    else if (token === "--help" || token === "-h") args.help = true;
    else if (token === "--fail-on-overlap") args.failOnOverlap = true;
    else if (token === "--check-task") {
      args.checkTask = tokens[i + 1] || "";
      i += 1;
    } else if (token.startsWith("--check-task=")) {
      args.checkTask = token.slice("--check-task=".length);
    } else if (token === "--check-files") {
      args.checkFiles = splitCsv(tokens[i + 1] || "");
      i += 1;
    } else if (token.startsWith("--check-files=")) {
      args.checkFiles = splitCsv(token.slice("--check-files=".length));
    } else if (token === "--input") {
      args.input = tokens[i + 1] || "";
      i += 1;
    } else if (token.startsWith("--input=")) {
      args.input = token.slice("--input=".length);
    } else if (token === "--root") {
      args.root = tokens[i + 1] || "";
      i += 1;
    } else if (token.startsWith("--root=")) {
      args.root = token.slice("--root=".length);
    } else {
      throw new Error(`unknown argument: ${token}`);
    }
  }
  return args;
}

function splitCsv(value) {
  return String(value || "")
    .split(",")
    .map((part) => normalizePath(part))
    .filter(Boolean);
}

export function helpText() {
  return `VoltQuote MX Code-Mode SDLC board (zero dependencies)

Usage:
  node scripts/dev-board.mjs [--json] [--fail-on-overlap]
  node scripts/dev-board.mjs --check-task TASK_ID --check-files path1,path2
  node scripts/dev-board.mjs --input fixture.json [--json]

Options:
  --json              Print the report as JSON
  --fail-on-overlap   Exit 1 when any file is touched by 2+ open PRs
  --check-task ID     Fail if an open PR already claims this backlog ID
  --check-files CSV   Fail if an open PR already touches any of these paths
  --input FILE        Read PRs (and optional backlog) from a JSON fixture
  --root DIR          Repo root (defaults to the parent of scripts/)
  --help              Show this help

Fixture shape:
  { "pullRequests": [ { "number", "title", "body", "headRefName", "isDraft",
      "labels", "files", "statusCheckRollup" } ], "backlog": { ... } }

Live mode shells out to:
  gh pr list --state open --limit 100 --json ${GH_PR_FIELDS}
`;
}

export function loadBacklog(root) {
  const path = join(root, "roadmap", "BACKLOG.json");
  if (!existsSync(path)) {
    throw new Error(`missing backlog: ${path}`);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

export function loadFixture(path) {
  const absolute = resolve(path);
  if (!existsSync(absolute)) {
    throw new Error(`missing fixture: ${absolute}`);
  }
  const data = JSON.parse(readFileSync(absolute, "utf8"));
  const pullRequests = Array.isArray(data)
    ? data
    : data.pullRequests || data.prs || data.openPullRequests || [];
  return {
    pullRequests,
    backlog: Array.isArray(data) ? null : data.backlog || null,
  };
}

export function fetchOpenPullRequests({ ghBin = "gh", cwd } = {}) {
  const which = spawnSync(ghBin, ["--version"], {
    encoding: "utf8",
    cwd,
  });
  if (which.error || which.status !== 0) {
    const reason = which.error?.code === "ENOENT"
      ? "gh is not installed or not on PATH"
      : (which.stderr || which.stdout || "gh --version failed").trim();
    const error = new Error(
      `Unable to list open PRs: ${reason}. Install GitHub CLI and authenticate, or re-run with --input <fixture.json>.`,
    );
    error.code = "GH_UNAVAILABLE";
    throw error;
  }

  const listed = spawnSync(
    ghBin,
    ["pr", "list", "--state", "open", "--limit", "100", "--json", GH_PR_FIELDS],
    { encoding: "utf8", cwd, maxBuffer: 20 * 1024 * 1024 },
  );
  if (listed.error || listed.status !== 0) {
    const detail = (listed.stderr || listed.stdout || listed.error?.message || "gh pr list failed").trim();
    const unauthenticated = /auth|login|HTTP 401|HTTP 403|GH_TOKEN|not logged/i.test(detail);
    const error = new Error(
      unauthenticated
        ? `Unable to list open PRs: gh is unauthenticated. Run gh auth login, or re-run with --input <fixture.json>.\n${detail}`
        : `Unable to list open PRs: ${detail}`,
    );
    error.code = unauthenticated ? "GH_UNAUTHENTICATED" : "GH_FAILED";
    throw error;
  }

  try {
    const parsed = JSON.parse(listed.stdout || "[]");
    if (!Array.isArray(parsed)) {
      throw new Error("gh pr list did not return a JSON array");
    }
    return parsed;
  } catch (error) {
    throw new Error(`Unable to parse gh pr list JSON: ${error.message}`);
  }
}

export function runCli(argv = process.argv, options = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error("Run node scripts/dev-board.mjs --help for usage.");
    return 1;
  }

  if (args.help) {
    process.stdout.write(helpText());
    return 0;
  }

  const root = resolveRoot(args.root || options.root);
  let backlog;
  let pullRequests;

  try {
    if (args.input) {
      const fixture = loadFixture(args.input);
      pullRequests = fixture.pullRequests;
      backlog = fixture.backlog || loadBacklog(root);
    } else {
      backlog = loadBacklog(root);
      pullRequests = fetchOpenPullRequests({
        ghBin: options.ghBin || process.env.VOLTQUOTE_GH_BIN || "gh",
        cwd: root,
      });
    }
  } catch (error) {
    const payload = {
      ok: false,
      error: error.message,
      code: error.code || "DEV_BOARD_ERROR",
    };
    if (args.json) console.error(JSON.stringify(payload, null, 2));
    else console.error(error.message);
    return 1;
  }

  const report = buildDevBoardReport({
    backlog,
    pullRequests,
    checkTask: args.checkTask,
    checkFiles: args.checkFiles,
  });

  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(formatTextReport(report));

  if (report.preflight && !report.preflight.ok) return 1;
  if (args.failOnOverlap && report.fileOverlaps.length > 0) return 1;
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  process.exitCode = runCli(process.argv);
}
