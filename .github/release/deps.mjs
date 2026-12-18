#!/usr/bin/env node
// Writes the dependency table into the release pull request or the release.
// See .github/workflows/release.yaml for the inputs.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect, diff, rewrite } from "./lib/deps.mjs";
import { client } from "./lib/github.mjs";

export function extract(repoDir, ref, workDir, token) {
  const tree = join(workDir, ref.replaceAll("/", "_"));
  const report = `${tree}.json`;
  execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", tree, ref], { stdio: "inherit" });
  execFileSync(process.env.RENOVATE_BIN ?? "renovate", [], {
    cwd: tree,
    stdio: "inherit",
    env: {
      ...process.env,
      GITHUB_COM_TOKEN: token,
      LOG_LEVEL: process.env.RUNNER_DEBUG === "1" ? "debug" : "warn",
      RENOVATE_BASE_DIR: join(workDir, "renovate"),
      RENOVATE_DRY_RUN: "extract",
      RENOVATE_PLATFORM: "local",
      RENOVATE_REPORT_PATH: report,
      RENOVATE_REPORT_TYPE: "file",
    },
  });
  return collect(JSON.parse(readFileSync(report, "utf8")));
}

export async function run({ token, repository, repoDir, baseRef, headRef, pullRequest, releaseId, apiUrl }) {
  if (!pullRequest === !releaseId) {
    throw new Error("set exactly one of PR_NUMBER and RELEASE_ID");
  }
  for (const [name, value] of Object.entries({ token, repository, repoDir, baseRef, headRef })) {
    if (!value) {
      throw new Error(`missing ${name}`);
    }
  }
  const workDir = mkdtempSync(join(tmpdir(), "release-deps-"));
  const rows = diff(extract(repoDir, baseRef, workDir, token), extract(repoDir, headRef, workDir, token));
  console.log(`Dependencies changed from ${baseRef} to ${headRef}: ${rows.length}`);
  for (const row of rows) {
    console.log(`  ${row.name}: ${row.from || "-"} -> ${row.to || "-"}`);
  }

  const api = client({ token, repository, apiUrl });
  const path = pullRequest ? `/pulls/${pullRequest}` : `/releases/${releaseId}`;
  const { data } = await api.request("GET", path);
  const body = rewrite(data.body ?? "", rows, { pullRequest: Boolean(pullRequest) });
  if (body !== (data.body ?? "")) {
    await api.request("PATCH", path, { body });
    console.log(`Updated the dependency table of ${pullRequest ? `#${pullRequest}` : `release ${releaseId}`}.`);
  }
  return { rows, body };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = (name) => process.env[name] || undefined;
  const { rows } = await run({
    token: env("GITHUB_TOKEN"),
    repository: env("GITHUB_REPOSITORY"),
    repoDir: env("REPO_DIR"),
    baseRef: env("BASE_REF"),
    headRef: env("HEAD_REF"),
    pullRequest: env("PR_NUMBER"),
    releaseId: env("RELEASE_ID"),
    apiUrl: env("GITHUB_API_URL"),
  });
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = rows.map((row) => `| \`${row.name}\` | ${row.from || "-"} | ${row.to || "-"} |`);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Dependencies\n\n| Package | From | To |\n| --- | --- | --- |\n${lines.join("\n")}\n`,
    );
  }
}
