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
