import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { buildConfig, merge, readOverride, readYaml, toManifestConfig, validate } from "../lib/config.mjs";
import { loadConfig } from "../release.mjs";

function repo(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-config-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

describe("merge", () => {
  it("merges objects, replaces lists and scalars, removes null keys", () => {
    const base = { a: 1, list: [1, 2], nested: { x: 1, y: 2 }, gone: true };
    const result = merge(base, { a: 2, list: [3], nested: { y: 3 }, gone: null });
    assert.deepEqual(result, { a: 2, list: [3], nested: { x: 1, y: 3 } });
    assert.deepEqual(base.nested, { x: 1, y: 2 });
  });
});

describe("buildConfig", () => {
  const defaults = {
    config: { "release-type": "simple", versioning: "default", draft: false },
    maintenance: { versioning: "always-bump-patch" },
    detect: [
      { file: "Cargo.toml", config: { "release-type": "rust" } },
      { file: "package.json", config: { "release-type": "node" } },
    ],
  };

  it("uses the first matching detect rule", () => {
    const dir = repo({ "package.json": "{}", "Cargo.toml": "" });
    assert.equal(buildConfig({ defaults, override: {}, repoDir: dir, maintenance: false })["release-type"], "rust");
  });

  it("falls back to the defaults when nothing matches", () => {
    assert.equal(buildConfig({ defaults, override: {}, repoDir: repo(), maintenance: false })["release-type"], "simple");
  });

  it("applies the maintenance layers only on maintenance branches", () => {
    const override = { config: { draft: true }, maintenance: { versioning: "always-bump-minor" } };
    const main = buildConfig({ defaults, override, repoDir: repo(), maintenance: false });
    const maint = buildConfig({ defaults, override, repoDir: repo(), maintenance: true });
    assert.deepEqual([main.versioning, main.draft], ["default", true]);
    assert.deepEqual([maint.versioning, maint.draft], ["always-bump-minor", true]);
    assert.equal(buildConfig({ defaults, override: {}, repoDir: repo(), maintenance: true }).versioning, "always-bump-patch");
  });

  it("keeps the central maintenance rules over the repository config", () => {
    const override = { config: { versioning: "always-bump-minor" } };
    assert.equal(buildConfig({ defaults, override, repoDir: repo(), maintenance: false }).versioning, "always-bump-minor");
    assert.equal(buildConfig({ defaults, override, repoDir: repo(), maintenance: true }).versioning, "always-bump-patch");
  });

  it("lets the repository override the detected release type", () => {
    const override = { config: { "release-type": "simple" } };
    const dir = repo({ "Cargo.toml": "" });
    assert.equal(buildConfig({ defaults, override, repoDir: dir, maintenance: false })["release-type"], "simple");
  });
});

describe("readOverride", () => {
  it("returns nothing without the file", () => {
    assert.deepEqual(readOverride(repo()), {});
  });

  it("reads the config and maintenance layers", () => {
    const dir = repo({ ".github/release-please.yaml": "config:\n  draft: true\nmaintenance:\n  draft: false\n" });
    assert.deepEqual(readOverride(dir), { config: { draft: true }, maintenance: { draft: false } });
  });

  it("rejects unknown top-level keys", () => {
    const dir = repo({ ".github/release-please.yaml": "draft: true\n" });
    assert.throws(() => readOverride(dir), /unknown keys draft/);
  });

  it("rejects layers that are not mappings", () => {
    const dir = repo({ ".github/release-please.yaml": "config: true\n" });
    assert.throws(() => readOverride(dir), /"config" must be a mapping/);
  });
});

describe("validate", () => {
  // Same shape as the release-please schema: the root properties are `true`.
  const schema = {
    properties: { draft: true, "release-as": true, "release-type": true, "include-component-in-tag": true, "force-tag-creation": true },
    definitions: {
      ReleaserConfigOptions: {
        properties: {
          draft: { type: "boolean" },
          "release-as": { description: "[DEPRECATED] Use a Release-As commit." },
        },
      },
    },
  };

  const fixed = { "include-component-in-tag": false, "force-tag-creation": true };

  it("accepts known options and values", () => {
    assert.doesNotThrow(() => validate({ draft: true, "release-type": "rust", ...fixed }, schema, { "release-type": ["rust"] }));
  });

  it("rejects unknown, deprecated and package options", () => {
    assert.throws(() => validate({ ...fixed, drafts: true }, schema), /unknown option "drafts"/);
    assert.throws(() => validate({ "release-as": "1.0.0" }, schema), /deprecated option "release-as"/);
    assert.throws(() => validate({ packages: {} }, schema), /unknown option "packages"/);
  });

  it("keeps the fixed options", () => {
    assert.throws(() => validate({ ...fixed, "include-component-in-tag": true }, schema), /must stay false/);
    assert.throws(() => validate({ ...fixed, "force-tag-creation": false }, schema), /must stay true/);
    assert.throws(() => validate({}, schema), /"include-component-in-tag" must stay false/);
  });

  it("rejects values the installed release-please does not offer", () => {
    assert.throws(() => validate({ ...fixed, "release-type": "cobol" }, schema, { "release-type": ["rust"] }), /invalid value/);
  });
});

describe("defaults.yaml", () => {
  it("is valid for the installed release-please on every branch and detected type", () => {
    const defaults = readYaml(new URL("../defaults.yaml", import.meta.url));
    for (const file of [undefined, ...defaults.detect.map((rule) => rule.file)]) {
      const dir = repo(file ? { [file]: "" } : {});
      for (const maintenance of [false, true]) {
        assert.doesNotThrow(() => loadConfig({ repoDir: dir, maintenance }), `${file} maintenance=${maintenance}`);
      }
    }
  });

  it("rejects the deprecated options of the installed release-please", () => {
    const dir = repo({ ".github/release-please.yaml": "config:\n  release-as: 2.0.0\n" });
    assert.throws(() => loadConfig({ repoDir: dir, maintenance: false }), /deprecated option "release-as"/);
  });

  it("rejects an override that removes a fixed option", () => {
    for (const key of ["include-component-in-tag", "force-tag-creation"]) {
      const dir = repo({ ".github/release-please.yaml": `config:\n  ${key}: null\n` });
      assert.throws(() => loadConfig({ repoDir: dir, maintenance: false }), new RegExp(`"${key}" must stay`));
    }
  });

  it("leaves the draft option to the assets input", () => {
    const dir = repo({ ".github/release-please.yaml": "maintenance:\n  draft: true\n" });
    assert.throws(() => loadConfig({ repoDir: dir, maintenance: false }), /set by the assets input/);
  });

  it("makes the release a draft when files are attached", () => {
    assert.equal(loadConfig({ repoDir: repo(), maintenance: false, draft: true }).draft, true);
  });

  it("releases maintenance branches with patch versions only", () => {
    assert.equal(loadConfig({ repoDir: repo(), maintenance: true }).versioning, "always-bump-patch");
  });

  it("produces a single package at the repository root", () => {
    assert.deepEqual(toManifestConfig({ draft: true }), { draft: true, packages: { ".": {} } });
  });
});
