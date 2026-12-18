#!/usr/bin/env node
// Runs release-please with the central configuration merged in memory.
// See .github/workflows/release.yaml for the inputs and outputs.
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Errors,
  GitHub,
  Manifest,
  configSchema,
  getChangelogTypes,
  getReleaserTypes,
  getVersioningStrategyTypes,
  setLogger,
} from "release-please";
import { buildConfig, merge, readOverride, readYaml, toManifestConfig, validate } from "./lib/config.mjs";
import { client } from "./lib/github.mjs";
import { syncLatest } from "./lib/latest.mjs";
import { currentRelease } from "./lib/versions.mjs";

// Virtual: release-please asks for it and gets the merged configuration.
const CONFIG_FILE = "release-please-config.json";
// Real: the release pull request needs a file to change, and this one always does.
export const MANIFEST_FILE = ".github/release-please-manifest.json";

export function loadConfig({ repoDir, maintenance, draft = false }) {
  const defaults = readYaml(join(dirname(fileURLToPath(import.meta.url)), "defaults.yaml"));
  const config = buildConfig({ defaults, override: readOverride(repoDir), repoDir, maintenance });
  return validate(draft ? merge(config, { draft: true }) : config, configSchema, {
    "release-type": getReleaserTypes(),
    versioning: getVersioningStrategyTypes(),
    "changelog-type": getChangelogTypes(),
  });
}

function logger(warnings) {
  const write =
    (prefix) =>
    (...args) =>
      console.log(prefix + args.map(String).join(" "));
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

function isMissing(error) {
  return error instanceof Errors.FileNotFoundError;
}

// Serves the configuration from memory. Without a manifest on the branch the
// current tag is the version, and the release pull request creates the file.
function serveFiles(github, config, previous) {
  const readFileJson = github.getFileJson.bind(github);
  const readContents = github.getFileContentsOnBranch.bind(github);
  github.getFileJson = async (path, branch) =>
    path === CONFIG_FILE ? toManifestConfig(config) : readFileJson(path, branch);
  github.getFileContentsOnBranch = async (path, branch) => {
    try {
      return await readContents(path, branch);
    } catch (error) {
      if (path !== MANIFEST_FILE || !isMissing(error)) {
        throw error;
      }
      const text = `${JSON.stringify(previous ? { ".": previous.version } : {}, null, 2)}\n`;
      return { sha: "", content: Buffer.from(text).toString("base64"), parsedContent: text, mode: "100644" };
    }
  };
}

export async function run({
  token,
  repository,
  targetBranch,
  defaultBranch,
  repoDir,
  draft = false,
  dryRun = false,
  apiUrl = "https://api.github.com",
  graphqlUrl = "https://api.github.com",
  output = () => {},
}) {
  const maintenance = targetBranch !== defaultBranch;
  const config = loadConfig({ repoDir, maintenance, draft });
  const previous = currentRelease(repoDir, config["include-v-in-tag"] !== false);
  console.log(`Branch ${targetBranch} (${maintenance ? "maintenance" : "default"}), current tag: ${previous?.tag ?? "none"}`);
  console.log(`Configuration:\n${JSON.stringify(config, null, 2)}`);

  const warnings = [];
  setLogger(logger(warnings));
  const [owner, repo] = repository.split("/");
  const github = await GitHub.create({ owner, repo, token, defaultBranch: targetBranch, apiUrl, graphqlUrl });
  serveFiles(github, config, previous);
  const manifest = () => Manifest.fromManifest(github, targetBranch, CONFIG_FILE, MANIFEST_FILE);

  if (dryRun) {
    const releases = await (await manifest()).buildReleases();
    const pullRequests = await (await manifest()).buildPullRequests();
    for (const release of releases) {
      console.log(`Would release ${release.tag.toString()} from #${release.pullRequest.number}`);
    }
    const changedFiles = [];
    for (const pullRequest of pullRequests) {
      const changes = await github.buildChangeSet(pullRequest.updates, targetBranch);
      changedFiles.push([...changes.keys()]);
      if (changes.size === 0) {
        const warning = `no file would change, so release-please would not open "${pullRequest.title.toString()}"`;
        warnings.push(warning);
        console.log(`::warning::${warning}`);
      }
      console.log(`Would open "${pullRequest.title.toString()}", changing: ${[...changes.keys()].join(", ")}`);
      console.log(pullRequest.body.toString());
    }
    return { config, previous, releases, pullRequests, changedFiles, warnings };
  }

  const api = client({ token, repository, apiUrl });
  let release = (await (await manifest()).createReleases()).find(Boolean);
  const created = Boolean(release);
  if (release) {
    console.log(`Created release ${release.tagName}${release.draft ? " (draft)" : ""}: ${release.url}`);
  } else if (previous) {
    // A draft left by a failed run: publish it now.
    const pending = (await api.paginate("/releases")).find((r) => r.draft && r.tag_name === previous.tag);
    if (pending) {
      console.log(`Found the unpublished draft release ${pending.tag_name}.`);
      release = { id: pending.id, tagName: pending.tag_name, version: previous.version, draft: true };
    }
  }
  // Written now, so a failure in the pull request step still publishes the release.
  output({
    release_created: String(created),
    tag_name: release?.tagName ?? "",
    version: release?.version ?? "",
    release_id: String(release?.id ?? ""),
    draft: String(Boolean(release?.draft)),
    previous_tag: created ? (previous?.tag ?? "") : "",
  });

  await syncLatest(api);
  const pullRequest = (await (await manifest()).createPullRequests()).find((pr) => pr?.number > 0);
  if (pullRequest) {
    console.log(`Release pull request: #${pullRequest.number}`);
  }
  output({
    pr_number: String(pullRequest?.number ?? ""),
    pr_base_tag: (created ? release.tagName : previous?.tag) ?? "",
  });
  return { config, previous, warnings };
}

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing environment variable ${name}`);
  }
  return value;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run({
    token: required("GITHUB_TOKEN"),
    repository: required("GITHUB_REPOSITORY"),
    targetBranch: required("TARGET_BRANCH"),
    defaultBranch: required("DEFAULT_BRANCH"),
    repoDir: required("REPO_DIR"),
    draft: process.env.DRAFT === "true",
    dryRun: process.env.DRY_RUN === "true",
    apiUrl: process.env.GITHUB_API_URL || undefined,
    // release-please appends /graphql itself.
    graphqlUrl: process.env.GITHUB_GRAPHQL_URL?.replace(/\/graphql$/, "") || undefined,
    output: (values) => {
      if (process.env.GITHUB_OUTPUT) {
        const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`);
        appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
      }
    },
  });
}
