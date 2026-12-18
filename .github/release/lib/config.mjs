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
  return data;
}

export function detect(rules, repoDir) {
  return rules.find((rule) => existsSync(join(repoDir, rule.file)));
}

export function buildConfig({ defaults, override, repoDir, maintenance }) {
  const layers = [defaults.config, detect(defaults.detect ?? [], repoDir)?.config];
  if (maintenance) {
    layers.push(defaults.maintenance);
  }
  layers.push(override.config);
  if (maintenance) {
    layers.push(override.maintenance);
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
  // One package per repository: tags never carry a component name. A missing
  // key counts too, because release-please defaults it to true.
  if (config["include-component-in-tag"] !== false) {
    errors.push('"include-component-in-tag" must stay false');
  }
  if (errors.length > 0) {
    throw new Error(`invalid release-please configuration:\n  ${errors.join("\n  ")}`);
  }
  return config;
}

export function toManifestConfig(config) {
  return { ...config, packages: { ".": {} } };
}
