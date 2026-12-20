import { execFileSync } from "node:child_process";
import semver from "semver";

const VERSION = String.raw`(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)`;

// includeV: true or false follows include-v-in-tag, undefined accepts both.
export function versionOf(tag, includeV) {
  const prefix = includeV === undefined ? "v?" : includeV ? "v" : "";
  const version = new RegExp(`^${prefix}${VERSION}$`).exec(tag)?.[1];
  return version && semver.valid(version) ? version : undefined;
}

export function highestTag(tags, includeV) {
  let best;
  for (const tag of tags) {
    const version = versionOf(tag, includeV);
    if (version && (!best || semver.gt(version, best.version))) {
      best = { tag, version };
    }
  }
  return best;
}

// Only tags reachable from the commit count, so a maintenance branch never
// sees the versions of the other branches.
export function reachableTags(repoDir, commit = "HEAD") {
  const output = execFileSync("git", ["-C", repoDir, "tag", "--merged", commit], { encoding: "utf8" });
  return output.split("\n").filter(Boolean);
}

export function highestBelow(tags, version, includeV) {
  return highestTag(
    tags.filter((tag) => {
      const tagVersion = versionOf(tag, includeV);
      return tagVersion && semver.lt(tagVersion, version);
    }),
    includeV,
  );
}

export function currentRelease(repoDir, includeV) {
  return highestTag(reachableTags(repoDir), includeV);
}
