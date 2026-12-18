#!/usr/bin/env node
// Writes the dependency table into the release pull request or the release.
// See .github/workflows/release.yaml for the inputs.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect, diff, rewrite } from "./lib/deps.mjs";
import { client } from "./lib/github.mjs";

// Renovate gets only the read token: the write token stays in this process.
export function extract(repoDir, ref, workDir, readToken) {
  const tree = join(workDir, ref.replace(/[^\w.-]/g, "_"));
  const report = `${tree}.json`;
  execFileSync("git", ["-C", repoDir, "worktree", "add", "--detach", tree, ref], { stdio: "inherit" });
  const { GITHUB_TOKEN, READ_TOKEN, ...env } = process.env;
  // Without it Renovate runs a config.js of the repository as its global
  // config. `enabled: false` in the repository would skip the extraction.
  const globalConfig = join(workDir, "renovate-global.json");
  writeFileSync(globalConfig, `${JSON.stringify({ force: { enabled: true } })}\n`);
  execFileSync(process.env.RENOVATE_BIN ?? "renovate", [], {
    cwd: tree,
    stdio: "inherit",
    env: {
      ...env,
      GITHUB_COM_TOKEN: readToken,
      RENOVATE_CONFIG_FILE: globalConfig,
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

export async function run({ token, readToken, repository, repoDir, baseRef, headRef, pullRequest, releaseId, apiUrl }) {
  if (!pullRequest === !releaseId) {
    throw new Error("set exactly one of PR_NUMBER and RELEASE_ID");
  }
  if (releaseId && !headRef) {
    throw new Error("missing HEAD_REF");
  }
  for (const [name, value] of Object.entries({ token, readToken, repository, repoDir, baseRef })) {
    if (!value) {
      throw new Error(`missing ${name}`);
    }
  }
  const api = client({ token, repository, apiUrl });
  const path = pullRequest ? `/pulls/${pullRequest}` : `/releases/${releaseId}`;
  const before = (await api.request("GET", path)).data;
  // The release commit sits on the branch state it releases, and it changes
  // only the versions, such as the project's own Maven modules.
  const head = `${pullRequest ? before.head.sha : headRef}^`;

  const workDir = mkdtempSync(join(tmpdir(), "release-deps-"));
  const rows = diff(extract(repoDir, baseRef, workDir, readToken), extract(repoDir, head, workDir, readToken));
  console.log(`Dependencies changed from ${baseRef} to ${head}: ${rows.length}`);
  for (const row of rows) {
    console.log(`  ${row.name}: ${row.from || "-"} -> ${row.to || "-"}`);
  }

  // A new head comes from a push, and the run of that push writes its table.
  // An edited body only gets the table again.
  const current = (await api.request("GET", path)).data;
  if (current.head?.sha !== before.head?.sha) {
    console.log(`::notice::${path} has a new head; the run of that push writes the table.`);
    return { rows, body: current.body };
  }
  const body = rewrite(current.body ?? "", rows, { pullRequest: Boolean(pullRequest) });
  if (body !== (current.body ?? "")) {
    await api.request("PATCH", path, { body });
    console.log(`Updated the dependency table of ${pullRequest ? `#${pullRequest}` : `release ${releaseId}`}.`);
  }
  return { rows, body };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = (name) => process.env[name] || undefined;
  const { rows } = await run({
    token: env("GITHUB_TOKEN"),
    readToken: env("READ_TOKEN"),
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
