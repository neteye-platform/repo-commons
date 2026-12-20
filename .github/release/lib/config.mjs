import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export const OVERRIDE_PATH = ".github/release-please.yaml";
const LAYER_KEYS = ["config", "maintenance"];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function merge(base, override) {
  const result = { ...base };
  for (const [key, value] of Object.entries(override ?? {})) {
    if (value === null) {
      delete result[key];
    } else if (isObject(value) && isObject(result[key])) {
      result[key] = merge(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function readYaml(path) {
  const data = parse(readFileSync(path, "utf8")) ?? {};
  if (!isObject(data)) {
    throw new Error(`${path}: expected a mapping at the top level`);
  }
  return data;
}

export function readOverride(repoDir) {
  const path = join(repoDir, OVERRIDE_PATH);
  if (!existsSync(path)) {
    return {};
  }
  const data = readYaml(path);
  const unknown = Object.keys(data).filter((key) => !LAYER_KEYS.includes(key));
  if (unknown.length > 0) {
    throw new Error(`${OVERRIDE_PATH}: unknown keys ${unknown.join(", ")}; expected ${LAYER_KEYS.join(", ")}`);
  }
  for (const key of LAYER_KEYS) {
    if (data[key] != null && !isObject(data[key])) {
      throw new Error(`${OVERRIDE_PATH}: "${key}" must be a mapping`);
    }
  }
  return data;
}

export function detect(rules, repoDir) {
  return rules.find((rule) => existsSync(join(repoDir, rule.file)));
}

export function buildConfig({ defaults, override, repoDir, maintenance }) {
  // The maintenance layers come last, so a repository `config` key does not
  // replace the central maintenance rules.
  const layers = [defaults.config, detect(defaults.detect ?? [], repoDir)?.config, override.config];
  if (maintenance) {
    layers.push(defaults.maintenance, override.maintenance);
  }
  return layers.reduce((config, layer) => merge(config, layer ?? {}), {});
}

// The root properties of the schema can be `true`; the package options are
// described in the definitions.
export function describe(schema, key) {
  const root = schema.properties?.[key];
  const definition = Object.values(schema.definitions ?? {}).find((d) => d.properties?.[key])?.properties[key];
  return (typeof root === "object" && root.description) || definition?.description || "";
}

export function isDeprecated(schema, key) {
  return /\[DEPRECATED\]/i.test(describe(schema, key));
}

// A missing key fails too, because the release-please default differs.
// - include-component-in-tag: one package per repository, so no component in tags.
// - force-tag-creation: the build checks out the tag of the draft.
const FIXED = { "include-component-in-tag": false, "force-tag-creation": true };

// Fails on keys that the installed release-please does not know or deprecates.
// `known` maps an option to the values the installed release-please accepts.
export function validate(config, schema, known = {}) {
  const properties = schema.properties ?? {};
  const errors = [];
  for (const [key, value] of Object.entries(config)) {
    if (key === "packages" || key === "$schema" || !(key in properties)) {
      errors.push(`unknown option "${key}"`);
    } else if (isDeprecated(schema, key)) {
      errors.push(`deprecated option "${key}": ${describe(schema, key)}`);
    } else if (known[key] && !known[key].includes(value)) {
      errors.push(`invalid value for "${key}": ${JSON.stringify(value)}`);
    }
  }
  for (const [key, value] of Object.entries(FIXED)) {
    if (config[key] !== value) {
      errors.push(`"${key}" must stay ${value}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`invalid release-please configuration:\n  ${errors.join("\n  ")}`);
  }
  return config;
}

export function toManifestConfig(config) {
  return { ...config, packages: { ".": {} } };
}
