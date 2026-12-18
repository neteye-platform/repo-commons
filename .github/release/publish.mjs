#!/usr/bin/env node
// Uploads the release files to a draft, publishes it and marks the latest
// release. Run it under the release lock.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { client } from "./lib/github.mjs";
import { syncLatest } from "./lib/releases.mjs";

// By ID: several drafts can have the same tag.
export async function publish({ api, token, releaseId, assetsDir }) {
  const release = (await api.request("GET", `/releases/${releaseId}`)).data;
  if (!release.draft) {
    console.log(`::notice::Release ${release.tag_name} is already published.`);
  } else {
    for (const name of readdirSync(assetsDir).sort()) {
      // A re-run replaces the files of the draft.
      for (const asset of release.assets.filter((a) => a.name === name)) {
        await api.request("DELETE", `/releases/assets/${asset.id}`);
      }
      const url = new URL(release.upload_url.replace(/\{.*\}$/, ""));
      url.searchParams.set("name", name);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/octet-stream",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: readFileSync(join(assetsDir, name)),
      });
      if (!response.ok) {
        throw new Error(`upload of ${name}: ${response.status} ${await response.text()}`);
      }
      console.log(`Uploaded ${name}.`);
    }
    // The latest release is set below, from all the releases.
    await api.request("PATCH", `/releases/${releaseId}`, { draft: false, make_latest: "false" });
    console.log(`Published ${release.tag_name}: ${release.html_url}`);
  }
  const best = await syncLatest(api);
  console.log(`Latest release: ${best?.tag_name ?? "none"}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_API_URL: apiUrl } = process.env;
  const { RELEASE_ID: releaseId, ASSETS_DIR: assetsDir } = process.env;
  if (!token || !repository || !releaseId || !assetsDir) {
    throw new Error("missing GITHUB_TOKEN, GITHUB_REPOSITORY, RELEASE_ID or ASSETS_DIR");
  }
  await publish({ api: client({ token, repository, apiUrl: apiUrl || undefined }), token, releaseId, assetsDir });
}
