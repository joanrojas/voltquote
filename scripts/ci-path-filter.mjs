#!/usr/bin/env node
/**
 * Deterministic CI path classifier. Zero external dependencies.
 *
 * Conservative PR filters: a safety job is skipped only when every changed
 * path is outside that job's allowlist. Push events and git-diff failures
 * fail safe to the full suite.
 *
 * Usage:
 *   node scripts/ci-path-filter.mjs --event push
 *   node scripts/ci-path-filter.mjs --base <sha> --head <sha>
 *   node scripts/ci-path-filter.mjs [--files] <path>...
 *
 * Prints JSON to stdout. When GITHUB_OUTPUT is set, also writes
 * postgres_rls, playwright_e2e, and windows_sync as true/false.
 */
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const FLAG_NAMES = ["postgres_rls", "playwright_e2e", "windows_sync"];

export const ALL_TRUE = Object.freeze({
  postgres_rls: true,
  playwright_e2e: true,
  windows_sync: true,
});

export const ALL_FALSE = Object.freeze({
  postgres_rls: false,
  playwright_e2e: false,
  windows_sync: false,
});

export const FILTERS = Object.freeze({
  windows_sync: Object.freeze([
    "agents/windows-sync-agent/**",
    ".github/workflows/ci.yml",
    "scripts/ci-path-filter.mjs",
  ]),
  postgres_rls: Object.freeze([
    "packages/schema/**",
    "scripts/db-migrate*",
    "services/erp-connectors/**",
    "app/api/**",
    "src/lib/**",
    "src/lib/demo-session.ts",
    "apps/web/src/lib/demo-session.ts",
    // Postgres-backed web tests run only under `npm run test:db`.
    "apps/web/test/*-pg.test.ts",
    "middleware.*",
    "cursor/**",
    "tsconfig*.json",
    "package.json",
    "package-lock.json",
    ".github/workflows/ci.yml",
    "scripts/ci-path-filter.mjs",
  ]),
  playwright_e2e: Object.freeze([
    "app/**",
    "src/**",
    "apps/web/**",
    "packages/**",
    "services/**",
    "tests/**",
    "next.config.*",
    "playwright.config.*",
    "playwright.*.config.*",
    "src/lib/demo-session.ts",
    "apps/web/src/lib/demo-session.ts",
    "tailwind.config.*",
    "postcss.config.*",
    "tsconfig*.json",
    "middleware.*",
    "cursor/**",
    "package.json",
    "package-lock.json",
    ".github/workflows/ci.yml",
    "scripts/ci-path-filter.mjs",
  ]),
});

export function normalizePath(filePath) {
  return String(filePath ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .trim();
}

function escapeRegex(value) {
  return value.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function globToRegExp(pattern) {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i += 1;
        if (pattern[i + 1] === "/") i += 1;
      } else {
        source += "[^/]*";
      }
      continue;
    }
    source += escapeRegex(char);
  }
  return new RegExp(`^${source}$`);
}

export function matchesPattern(filePath, pattern) {
  const file = normalizePath(filePath);
  const pat = normalizePath(pattern);
  if (!file || !pat) return false;

  if (pat.endsWith("/**")) {
    const prefix = pat.slice(0, -3);
    return file === prefix || file.startsWith(`${prefix}/`);
  }

  const matcher = globToRegExp(pat);
  if (matcher.test(file)) return true;

  // Basename-only globs such as next.config.* also match nested copies.
  if (!pat.includes("/")) {
    const base = file.split("/").pop() ?? "";
    return matcher.test(base);
  }
  return false;
}

export function classifyPaths(paths) {
  const files = [...new Set((paths ?? []).map(normalizePath).filter(Boolean))];
  const flags = { ...ALL_FALSE };
  for (const flag of FLAG_NAMES) {
    flags[flag] = files.some((file) => FILTERS[flag].some((pattern) => matchesPattern(file, pattern)));
  }
  return flags;
}

