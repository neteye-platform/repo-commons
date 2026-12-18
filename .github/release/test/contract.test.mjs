// Fails when a release-please update adds, removes or deprecates something we
// rely on, or changes its behaviour on a real repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Errors, GitHub, Manifest } from "release-please";
import semver from "semver";
import { currentRelease, highestTag } from "../lib/versions.mjs";
import { MANIFEST_FILE, run } from "../release.mjs";
import { SNAPSHOT, snapshot } from "./snapshot.mjs";

describe("release-please contract", () => {
  it("offers the same options and types as the reviewed snapshot", () => {
    assert.deepEqual(
      snapshot(),
      JSON.parse(readFileSync(SNAPSHOT, "utf8")),
      "release-please changed: review its release notes, adapt the code, then run `npm run snapshot`",
    );
  });

  it("still has the API that release.mjs uses", () => {
    assert.equal(typeof GitHub.create, "function");
    for (const method of ["getFileJson", "getFileContentsOnBranch", "buildChangeSet"]) {
      assert.equal(typeof GitHub.prototype[method], "function", method);
    }
    for (const error of ["FileNotFoundError", "DuplicateReleaseError"]) {
      assert.equal(typeof Errors[error], "function", error);
    }
    assert.equal(typeof Manifest.fromManifest, "function");
    const methods = ["buildReleases", "buildPullRequests", "createReleases", "createPullRequests", "maybeUpdateExistingPullRequest"];
    for (const method of methods) {
      assert.equal(typeof Manifest.prototype[method], "function", method);
    }
  });

  it("dry-runs on a released repository without warnings", { timeout: 300_000 }, async (t) => {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      assert.ok(!process.env.CI, "GITHUB_TOKEN is required in CI");
      t.skip("GITHUB_TOKEN is not set");
      return;
    }
    const repository = process.env.CONTRACT_REPOSITORY ?? "neteye-platform/elastic-query-tenant-relay";
    const repoDir = mkdtempSync(join(tmpdir(), "release-contract-"));
    execFileSync("git", ["clone", "--quiet", "--filter=blob:none", `https://github.com/${repository}.git`, repoDir]);
    const git = (...args) => execFileSync("git", ["-C", repoDir, ...args], { encoding: "utf8" }).trim();
    const defaultBranch = git("branch", "--show-current");
    // From the second-highest tag there are always unreleased commits, so the
    // dry-run proposes a pull request whatever the repository released.
    const older = highestTag(git("tag", "--merged", "HEAD").split("\n").filter((tag) => tag !== currentRelease(repoDir, true)?.tag), true);
    assert.ok(older, `${repository} needs at least two release tags`);
    git("checkout", "--quiet", "--detach", older.tag);
    // The manifest of an adopting repository would stop the bootstrap from
    // the older tag, so the remote file counts as missing.
    const read = GitHub.prototype.getFileContentsOnBranch;
    t.mock.method(GitHub.prototype, "getFileContentsOnBranch", function (path, branch) {
      return path === MANIFEST_FILE ? Promise.reject(new Errors.FileNotFoundError(path)) : read.call(this, path, branch);
    });

    const result = await run({ token, repository, targetBranch: defaultBranch, defaultBranch, repoDir, dryRun: true });
    assert.ok(result.previous, `${repository} needs at least one release tag`);
    // Release types list optional files; a missing one is expected.
    assert.deepEqual(
      result.warnings.filter((warning) => !/^file \S+ did not exist$/.test(warning)),
      [],
    );
    assert.equal(result.previous.tag, older.tag);
    // Without it the loops below check nothing.
    assert.equal(result.pullRequests.length, 1, `${repository} needs a release after ${older.tag}`);
    for (const files of result.changedFiles) {
      assert.ok(files.includes(MANIFEST_FILE), `the release pull request changes ${MANIFEST_FILE}`);
    }
    for (const pullRequest of result.pullRequests) {
      const version = /release (\S+)$/.exec(pullRequest.title.toString())?.[1];
      assert.ok(semver.gt(version, result.previous.version), `${version} > ${result.previous.version}`);
      assert.match(pullRequest.body.toString(), new RegExp(`^## \\[${version.replaceAll(".", "\\.")}\\]`, "m"));
    }
  });
});
