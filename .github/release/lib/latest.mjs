import { highestTag } from "./versions.mjs";

export function highestStable(releases, includeV) {
  const stable = releases.filter((release) => !release.draft && !release.prerelease);
  const best = highestTag(
    stable.map((release) => release.tag_name),
    includeV,
  );
  return best && stable.find((release) => release.tag_name === best.tag);
}

// GitHub marks the newest release as latest; a maintenance release must not be.
export async function syncLatest(api, includeV, log = console.log) {
  const best = highestStable(await api.paginate("/releases"), includeV);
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
