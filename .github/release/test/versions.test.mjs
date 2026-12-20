import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { highestStable, pickRelease } from "../lib/releases.mjs";
import { currentRelease, highestTag, reachableTags } from "../lib/versions.mjs";

describe("highestTag", () => {
  it("compares semantic versions, not strings", () => {
    assert.deepEqual(highestTag(["v1.9.0", "v1.10.0", "v1.2.0"], true), { tag: "v1.10.0", version: "1.10.0" });
  });

  it("follows include-v-in-tag and ignores other tags", () => {
    const tags = ["v2.0.0", "1.0.2", "latest", "nightly-2026", "1.0.10"];
    assert.equal(highestTag(tags, true).tag, "v2.0.0");
    assert.equal(highestTag(tags, false).tag, "1.0.10");
  });

  it("accepts both formats without include-v-in-tag", () => {
    assert.equal(highestTag(["v1.0.0", "1.2.0"]).tag, "1.2.0");
  });

  it("ranks a pre-release below its release", () => {
    assert.equal(highestTag(["v1.0.0-rc.1", "v1.0.0"], true).tag, "v1.0.0");
    assert.equal(highestTag(["v0.9.0", "v1.0.0-rc.1"], true).tag, "v1.0.0-rc.1");
  });

  it("accepts build metadata", () => {
    assert.deepEqual(highestTag(["v1.2.2", "v1.2.3+build.5"], true), { tag: "v1.2.3+build.5", version: "1.2.3+build.5" });
  });

  it("returns nothing without release tags", () => {
    assert.equal(highestTag([], true), undefined);
  });
});

describe("currentRelease", () => {
  it("only sees the tags reachable from HEAD", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-versions-"));
    const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first");
    git("tag", "v1.0.0");
    git("switch", "-q", "-c", "maint-1");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "fix");
    git("tag", "v1.0.1");
    git("switch", "-q", "main");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "feat");
    git("tag", "v1.1.0");
    assert.equal(currentRelease(dir, true).tag, "v1.1.0");
    git("switch", "-q", "maint-1");
    assert.equal(currentRelease(dir, true).tag, "v1.0.1");
    // The history of a release commit, not of the checkout.
    assert.deepEqual(reachableTags(dir, "v1.1.0").sort(), ["v1.0.0", "v1.1.0"]);
  });
});

describe("highestStable", () => {
  it("skips drafts, pre-releases and pre-release versions", () => {
    const releases = [
      { id: 1, tag_name: "v1.1.8" },
      { id: 2, tag_name: "v1.0.14" },
      { id: 3, tag_name: "v1.2.0", draft: true },
      { id: 4, tag_name: "v1.2.0-rc.1", prerelease: true },
      { id: 5, tag_name: "v2.0.0-rc.1" },
    ];
    assert.equal(highestStable(releases).id, 1);
  });

  it("compares releases across tag formats", () => {
    assert.equal(highestStable([{ id: 1, tag_name: "v1.0.0" }, { id: 2, tag_name: "1.1.0" }]).id, 2);
  });
});

describe("pickRelease", () => {
  const app = { login: "steward[bot]" };
  const releases = [
    { id: 1, tag_name: "v1.0.0", target_commitish: "a", author: app },
    { id: 2, tag_name: "v1.0.1", target_commitish: "b", draft: true, author: app },
    { id: 3, tag_name: "v1.0.1", target_commitish: "b", author: app },
    { id: 4, tag_name: "v1.0.3", target_commitish: "d", draft: true, author: app },
    { id: 5, tag_name: "v1.0.2", target_commitish: "c", draft: true, author: app },
    { id: 6, tag_name: "v1.0.4", target_commitish: "e", draft: true, author: app },
    { id: 7, tag_name: "v1.0.4", target_commitish: "e", draft: true, author: app },
    { id: 8, tag_name: "nightly", target_commitish: "e", author: app },
    { id: 9, tag_name: "v0.9.0", target_commitish: "z", draft: true, author: { login: "someone" } },
  ];
  const reachable = new Set(["v0.9.0", "v1.0.0", "v1.0.1", "v1.0.2", "v1.0.3"]);
  const pick = (head, options = {}) =>
    pickRelease(releases, { head, reachable, author: "steward[bot]", ...options });

  it("prefers the published release of the pushed commit over a leftover draft", () => {
    assert.deepEqual(pick("b"), { release: releases[2], own: true });
  });

  it("takes a draft of the pushed commit and ignores tags without a version", () => {
    assert.deepEqual([pick("e").release.tag_name, pick("e").own], ["v1.0.4", true]);
  });

  it("takes the release of an earlier merge that this run created", () => {
    // The tag is new, so it is not in the clone yet.
    const created = [...releases, { id: 10, tag_name: "v1.1.0", target_commitish: "old", draft: true, author: app }];
    const own = (options) => pickRelease(created, { head: "x", reachable, author: "steward[bot]", ...options });
    assert.deepEqual(own({ createdId: 10 }), { release: created[9], own: true });
    // createReleases failed on the labels and returned nothing.
    assert.deepEqual(own({ candidates: ["v1.1.0"] }), { release: created[9], own: true });
    assert.equal(own({}).release.id, 5);
  });

  it("otherwise takes the lowest pending draft of the App on the branch", () => {
    assert.deepEqual(pick("x"), { release: releases[4], own: false });
    assert.equal(pick("x", { author: undefined }).release.id, 9);
    assert.equal(pick("x", { reachable: new Set() }), undefined);
  });
});
