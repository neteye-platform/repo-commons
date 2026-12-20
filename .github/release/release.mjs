#!/usr/bin/env node
// Runs release-please with the central configuration merged in memory.
// See .github/workflows/release.yaml for the inputs and outputs.
import { execFileSync } from "node:child_process";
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
import { OVERRIDE_PATH, buildConfig, merge, readOverride, readYaml, toManifestConfig, validate } from "./lib/config.mjs";
import { digest, sourceOf } from "./lib/deps.mjs";
import { client } from "./lib/github.mjs";
import { pickRelease, syncLatest } from "./lib/releases.mjs";
import { currentRelease, highestBelow, highestTag, reachableTags, versionOf } from "./lib/versions.mjs";

// Virtual: release-please asks for it and gets the merged configuration.
const CONFIG_FILE = "release-please-config.json";
// Real: the release pull request needs a file to change, and this one always does.
export const MANIFEST_FILE = ".github/release-please-manifest.json";

export function loadConfig({ repoDir, maintenance, draft = false }) {
  const defaults = readYaml(join(dirname(fileURLToPath(import.meta.url)), "defaults.yaml"));
  const override = readOverride(repoDir);
  // The publish job publishes every draft, so only the assets input makes one.
  if ([override.config, override.maintenance].some((layer) => layer && "draft" in layer)) {
    throw new Error(`${OVERRIDE_PATH}: "draft" is set by the assets input of the workflow`);
  }
  const config = buildConfig({ defaults, override, repoDir, maintenance });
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
      const message = args.map(String).join(" ");
      // Release types list optional files, such as version.txt of `simple`.
      if (/^file \S+ did not exist$/.test(message)) {
        write("")(message);
        return;
      }
      warnings.push(message);
      write("::warning::")(message);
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

// release-please updates the release pull request when its body changed, and
// the dependency table always changes it. The table keeps the digest of the
// body that release-please wrote, so an unchanged body is not pushed again.
function keepDependencyTable(manifest) {
  const update = manifest.maybeUpdateExistingPullRequest.bind(manifest);
  manifest.maybeUpdateExistingPullRequest = async (existing, pullRequest) => {
    if (sourceOf(existing.body) === digest(pullRequest.body.toString())) {
      console.log(`Release pull request #${existing.number} remained the same.`);
      return undefined;
    }
    return update(existing, pullRequest);
  };
  return manifest;
}

export async function run({
  token,
  repository,
  targetBranch,
  defaultBranch,
  repoDir,
  draft = false,
  dryRun = false,
  appSlug,
  apiUrl = "https://api.github.com",
  graphqlUrl = "https://api.github.com",
  output = () => {},
}) {
  const maintenance = targetBranch !== defaultBranch;
  const config = loadConfig({ repoDir, maintenance, draft });
  const includeV = config["include-v-in-tag"] !== false;
  const previous = currentRelease(repoDir, includeV);
  const other = !previous && currentRelease(repoDir, !includeV);
  if (other) {
    throw new Error(`no tag matches include-v-in-tag: ${includeV}, but ${other.tag} exists; set it in ${OVERRIDE_PATH}`);
  }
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
  const head = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  // Drafts made by hand or by another tool are not ours to publish.
  const author = appSlug && `${appSlug}[bot]`;
  const isOurs = (r) => !author || r.author?.login === author;
  let failure;
  // Known before createReleases, which can create a release and then fail.
  let candidates = [];
  try {
    candidates = (await (await manifest()).buildReleases()).map((r) => r.tag.toString());
  } catch (error) {
    failure = error;
  }
  let releases = await api.paginate("/releases");
  let created;
  // A draft of the pushed commit means a re-run, and createReleases would add a
  // second draft with the same tag.
  if (!failure && !releases.some((r) => r.draft && r.target_commitish === head && isOurs(r))) {
    try {
      // Can be the release of an earlier merge whose run failed.
      created = (await (await manifest()).createReleases()).find(Boolean);
    } catch (error) {
      // On a re-run release-please finds the published release and fixes the labels.
      if (!(error instanceof Errors.DuplicateReleaseError)) {
        failure = error;
      }
    }
    releases = await api.paginate("/releases");
  }
  // Found again from the list, so a failure after the creation keeps the release.
  // A failure also leaves an earlier draft to publish.
  const found = pickRelease(releases, {
    head,
    createdId: created?.id,
    candidates,
    reachable: draft ? new Set(reachableTags(repoDir)) : new Set(),
    author,
  });
  const release = found?.release;
  const version = release && versionOf(release.tag_name);
  if (release) {
    const state = release.draft ? "draft" : "published";
    console.log(`${found.own ? "Release" : "Unpublished draft"} ${release.tag_name} (${state}): ${release.html_url}`);
  }
  // Written now, so a failure in the pull request step still publishes the release.
  output({
    release_created: String(Boolean(found?.own)),
    tag_name: release?.tag_name ?? "",
    version: version ?? "",
    release_id: String(release?.id ?? ""),
    draft: String(Boolean(release?.draft)),
    previous_tag: (version && highestBelow(reachableTags(repoDir), version, includeV)?.tag) || "",
  });
  if (failure) {
    throw failure;
  }

  await syncLatest(api);
  const pullRequest = (await keepDependencyTable(await manifest()).createPullRequests()).find((pr) => pr?.number > 0);
  if (pullRequest) {
    console.log(`Release pull request: #${pullRequest.number}`);
  }
  output({
    pr_number: String(pullRequest?.number ?? ""),
    pr_base_tag: highestTag([previous?.tag, version && release.tag_name].filter(Boolean), includeV)?.tag ?? "",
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
    appSlug: process.env.APP_SLUG || undefined,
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
