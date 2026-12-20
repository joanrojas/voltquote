import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("npm run test:db package builds", () => {
  it("builds workspace packages before Postgres lost-sale tests so a clean npm ci can import @voltquote/schema", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    const testDb = pkg.scripts["test:db"];
    assert.equal(typeof testDb, "string");

    const requiredBuilds = [
      "npm run build -w @voltquote/schema",
      "npm run build -w @voltquote/pricing",
      "npm run build -w @voltquote/sandbox",
      "npm run build -w @voltquote/ai-matching",
      "npm run build -w @voltquote/erp-connectors",
    ];
    for (const build of requiredBuilds) {
      assert.match(testDb, new RegExp(build.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.ok(
        testDb.indexOf(build) < testDb.indexOf("npm run test:db -w @voltquote/web"),
        `${build} must run before the web Postgres tests`,
      );
    }
    assert.match(testDb, /npm run test:db -w @voltquote\/schema/);
    assert.match(testDb, /npm run test:db -w @voltquote\/web/);
  });
});
