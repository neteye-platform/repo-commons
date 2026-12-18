import semver from "semver";
import { highestTag, versionOf } from "./versions.mjs";

// Any tag format counts: a branch can use another include-v-in-tag value.
export function highestStable(releases) {
  const stable = releases.filter((release) => {
    const version = versionOf(release.tag_name);
    return !release.draft && !release.prerelease && version && !semver.prerelease(version);
  });
  const best = highestTag(stable.map((release) => release.tag_name));
  return best && stable.find((release) => release.tag_name === best.tag);
}

// GitHub marks the newest release as latest; a maintenance release must not be.
// The callers hold the repository-wide release lock.
export async function syncLatest(api, log = console.log) {
  const best = highestStable(await api.paginate("/releases"));
  if (!best) {
    return undefined;
  }
  const current = await api.request("GET", "/releases/latest", undefined, { allow404: true });
  if (current.data?.id !== best.id) {
    await api.request("PATCH", `/releases/${best.id}`, { make_latest: "true" });
    log(`Marked ${best.tag_name} as the latest release.`);
  }
  return best;
}

function byVersion(a, b) {
  return semver.compare(versionOf(a.tag_name), versionOf(b.tag_name));
}

// The release of the pushed commit, else the lowest unpublished draft whose tag
// is on the branch. A draft of a tag that also has a published release is a
// leftover of a failed run.
export function pickRelease(releases, head, reachable) {
  const published = new Set(releases.filter((r) => !r.draft).map((r) => r.tag_name));
  const open = (r) => r.draft && !published.has(r.tag_name) && versionOf(r.tag_name);
  const ofHead = releases.filter((r) => r.target_commitish === head);
  const own = ofHead.find((r) => !r.draft) ?? ofHead.filter(open).sort(byVersion)[0];
  if (own) {
    return { release: own, own: true };
  }
  const pending = releases.filter((r) => open(r) && reachable.has(r.tag_name)).sort(byVersion)[0];
  return pending && { release: pending, own: false };
}
