#!/usr/bin/env node
// Marks the highest stable release as latest. Run it under the release lock.
import { fileURLToPath } from "node:url";
import { client } from "./lib/github.mjs";
import { syncLatest } from "./lib/latest.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_API_URL: apiUrl } = process.env;
  if (!token || !repository) {
    throw new Error("missing GITHUB_TOKEN or GITHUB_REPOSITORY");
  }
  const best = await syncLatest(client({ token, repository, apiUrl: apiUrl || undefined }));
  console.log(`Latest release: ${best?.tag_name ?? "none"}`);
}
