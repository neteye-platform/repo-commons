#!/usr/bin/env node
// Runs release-please with the central configuration merged in memory.
// See .github/workflows/release.yaml for the inputs and outputs.
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GitHub,
  Manifest,
  configSchema,
  getChangelogTypes,
  getReleaserTypes,
  getVersioningStrategyTypes,
  setLogger,
} from "release-please";
import semver from "semver";
import { buildConfig, readOverride, readYaml, toManifestConfig, validate } from "./lib/config.mjs";
import { client } from "./lib/github.mjs";
import { highestStable, syncLatest } from "./lib/latest.mjs";
import { currentRelease } from "./lib/versions.mjs";

// Virtual paths: release-please asks for them and gets the in-memory content.
const CONFIG_FILE = "release-please-config.json";
const MANIFEST_FILE = ".release-please-manifest.json";

export function loadConfig({ repoDir, maintenance }) {
  const defaults = readYaml(join(dirname(fileURLToPath(import.meta.url)), "defaults.yaml"));
  const config = buildConfig({ defaults, override: readOverride(repoDir), repoDir, maintenance });
  return validate(config, configSchema, {
    "release-type": getReleaserTypes(),
    versioning: getVersioningStrategyTypes(),
    "changelog-type": getChangelogTypes(),
  });
}

function logger(warnings) {
  const write = (prefix) => (...args) => console.log(prefix + args.map(String).join(" "));
  const debug = process.env.RUNNER_DEBUG === "1" ? write("::debug::") : () => {};
  return {
    error: write("::error::"),
    warn: (...args) => {
      warnings.push(args.map(String).join(" "));
      write("::warning::")(...args);
    },
    info: write(""),
    debug,
    trace: debug,
  };
}

export async function run({
  token,
  repository,
  targetBranch,
  defaultBranch,
  repoDir,
  dryRun = false,
  apiUrl = "https://api.github.com",
  graphqlUrl = "https://api.github.com",
}) {
  const maintenance = targetBranch !== defaultBranch;
  const config = loadConfig({ repoDir, maintenance });
  const includeV = config["include-v-in-tag"] !== false;
  const previous = currentRelease(repoDir, includeV);
  console.log(`Branch ${targetBranch} (${maintenance ? "maintenance" : "default"}), current release: ${previous?.tag ?? "none"}`);
  console.log(`Configuration:\n${JSON.stringify(config, null, 2)}`);

  const warnings = [];
  setLogger(logger(warnings));
  const [owner, repo] = repository.split("/");
  const github = await GitHub.create({ owner, repo, token, defaultBranch: targetBranch, apiUrl, graphqlUrl });
  let versions = previous ? { ".": previous.version } : {};
  const readFileJson = github.getFileJson.bind(github);
  github.getFileJson = async (path, branch) => {
    if (path === CONFIG_FILE) {
      return toManifestConfig(config);
    }
    if (path === MANIFEST_FILE) {
      return versions;
    }
    return readFileJson(path, branch);
  };
  const manifest = () => Manifest.fromManifest(github, targetBranch, CONFIG_FILE, MANIFEST_FILE);

  if (dryRun) {
    const releases = await (await manifest()).buildReleases();
    const pullRequests = await (await manifest()).buildPullRequests();
    for (const release of releases) {
      console.log(`Would release ${release.tag.toString()} from #${release.pullRequest.number}`);
    }
    for (const pullRequest of pullRequests) {
      const files = pullRequest.updates.map((update) => update.path).join(", ") || "none";
      console.log(`Would open "${pullRequest.title.toString()}", updating: ${files}\n${pullRequest.body.toString()}`);
    }
    return { config, previous, releases, pullRequests, warnings };
  }

  const released = (await (await manifest()).createReleases()).find(Boolean);
  if (released) {
    console.log(`Created release ${released.tagName}${released.draft ? " (draft)" : ""}: ${released.url}`);
    versions = { ".": released.version };
  }
  const pullRequest = (await (await manifest()).createPullRequests()).find(Boolean);
  if (pullRequest) {
    console.log(`Release pull request: #${pullRequest.number}`);
  }

  const api = client({ token, repository, apiUrl });
  const best = await syncLatest(api, includeV);
  let latest = false;
  if (released) {
    // A draft is published later by the caller, which needs to know this.
    const stable = released.draft ? highestStable(await api.paginate("/releases"), includeV) : best;
    latest = !semver.prerelease(released.version) && (!stable || semver.gte(released.version, stable.tag_name.replace(/^v/, "")));
  }

  return {
    config,
    previous,
    warnings,
    outputs: {
      release_created: String(Boolean(released)),
      tag_name: released?.tagName ?? "",
      version: released?.version ?? "",
      release_id: String(released?.id ?? ""),
      draft: String(Boolean(released?.draft)),
      latest: String(latest),
      previous_tag: previous?.tag ?? "",
      pr_number: String(pullRequest?.number ?? ""),
      pr_base_tag: released?.tagName ?? previous?.tag ?? "",
    },
  };
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing environment variable ${name}`);
  }
  return value;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await run({
    token: required("GITHUB_TOKEN"),
    repository: required("GITHUB_REPOSITORY"),
    targetBranch: required("TARGET_BRANCH"),
    defaultBranch: required("DEFAULT_BRANCH"),
    repoDir: required("REPO_DIR"),
    dryRun: process.env.DRY_RUN === "true",
    apiUrl: process.env.GITHUB_API_URL || undefined,
    // release-please appends /graphql itself.
    graphqlUrl: process.env.GITHUB_GRAPHQL_URL?.replace(/\/graphql$/, "") || undefined,
  });
  if (process.env.GITHUB_OUTPUT && result.outputs) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(result.outputs)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(""),
    );
  }
}
