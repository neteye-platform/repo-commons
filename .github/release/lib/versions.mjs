import { execFileSync } from "node:child_process";
import semver from "semver";

export function tagPattern(includeV) {
  return includeV ? /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/ : /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
}

export function highestTag(tags, includeV) {
  const pattern = tagPattern(includeV);
  let best;
  for (const tag of tags) {
    const version = pattern.exec(tag)?.[1];
    if (version && semver.valid(version) && (!best || semver.gt(version, best.version))) {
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
