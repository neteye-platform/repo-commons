import { execFileSync } from "node:child_process";
import semver from "semver";

const VERSION = String.raw`(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)`;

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

// Only tags reachable from HEAD count, so a maintenance branch never sees the
// versions of the other branches.
export function currentRelease(repoDir, includeV) {
  const output = execFileSync("git", ["-C", repoDir, "tag", "--merged", "HEAD"], { encoding: "utf8" });
  return highestTag(output.split("\n").filter(Boolean), includeV);
}
