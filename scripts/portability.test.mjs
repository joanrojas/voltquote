import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const tracked = execFileSync("git", ["ls-files", "--stage"], { cwd: repoRoot, encoding: "utf8" })
  .trim()
  .split("\n")
  .map((line) => ({ mode: line.slice(0, 6), path: line.slice(line.indexOf("\t") + 1) }));

describe("Windows worktree portability", () => {
  it("tracks no symlinks, which check out as plain text files on Windows", () => {
    assert.deepEqual(
      tracked.filter((entry) => entry.mode === "120000").map((entry) => entry.path),
      [],
    );
  });

  it("keeps package scripts runnable under cmd.exe", () => {
    // test:go and db scripts need Go or bash and are not part of the everyday Windows loop.
    const exempt = new Set(["test:go", "db:migrate", "dev:bootstrap"]);
    const posixOnly = /\bmkdir -p\b|\brm -rf?\b|(^|&& )cp |\$\{/;
    const manifests = tracked.filter((entry) => /(^|\/)package\.json$/.test(entry.path));
    for (const { path } of manifests) {
      const { scripts = {} } = JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
      for (const [name, command] of Object.entries(scripts)) {
        if (!exempt.has(name)) assert.doesNotMatch(command, posixOnly, `${path} "${name}"`);
      }
    }
  });
});
