import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { releaseType } from "./release-policy.mjs";
import { planReleases, publishReleases } from "./publish-release.mjs";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "dolphin-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--initial-branch=main");
  git("config", "user.name", "Release Test");
  git("config", "user.email", "release-test@example.invalid");
  const commit = title => {
    git("add", ".");
    git("commit", "--allow-empty", "-m", title);
    return git("rev-parse", "HEAD");
  };
  commit("Historical release");
  git("tag", "v0.1.3");
  commit("Historical unversioned changes");
  mkdirSync(join(cwd, "scripts"));
  writeFileSync(join(cwd, "scripts/publish-release.mjs"), "// Release automation starts here.\n");
  const initial = commit("ci: automate releases");
  return { cwd, git, commit, initial };
}

test("PR titles determine patch, minor and breaking releases for every accepted type", () => {
  assert.equal(releaseType("fix(memory): preserve context"), "patch");
  assert.equal(releaseType("feat: add profiles"), "minor");
  assert.equal(releaseType("feat(api)!: change profile API"), "major");
  assert.equal(releaseType("fix!: remove obsolete API"), "major");
  for (const type of ["docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"]) {
    assert.equal(releaseType(`${type}: update project`), "patch");
  }
  assert.equal(releaseType('fix: keep $(commands) and "quotes" as plain text'), "patch");
  for (const title of [undefined, "Update project", "feat:", "feat: ", "unknown: update", "feat: valid\nextra", "feat(): empty scope"]) {
    assert.throws(() => releaseType(title), /Conventional Commits/);
  }
});

test("first automated release skips historical unversioned commits", t => {
  const f = fixture(t);
  assert.deepEqual(planReleases(f.cwd, f.initial), [{ sha: f.initial, tag: "v0.1.4", title: "ci: automate releases" }]);
});

test("close or out-of-order workflow runs still publish each merge at its exact commit", async t => {
  const f = fixture(t);
  const feature = f.commit("feat: add agent profiles");
  const fix = f.commit("fix: keep memories isolated");
  const requests = [];
  const request = async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/example/dolphin/releases");
    assert.equal(options.method, "POST");
    const payload = JSON.parse(options.body);
    requests.push(payload);
    return Response.json({ html_url: `https://github.com/example/dolphin/releases/tag/${payload.tag_name}` }, { status: 201 });
  };
  await publishReleases({ cwd: f.cwd, sha: fix, repository: "example/dolphin", token: "test-only", request });
  assert.deepEqual(requests.map(r => [r.tag_name, r.target_commitish]), [
    ["v0.1.4", f.initial], ["v0.2.0", feature], ["v0.2.1", fix],
  ]);
  for (const commit of [fix, feature, f.initial]) {
    assert.deepEqual(await publishReleases({ cwd: f.cwd, sha: commit, repository: "example/dolphin", token: "test-only", request }), []);
  }
  assert.equal(requests.length, 3, "retries must not publish duplicates");
});

test("a failed publication can resume without recreating completed releases", async t => {
  const f = fixture(t);
  const head = f.commit("feat!: replace the profile API");
  let fail = true;
  const published = [];
  const request = async (_, options) => {
    const payload = JSON.parse(options.body);
    if (fail && payload.target_commitish === head) return Response.json({ message: "Temporary failure" }, { status: 503 });
    published.push(payload.tag_name);
    return Response.json({ html_url: payload.tag_name }, { status: 201 });
  };
  const options = { cwd: f.cwd, sha: head, repository: "example/dolphin", token: "test-only", request };
  await assert.rejects(publishReleases(options), /503/);
  fail = false;
  await publishReleases(options);
  assert.deepEqual(published, ["v0.1.4", "v1.0.0"]);
  assert.equal(f.git("rev-parse", "v1.0.0"), head);
});