function decodeGitQuotedPath(line) {
  if (!(line.startsWith('"') && line.endsWith('"'))) return line;
  const inner = line.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== "\\") {
      bytes.push(inner.charCodeAt(i));
      continue;
    }
    const next = inner[i + 1];
    if (next >= "0" && next <= "7") {
      let octal = next;
      let consumed = 1;
      while (consumed < 3 && inner[i + 1 + consumed] >= "0" && inner[i + 1 + consumed] <= "7") {
        octal += inner[i + 1 + consumed];
        consumed += 1;
      }
      bytes.push(parseInt(octal, 8));
      i += consumed;
      continue;
    }
    const escaped = { n: 10, t: 9, r: 13, '"': 34, "\\": 92 }[next];
    bytes.push(escaped ?? next.charCodeAt(0));
    i += 1;
  }
  return Buffer.from(bytes).toString("utf8");
}

function splitLines(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => decodeGitQuotedPath(line.trim()))
    .filter(Boolean);
}

const GIT_DIFF_ARGS = ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames"];

export function listChangedFiles(base, head, cwd = process.cwd()) {
  const threeDot = spawnSync("git", [...GIT_DIFF_ARGS, `${base}...${head}`], {
    cwd,
    encoding: "utf8",
  });
  if (threeDot.status === 0) {
    return { ok: true, files: splitLines(threeDot.stdout) };
  }

  const twoDot = spawnSync("git", [...GIT_DIFF_ARGS, base, head], {
    cwd,
    encoding: "utf8",
  });
  if (twoDot.status === 0) {
    return { ok: true, files: splitLines(twoDot.stdout) };
  }

  const error = (threeDot.stderr || twoDot.stderr || threeDot.error?.message || "git diff failed").trim();
  return { ok: false, files: [], error };
}

export function parseArgs(argv) {
  const args = { event: null, base: null, head: null, files: [], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--event") {
      args.event = argv[++i] ?? null;
    } else if (arg === "--base") {
      args.base = argv[++i] ?? null;
    } else if (arg === "--head") {
      args.head = argv[++i] ?? null;
    } else if (arg === "--files") {
      args.files.push(...argv.slice(i + 1));
      break;
    } else if (arg.startsWith("--")) {
      throw new Error(`unknown argument: ${arg}`);
    } else {
      args.files.push(arg);
    }
  }
  return args;
}

export function classifyFromArgs(args, options = {}) {
  const event = String(args.event || options.eventName || "").trim();
  if (event === "push") {
    return { flags: { ...ALL_TRUE }, reason: "push", files: [] };
  }

  if (args.base || args.head) {
    if (!args.base || !args.head) {
      return { flags: { ...ALL_TRUE }, reason: "missing-sha", files: [] };
    }
    const listed = listChangedFiles(args.base, args.head, options.cwd);
    if (!listed.ok) {
      return { flags: { ...ALL_TRUE }, reason: "git-diff-failed", files: [], error: listed.error };
    }
    return { flags: classifyPaths(listed.files), reason: "git-diff", files: listed.files };
  }

  if (args.files.length > 0) {
    const files = args.files.map(normalizePath).filter(Boolean);
    return { flags: classifyPaths(files), reason: "files", files };
  }

  // No usable input: fail safe so CI never silently skips a safety job.
  return { flags: { ...ALL_TRUE }, reason: "no-input", files: [] };
}

function outputValue(value) {
  return value ? "true" : "false";
}

export function writeGithubOutput(flags, outputPath = process.env.GITHUB_OUTPUT) {
  if (!outputPath) return;
  const body = FLAG_NAMES.map((name) => `${name}=${outputValue(flags[name])}`).join("\n") + "\n";
  appendFileSync(outputPath, body);
}

export function main(argv = process.argv.slice(2), options = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(`Usage:
  node scripts/ci-path-filter.mjs --event push
  node scripts/ci-path-filter.mjs --base <sha> --head <sha>
  node scripts/ci-path-filter.mjs [--files] <path>...`);
    return 0;
  }

  const classified = classifyFromArgs(args, options);
  writeGithubOutput(classified.flags, options.githubOutput ?? process.env.GITHUB_OUTPUT);
  const payload = {
    postgres_rls: classified.flags.postgres_rls,
    playwright_e2e: classified.flags.playwright_e2e,
    windows_sync: classified.flags.windows_sync,
    reason: classified.reason,
    files: classified.files,
  };
  if (classified.error) payload.error = classified.error;
  console.log(JSON.stringify(payload, null, 2));
  return 0;
}

const invokedDirectly =
  Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;

if (invokedDirectly) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
