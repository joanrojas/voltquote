#!/usr/bin/env node
// Read-only. Fixtures contain { pullRequests: [REST pull + checks, reviews,
// headCommittedAt and (for label-only requests) changesRequestedAt] }.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseMetadata } from "./pr-factory-guard.mjs";

const buckets = [
  "ci_stuck", "changes_requested_idle", "safe_automerge_stalled",
  "human_merge_queue", "awaiting_qa",
];

function labels(pr) {
  return new Set((pr.labels ?? []).map(label => label.name ?? label));
}

function isReady(pr) {
  return !(pr.draft || pr.isDraft) && (pr.state ?? "open").toLowerCase() === "open";
}

function headSha(pr) {
  return pr.head?.sha ?? pr.headRefOid ?? pr.headSha;
}

function latestGate(pr, sha) {
  // A queued rerun supersedes the previous result, including a previous success.
  const started = run => Date.parse(run.started_at ?? run.startedAt ?? run.completed_at ?? run.completedAt);
  return (pr.checks ?? pr.statusCheckRollup ?? [])
    .filter(run => run.name === "CI Gate" && (!run.head_sha || run.head_sha === sha))
    .sort((a, b) => b.id - a.id || started(b) - started(a))[0];
}

export function classifyPullRequest(pr, now) {
  if (!isReady(pr)) return null;
  const sha = headSha(pr);
  const tags = labels(pr);
  const committed = Date.parse(pr.headCommittedAt);
  const sinceCommit = time => !Number.isFinite(committed) || Date.parse(time) >= committed;
  const olderThan = (time, minutes) => now - Date.parse(time) > minutes * 60_000;
  const gate = latestGate(pr, sha);
  const finished = gate?.completed_at ?? gate?.completedAt;
  const completed = !gate?.status || gate.status.toLowerCase() === "completed";
  const result = completed && sinceCommit(finished) ? gate?.conclusion?.toLowerCase() : null;
  if (result === "failure" && olderThan(finished, 15)) return "ci_stuck";

  const reviews = (pr.reviews ?? [])
    .filter(r => r.state !== "PENDING" && r.state !== "DISMISSED")
    .sort((a, b) => Date.parse(b.submitted_at) - Date.parse(a.submitted_at) || b.id - a.id);
  const atHead = review => review.commit_id === sha && sinceCommit(review.submitted_at);
  const latest = reviews[0];
  const requested = latest?.state === "CHANGES_REQUESTED" && atHead(latest);
  const labeled = tags.has("changes-requested");
  // Use the label event for requests made without a review. PR updated_at also
  // changes on unrelated activity and cannot establish how old the request is.
  const labelTime = labeled && sinceCommit(pr.changesRequestedAt) ? pr.changesRequestedAt : null;
  const requestTime = requested ? latest.submitted_at : labelTime;
  if (requestTime && olderThan(requestTime, 20)) return "changes_requested_idle";
  if (result !== "success") return null;
  if (tags.has("qa-approved")) {
    if (labeled || requested || tags.has("do-not-merge")) return null;
    if (tags.has("needs-human-review")) return "human_merge_queue";
    return olderThan(finished, 10) ? "safe_automerge_stalled" : null;
  }
  return !requestTime && !reviews.some(atHead) ? "awaiting_qa" : null;
}

export function buildReport(pullRequests, now) {
  const report = Object.fromEntries(buckets.map(name => [name, []]));
  for (const pr of [...pullRequests].sort((a, b) => a.number - b.number)) {
    const bucket = classifyPullRequest(pr, now);
    if (!bucket) continue;
    const { ownerAgent, runId } = parseMetadata(pr.body);
    report[bucket].push({
      number: pr.number, url: pr.html_url ?? pr.url, headSha: headSha(pr), ownerAgent, runId,
    });
  }
  return report;
}

function api(path, paginate = true) {
  const flags = paginate ? ["--paginate", "--slurp"] : [];
  return JSON.parse(execFileSync("gh", ["api", "--method", "GET", ...flags, "repos/{owner}/{repo}/" + path], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
  }));
}

export function livePullRequests() {
  return api("pulls?state=open&per_page=100").flat().filter(isReady).map(pr => {
    const sha = pr.head.sha;
    const checks = api("commits/" + sha + "/check-runs?per_page=100").flatMap(page => page.check_runs);
    const reviews = api("pulls/" + pr.number + "/reviews?per_page=100").flat();
    let changesRequestedAt, headCommittedAt;
    if (labels(pr).has("changes-requested")) {
      const events = api("issues/" + pr.number + "/events?per_page=100").flat();
      changesRequestedAt = events.filter(event =>
        event.event === "labeled" && event.label.name === "changes-requested"
      ).sort((a, b) => b.id - a.id)[0]?.created_at;
      headCommittedAt = api("git/commits/" + sha, false).committer.date;
    }
    return { ...pr, checks, reviews, changesRequestedAt, headCommittedAt };
  });
}

function main() {
  const { values } = parseArgs({ options: {
    json: { type: "boolean" }, now: { type: "string" }, input: { type: "string" },
  } });
  const now = values.now === undefined ? Date.now() : Date.parse(values.now);
  if (!Number.isFinite(now)) throw new Error("Expected --now <ISO timestamp>");
  const data = values.input === undefined ? livePullRequests() : JSON.parse(readFileSync(values.input, "utf8"));
  const report = buildReport(Array.isArray(data) ? data : data.pullRequests, now);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else for (const [bucket, prs] of Object.entries(report)) {
    console.log(bucket + " (" + prs.length + ")");
    for (const pr of prs) console.log("  #" + pr.number, pr.ownerAgent ?? "-", pr.runId ?? "-", pr.url ?? "");
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
