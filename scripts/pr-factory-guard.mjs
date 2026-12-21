#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const sensitiveFiles = new Set([
  "AGENTS.md", "scripts/check-agents-md.mjs", "scripts/ci-path-filter.mjs",
  "scripts/pr-factory-guard.mjs", "src/lib/viewer-identity.ts", "src/lib/demo-session.ts",
  "src/lib/pin-rate-limit.ts", "src/lib/tenant.ts", "src/lib/approval-gates.ts",
  "src/lib/upload-limits.ts", "src/lib/pricing-bridge.ts", "src/lib/http.ts",
]);
const sensitiveDirectories = [
  ".github/workflows/", ".cursor/rules/", "packages/schema/", "supabase/migrations/",
  "packages/pricing/", "app/api/auth/", "app/api/session/", "app/api/webhooks/",
  "src/lib/inbound/",
];

function normalize(path) {
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isSensitivePath(path) {
  const file = normalize(path).replace(/^apps\/web\//, "");
  return sensitiveFiles.has(file) ||
    sensitiveDirectories.some((dir) => file.startsWith(dir)) ||
    file.startsWith("cursor/identity") || /^middleware\.[^/]+$/.test(file) ||
    /^playwright(\.[^/]+)?\.config\.[^/]+$/.test(file);
}

export function checkSensitive(files) {
  const matchedFiles = files.filter(isSensitivePath);
  return { needsHumanReview: matchedFiles.length > 0, matchedFiles };
}

// A missing declaration is a legacy PR. Empty or duplicate declarations grant no paths.
export function parseMetadata(body) {
  const meta = { ownerAgent: null, runId: null, allowedPaths: null };
  let collecting = false;
  let duplicate = false;
  for (const raw of String(body ?? "").split(/\r\n?|\n/)) {
    const line = raw.trim();
    const field = /^(Owner-Agent|Run-ID|Allowed-Paths):\s*(.*)$/i.exec(line);
    if (field) {
      const key = field[1].toLowerCase();
      collecting = key === "allowed-paths";
      if (!collecting) {
        const value = field[2];
        // Keep routing fields plain and safe for text output.
        const valid = key === "owner-agent" ? /^[\p{L}\p{N} @._/-]{1,128}$/u : /^[\w./:-]{1,128}$/;
        meta[key === "owner-agent" ? "ownerAgent" : "runId"] = valid.test(value) ? value : null;
        continue;
      }
      duplicate = meta.allowedPaths !== null;
      meta.allowedPaths = [];
    } else if (!line || /^(#|<|~~~|```|[\w-]+:)/.test(line)) {
      collecting = false;
    }
    if (collecting && !duplicate) {
      const paths = (field ? field[2] : line.replace(/^[-*]\s+/, "")).split(",");
      for (const part of paths) {
        if (part.trim()) meta.allowedPaths.push(normalize(part.trim()));
      }
    }
  }
  return meta;
}

function validPath(path) {
  return !/[\x00-\x1f]|^[A-Za-z]:/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..");
}

// Match a sequence with one wildcard token. Retry only the last wildcard,
// avoiding recursive backtracking or compiling PR text into regular expressions.
function matchSequence(items, pattern, wildcard, equals) {
  let i = 0, j = 0, star = -1, retry = 0;
  while (i < items.length) {
    if (pattern[j] === wildcard) {
      star = j++;
      retry = i;
    } else if (j < pattern.length && equals(items[i], pattern[j])) {
      i++;
      j++;
    } else if (star >= 0) {
      j = star + 1;
      i = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[j] === wildcard) j++;
  return j === pattern.length;
}

function matchSegment(segment, pattern) {
  return matchSequence(segment, pattern, "*", (a, b) => a === b);
}

export function checkScope(files, allowedPaths) {
  if (allowedPaths === null) return { outOfScope: [] };
  const patterns = allowedPaths.map(normalize).filter(validPath).map((path) => path.split("/"));
  const outOfScope = files.filter((file) => {
    const path = normalize(file);
    if (!validPath(path)) return true;
    const parts = path.split("/");
    return !patterns.some((pattern) => matchSequence(parts, pattern, "**", matchSegment));
  });
  return { outOfScope };
}

export function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: {
      "check-sensitive": { type: "boolean" }, "check-scope": { type: "boolean" },
      "parse-meta": { type: "boolean" }, "body-file": { type: "string" },
      files: { type: "boolean" },
    },
  });
  if ([values["check-sensitive"], values["check-scope"], values["parse-meta"]].filter(Boolean).length !== 1 ||
      (!values.files && positionals.length)) {
    throw new Error("Specify one of --check-sensitive, --check-scope, --parse-meta and optional --body-file PATH or --files PATH...");
  }
  const bodyFile = values["body-file"];
  const meta = parseMetadata(bodyFile === undefined ? process.env.PR_BODY : readFileSync(bodyFile, "utf8"));
  if (values["parse-meta"]) {
    console.log(JSON.stringify(meta));
    return 0;
  }
  const files = values.files ? positionals : readFileSync(0, "utf8").split(/\r?\n/).filter(Boolean);
  const result = values["check-sensitive"] ? checkSensitive(files) : checkScope(files, meta.allowedPaths);
  console.log(JSON.stringify(result));
  return result.outOfScope?.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main();
}
