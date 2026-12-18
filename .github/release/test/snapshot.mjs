#!/usr/bin/env node
// What the installed release-please offers. contract.test.mjs compares it with
// schema-snapshot.json; after reviewing a change, refresh the file with
// `npm run snapshot`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeprecated } from "../lib/config.mjs";
import {
  configSchema,
  getChangelogTypes,
  getPluginTypes,
  getReleaserTypes,
  getVersioningStrategyTypes,
} from "release-please";

export const SNAPSHOT = fileURLToPath(new URL("schema-snapshot.json", import.meta.url));

export function snapshot() {
  const options = {};
  for (const key of Object.keys(configSchema.properties).sort()) {
    if (key !== "packages" && key !== "$schema") {
      options[key] = isDeprecated(configSchema, key) ? "deprecated" : "supported";
    }
  }
  return {
    options,
    releaseTypes: [...getReleaserTypes()].sort(),
    versioningStrategies: [...getVersioningStrategyTypes()].sort(),
    changelogTypes: [...getChangelogTypes()].sort(),
    pluginTypes: [...getPluginTypes()].sort(),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(SNAPSHOT, `${JSON.stringify(snapshot(), null, 2)}\n`);
}
