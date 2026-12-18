import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collect, diff, render, rewrite } from "../lib/deps.mjs";

function report(packageFiles) {
  return { repositories: { local: { packageFiles } } };
}

const base = report({
  dockerfile: [
    {
      packageFile: "Dockerfile",
      deps: [
        { depName: "python", datasource: "docker", currentValue: "3.15.1-slim", currentDigest: "sha256:aaaaaaaaaaaaaaaa" },
        { depName: "python", datasource: "docker", currentValue: "3.15.1-slim", currentDigest: "sha256:aaaaaaaaaaaaaaaa" },
        { depName: "git", datasource: "deb", skipReason: "unspecified-version" },
      ],
    },
  ],
  pep621: [
    {
      packageFile: "pyproject.toml",
      deps: [
        { depName: "requests", datasource: "pypi", currentValue: ">=2", lockedVersion: "2.32.0" },
        { depName: "removed", datasource: "pypi", currentValue: "==1.0.0", currentVersion: "1.0.0" },
        { depName: "transitive", datasource: "pypi", depType: "uv.lock", lockedVersion: "1.0.0" },
      ],
    },
  ],
  "github-actions": [{ packageFile: ".github/workflows/ci.yaml", deps: [{ depName: "actions/checkout", currentValue: "v6" }] }],
  regex: [{ packageFile: ".github/workflows/ci.yaml", deps: [{ depName: "tool", currentValue: "1.0.0" }] }],
});

const head = report({
  dockerfile: [
    {
      packageFile: "Dockerfile",
      deps: [{ depName: "python", datasource: "docker", currentValue: "3.15.1-slim", currentDigest: "sha256:bbbbbbbbbbbbbbbb" }],
    },
  ],
  pep621: [
    {
      packageFile: "pyproject.toml",
      deps: [
        { depName: "requests", datasource: "pypi", currentValue: ">=2", lockedVersion: "2.33.1" },
        { depName: "added", datasource: "pypi", currentValue: "==0.1.0", currentVersion: "0.1.0" },
        { depName: "transitive", datasource: "pypi", depType: "uv.lock", lockedVersion: "2.0.0" },
      ],
    },
  ],
  "github-actions": [{ packageFile: ".github/workflows/ci.yaml", deps: [{ depName: "actions/checkout", currentValue: "v7" }] }],
  "pre-commit": [{ packageFile: ".pre-commit-config.yaml", deps: [{ depName: "gitleaks/gitleaks", currentValue: "v9" }] }],
  regex: [{ packageFile: ".github/workflows/ci.yaml", deps: [{ depName: "tool", currentValue: "2.0.0" }] }],
});

const rows = diff(collect(base), collect(head));

describe("diff", () => {
  it("lists changed, added and removed direct dependencies only", () => {
    assert.deepEqual(rows, [
      { name: "added", from: "", to: "0.1.0" },
      { name: "python", from: "3.15.1-slim (aaaaaaaaaaaa)", to: "3.15.1-slim (bbbbbbbbbbbb)" },
      { name: "removed", from: "1.0.0", to: "" },
      { name: "requests", from: "2.32.0", to: "2.33.1" },
    ]);
  });

  it("is empty when nothing changed", () => {
    assert.deepEqual(diff(collect(base), collect(base)), []);
  });
});

describe("render", () => {
  it("renders a markdown table with a fixed lock file maintenance row", () => {
    const table = render([{ name: "a|b", from: "", to: "1" }], true);
    assert.equal(
      table,
      [
        "### Dependencies",
        "",
        "| Package | From | To |",
        "| --- | --- | --- |",
        "| `a\\|b` | - | 1 |",
        "| Lock file maintenance | - | Transitive dependencies updated |",
      ].join("\n"),
    );
  });

  it("renders nothing without changes", () => {
    assert.equal(render([], false), "");
  });
});

const pullRequestBody = `:robot: I have created a release *beep* *boop*
---


## [1.0.6](https://github.com/o/r/compare/v1.0.5...v1.0.6) (2026-12-18)


### Bug Fixes

* **api:** handle empty pages ([#80](https://github.com/o/r/issues/80)) ([1111111](https://github.com/o/r/commit/1111111))
* **deps:** update all non-major dependencies ([#81](https://github.com/o/r/issues/81)) ([2222222](https://github.com/o/r/commit/2222222))

### Miscellaneous Chores

* **deps:** lock file maintenance ([#82](https://github.com/o/r/issues/82)) ([3333333](https://github.com/o/r/commit/3333333))

---
This PR was generated with [Release Please](https://github.com/googleapis/release-please).`;

describe("rewrite", () => {
  it("replaces the deps entries with the table before the footer", () => {
    const body = rewrite(pullRequestBody, rows, { pullRequest: true });
    assert.doesNotMatch(body, /\*\*deps:\*\*/);
    assert.doesNotMatch(body, /Miscellaneous Chores/);
    assert.match(body, /### Bug Fixes\n\n\* \*\*api:\*\* handle empty pages/);
    assert.match(body, /\| `requests` \| 2\.32\.0 \| 2\.33\.1 \|/);
    assert.match(body, /\| Lock file maintenance \|/);
    assert.match(body, /<!-- release-dependencies:end -->\n\n---\nThis PR was generated/);
    assert.match(body, /^:robot: I have created a release \*beep\* \*boop\*\n---\n/);
  });

  it("is idempotent and keeps the lock file maintenance row", () => {
    const once = rewrite(pullRequestBody, rows, { pullRequest: true });
    assert.equal(rewrite(once, rows, { pullRequest: true }), once);
  });

  it("appends the table to release notes", () => {
    const notes = pullRequestBody.split("\n---\n")[1];
    const body = rewrite(notes, rows, { pullRequest: false });
    assert.match(body, /<!-- release-dependencies:end -->\n$/);
  });

  it("keeps the entries when there is nothing to show", () => {
    const notes = "## 1.0.6\n\n### Bug Fixes\n\n* **deps:** update foo\n";
    assert.equal(rewrite(notes, [], { pullRequest: false }), notes);
  });
});
