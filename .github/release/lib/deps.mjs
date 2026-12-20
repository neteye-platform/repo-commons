// Builds the dependency table of a release from two Renovate extract reports.
// Node built-ins only: it runs in the Renovate container.

export const EXCLUDED_MANAGERS = ["github-actions", "pre-commit", "renovate-config"];
export const EXCLUDED_PATHS = [".github/"];
const START = "<!-- release-dependencies:start -->";
const END = "<!-- release-dependencies:end -->";
const BLOCK = new RegExp(`\\n*${START}[\\s\\S]*?${END}\\n*`, "g");
const DEPS_LINE = /^\* \*\*deps:\*\* .*$/gm;
const BREAKING = /^### ⚠ BREAKING CHANGES/;
const LOCK_FILE_MAINTENANCE = /^\* \*\*deps:\*\* lock file maintenance\b/im;

function display(dep) {
  const version = dep.lockedVersion ?? dep.currentVersion ?? dep.currentValue ?? "";
  const digest = dep.currentDigest?.replace(/^sha256:/, "").slice(0, 12) ?? "";
  if (version && digest) {
    return `${version} (${digest})`;
  }
  return version || digest;
}

// A failed extraction would list every dependency as added or removed.
export function collect(report) {
  const repository = Object.values(report.repositories ?? {})[0] ?? {};
  const errors = [...(report.problems ?? []), ...(repository.problems ?? [])].filter((p) => p.level >= 50);
  if (errors.length > 0 || !repository.packageFiles || repository.status === "disabled") {
    const messages = errors.map((p) => p.msg ?? JSON.stringify(p));
    throw new Error(`Renovate extraction failed: ${messages.join("; ") || `no package files, status ${repository.status ?? "unknown"}`}`);
  }
  const deps = new Map();
  for (const [manager, files] of Object.entries(repository.packageFiles ?? {})) {
    if (EXCLUDED_MANAGERS.includes(manager)) {
      continue;
    }
    for (const file of files) {
      if (EXCLUDED_PATHS.some((path) => file.packageFile?.startsWith(path))) {
        continue;
      }
      for (const dep of file.deps ?? []) {
        const name = dep.packageName ?? dep.depName;
        const value = display(dep);
        // Transitive dependencies come from lock files only, with no declared
        // value, or are marked indirect (go.mod).
        if (!name || !value || (!dep.currentValue && !dep.currentDigest) || dep.depType === "indirect") {
          continue;
        }
        const key = `${dep.datasource ?? manager}|${name}`;
        const entry = deps.get(key) ?? { name, values: new Set() };
        entry.values.add(value);
        deps.set(key, entry);
      }
    }
  }
  return deps;
}

export function diff(base, head) {
  const values = (entry) => [...(entry?.values ?? [])].sort().join(", ");
  const rows = [];
  for (const key of new Set([...base.keys(), ...head.keys()])) {
    const from = values(base.get(key));
    const to = values(head.get(key));
    if (from !== to) {
      rows.push({ name: (head.get(key) ?? base.get(key)).name, from, to });
    }
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

function cell(text) {
  return text ? text.replaceAll("|", "\\|") : "-";
}

export function render(rows, lockFileMaintenance) {
  const lines = rows.map((row) => `| \`${cell(row.name)}\` | ${cell(row.from)} | ${cell(row.to)} |`);
  if (lockFileMaintenance) {
    lines.push("| Lock file maintenance | - | Transitive dependencies updated |");
  }
  if (lines.length === 0) {
    return "";
  }
  return ["### Dependencies", "", "| Package | From | To |", "| --- | --- | --- |", ...lines].join("\n");
}

function dropEmptySections(text) {
  return text.replace(/^### .+\n+(?=### |## |---|$(?![\s\S]))/gm, "");
}

// Breaking changes keep their `deps` entries: the table does not show them.
function dropDepsLines(text) {
  return text
    .split(/(?=^### )/m)
    .map((section) => (BREAKING.test(section) ? section : section.replace(DEPS_LINE, "")))
    .join("");
}

// Replaces the `deps` scoped entries of release notes with the table.
export function rewrite(body, rows) {
  // A body rewritten before has the entry only in the table.
  const lockFileMaintenance = LOCK_FILE_MAINTENANCE.test(body) || body.includes("| Lock file maintenance |");
  let text = body.replace(BLOCK, "\n\n");
  const table = render(rows, lockFileMaintenance);
  if (!table) {
    return text;
  }
  text = dropEmptySections(dropDepsLines(text).replace(/\n{3,}/g, "\n\n"));
  return `${text.trimEnd()}\n\n${START}\n${table}\n${END}\n`;
}
