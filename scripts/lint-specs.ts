/**
 * Lints the pinned specs against specs/rules/bunny.spectral.yaml.
 *
 *   node scripts/lint-specs.ts                     # lint, write docs/spec-quality.md, fail on new errors
 *   node scripts/lint-specs.ts --no-report         # the same without touching the report (pnpm check)
 *   node scripts/lint-specs.ts --update-baseline   # accept today's errors as the baseline
 *   node scripts/lint-specs.ts path/to/spec.json   # lint a team's spec; every error fails, --warnings lists warnings too
 *   node scripts/lint-specs.ts spec.json --baseline spec-baseline.json [--update-baseline]
 *                                                  # ...or only new errors, with the team's own baseline
 *
 * The specs we pin already have errors that only their teams can fix. They are
 * listed in specs/rules/baseline.json, so the check fails on a new error (a
 * refreshed spec that got worse) and not on the ones we know about. Fixing one
 * prints a reminder to drop it from the baseline.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, relative } from "node:path";

const root = new URL("../", import.meta.url).pathname;
const RULESET = "specs/rules/bunny.spectral.yaml";
const BASELINE = "specs/rules/baseline.json";
const REPORT = "docs/spec-quality.md";
const PINNED = [
  "specs/core.json",
  "specs/compute.json",
  "specs/database.json",
  "specs/stream.json",
  "specs/containers.json",
  "specs/stream-live.json",
];
const SEVERITY = ["error", "warn", "info", "hint"] as const;
const METHODS = ["get", "put", "post", "delete", "patch"];

/** The rules behind bugs we hit building the CLI come first in "worst findings". */
const PRIORITY = [
  "bunny-success-response-body",
  "bunny-resource-field-names",
  "path-params",
  "bunny-pagination-optional",
  "bunny-secret-marked",
  "bunny-operation-summary-unique",
  "bunny-operation-summary",
  "bunny-date-format",
  "operation-success-response",
  "bunny-copied-description",
  "bunny-no-sentinel-references",
];

/**
 * Spec bugs we hit while building the CLI (and worked around in the overlay or
 * the generator). The report says whether the rules still find each one, so a
 * rule change that stops catching them shows up.
 */
const KNOWN: ReadonlyArray<{ bug: string; spec: string; code: string; at: string }> = [
  {
    bug: "POST /pullzone documents its 201 without a body",
    spec: "core",
    code: "bunny-success-response-body",
    at: "paths./pullzone.post",
  },
  {
    bug: "Storage zone update says ReplicationZones, create and read say ReplicationRegions",
    spec: "core",
    code: "bunny-resource-field-names",
    at: "StorageZoneSettingsModel.properties.ReplicationZones",
  },
  {
    bug: "ReplicationRegions carries Region's description",
    spec: "core",
    code: "bunny-copied-description",
    at: "StorageZoneModelAdd.properties.ReplicationRegions",
  },
  {
    bug: "scripts publish declares a uuid path parameter its URL doesn't have",
    spec: "compute",
    code: "path-params",
    at: "paths./compute/script/{id}/publish.post",
  },
  { bug: "db list requires page", spec: "database", code: "bunny-pagination-optional", at: "paths./v3/databases.get" },
  {
    bug: "CurrentReleaseId is -1 when there is no release",
    spec: "compute",
    code: "bunny-no-sentinel-references",
    at: "EdgeScriptModel.properties.CurrentReleaseId",
  },
  {
    bug: "Dates come without a timezone",
    spec: "compute",
    code: "bunny-datetime-offset",
    at: "EdgeScriptModel.properties.LastModified",
  },
  {
    bug: "Storage zone passwords aren't marked secret",
    spec: "core",
    code: "bunny-secret-marked",
    at: "StorageZoneModel.properties.Password",
  },
  {
    bug: "Edge Script code isn't marked sensitive",
    spec: "compute",
    code: "bunny-script-code-sensitive",
    at: "AddEdgeScriptModel.properties.Code",
  },
];

interface Finding {
  code: string;
  message: string;
  path: string[];
  severity: number;
  source: string;
  range: { start: { line: number } };
}
type Spec = { info?: { version?: string }; paths?: Record<string, Record<string, Operation>> } & Record<
  string,
  unknown
>;
type Operation = { operationId?: string } & Record<string, unknown>;

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const files = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--baseline");
const custom = files.length > 0;
const targets = custom ? files : PINNED;
const writeReport = !custom && !args.includes("--no-report");
const updateBaseline = args.includes("--update-baseline");

const run = (): Finding[] => {
  const spectral = `${root}node_modules/.bin/spectral`;
  const argv = ["lint", ...targets, "--ruleset", `${root}${RULESET}`, "--format", "json", "--quiet"];
  try {
    return JSON.parse(execFileSync(spectral, argv, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  } catch (error) {
    // Spectral exits 1 when it finds errors; the findings are still on stdout.
    const stdout = (error as { stdout?: string }).stdout;
    if (stdout?.trim().startsWith("[")) return JSON.parse(stdout);
    throw error;
  }
};

const findings = run();
const specName = (source: string) => basename(source, ".json");
const specs = targets.map((file) => specName(file));
const docs = new Map<string, Spec>(
  targets.map((file) => [specName(file), JSON.parse(readFileSync(new URL(file, `file://${root}`), "utf8"))]),
);

/** Which operations use each component schema, directly or through other schemas. */
const usersOf = (spec: Spec) => {
  const refs = (value: unknown, out = new Set<string>()) => {
    JSON.stringify(value, (key, inner) => {
      if (key === "$ref" && typeof inner === "string") out.add(inner.split("/").at(-1) as string);
      return inner;
    });
    return out;
  };
  const schemas = ((spec.components as { schemas?: Record<string, unknown> })?.schemas ?? {}) as Record<
    string,
    unknown
  >;
  const children = new Map(Object.entries(schemas).map(([name, schema]) => [name, refs(schema)]));
  const users = new Map<string, Set<string>>();
  for (const item of Object.values(spec.paths ?? {})) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation?.operationId) continue;
      const queue = [...refs(operation)];
      const seen = new Set<string>();
      while (queue.length > 0) {
        const name = queue.pop() as string;
        if (seen.has(name)) continue;
        seen.add(name);
        if (!users.has(name)) users.set(name, new Set());
        users.get(name)?.add(operation.operationId);
        queue.push(...(children.get(name) ?? []));
      }
    }
  }
  return users;
};
const users = new Map([...docs].map(([name, spec]) => [name, usersOf(spec)]));

/** "PullZonePublic_Add" for a path finding, "used by A, B (+3)" for a schema finding. */
const where = (finding: Finding) => {
  const spec = docs.get(specName(finding.source));
  const [root0, first, second] = finding.path;
  if (root0 === "paths" && first && second && METHODS.includes(second)) {
    return spec?.paths?.[first]?.[second]?.operationId ?? `${second.toUpperCase()} ${first}`;
  }
  if (root0 === "components" && first === "schemas" && second) {
    const ops = [...(users.get(specName(finding.source))?.get(second) ?? [])].sort();
    const field = finding.path[3] === "properties" && finding.path[4] ? `.${finding.path[4]}` : "";
    return `${second}${field}${ops.length ? ` (used by ${ops.slice(0, 2).join(", ")}${ops.length > 2 ? ` +${ops.length - 2}` : ""})` : ""}`;
  }
  return finding.path.join(".") || "(document)";
};

const fingerprint = (finding: Finding) => `${specName(finding.source)}|${finding.code}|${finding.path.join(".")}`;
const errors = findings.filter((finding) => finding.severity === 0);

// Counts per rule per spec.
const rules = new Map<string, { severity: number; counts: Record<string, number> }>();
for (const finding of findings) {
  const entry = rules.get(finding.code) ?? { severity: finding.severity, counts: {} };
  entry.severity = Math.min(entry.severity, finding.severity);
  const name = specName(finding.source);
  entry.counts[name] = (entry.counts[name] ?? 0) + 1;
  rules.set(finding.code, entry);
}
const ruleRows = [...rules].sort(([a, x], [b, y]) => x.severity - y.severity || a.localeCompare(b));

const table = () => {
  const head = `| Rule | Severity | ${specs.join(" | ")} |\n| --- | --- | ${specs.map(() => "---:").join(" | ")} |`;
  const rows = ruleRows.map(
    ([code, { severity, counts }]) =>
      `| \`${code}\` | ${SEVERITY[severity]} | ${specs.map((spec) => counts[spec] ?? 0).join(" | ")} |`,
  );
  const totals = SEVERITY.slice(0, 2).map(
    (label, severity) =>
      `| **${label === "warn" ? "warnings" : "errors"}** | | ${specs.map((spec) => findings.filter((f) => f.severity === severity && specName(f.source) === spec).length).join(" | ")} |`,
  );
  return [head, ...rows, ...totals].join("\n");
};

const known = () =>
  KNOWN.map(({ bug, spec, code, at }) => {
    const hit = findings.find(
      (finding) => specName(finding.source) === spec && finding.code === code && finding.path.join(".").includes(at),
    );
    return `| ${bug} | \`${code}\` | ${hit ? `found: ${where(hit)}` : "**not found** (fixed in the spec, or the rule broke)"} |`;
  }).join("\n");

const worst = () => {
  const rank = (code: string) => (PRIORITY.includes(code) ? PRIORITY.indexOf(code) : PRIORITY.length);
  const picked: Finding[] = [];
  const perRule = new Map<string, number>();
  for (const finding of [...findings].sort(
    (a, b) => a.severity - b.severity || rank(a.code) - rank(b.code) || fingerprint(a).localeCompare(fingerprint(b)),
  )) {
    if (finding.severity > 1 || rank(finding.code) === PRIORITY.length) continue;
    // A few per rule, so one noisy rule can't fill the list.
    if ((perRule.get(finding.code) ?? 0) >= 3) continue;
    perRule.set(finding.code, (perRule.get(finding.code) ?? 0) + 1);
    picked.push(finding);
    if (picked.length >= 18) break;
  }
  return picked
    .map(
      (finding) =>
        `- **${specName(finding.source)}** \`${finding.code}\` ${where(finding)}: ${finding.message.replace(/\s+/g, " ").replace(/\|/g, "\\|")}`,
    )
    .join("\n");
};

// The ratchet: accepted errors live in the baseline; anything else fails.
const baselineFile = custom ? option("--baseline") : BASELINE;
const baselinePath = baselineFile ? new URL(baselineFile, `file://${process.cwd()}/`) : undefined;
let baseline: string[] = [];
try {
  if (baselinePath) baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
} catch {
  // No baseline yet: every error is new.
}
const current = new Set(errors.map(fingerprint));
const fresh = errors.filter((finding) => !baseline.includes(fingerprint(finding)));
const fixed = baseline.filter((entry) => !current.has(entry));

if (updateBaseline && baselinePath) {
  writeFileSync(baselinePath, `${JSON.stringify([...current].sort(), null, 2)}\n`);
  console.log(`Baseline: ${current.size} accepted errors written to ${baselineFile}.`);
}

if (writeReport) {
  const versions = specs.map((name) => `${name} ${docs.get(name)?.info?.version ?? "?"}`).join(", ");
  const report = `# Spec quality

Generated by \`pnpm lint:specs\` from \`${RULESET}\` (${versions}). Do not edit by hand.

Errors break or mislead a generated client; warnings are wrong or vague but generators cope. What each rule checks, and the procedure teams follow, is in [spec-procedure.md](spec-procedure.md).

## Findings per rule

${table()}

## Bugs we hit, and the rule that catches each

| Bug | Rule | Today |
| --- | --- | --- |
${known()}

## Worst findings

At most three per rule, errors first.

${worst()}

## Baseline

${baseline.length} errors are accepted in \`${BASELINE}\` until their teams fix them. \`pnpm check\` fails on any error not in it.
`;
  writeFileSync(new URL(REPORT, `file://${root}`), report);
  // Biome formats Markdown (padded tables); format the report so `pnpm check` stays clean.
  execFileSync(`${root}node_modules/.bin/biome`, ["format", "--write", REPORT], { cwd: root, stdio: "ignore" });
}

// Console summary.
for (const spec of specs) {
  const of = findings.filter((finding) => specName(finding.source) === spec);
  console.log(
    `${spec}: ${of.filter((f) => f.severity === 0).length} errors, ${of.filter((f) => f.severity === 1).length} warnings`,
  );
}
if (custom) {
  for (const finding of findings.filter((f) => f.severity === 1 && args.includes("--warnings"))) {
    console.log(
      `  ${SEVERITY[finding.severity]} ${finding.code} ${relative(process.cwd(), finding.source)}:${finding.range.start.line + 1} ${where(finding)}: ${finding.message}`,
    );
  }
}
if (writeReport) console.log(`Report: ${REPORT}`);
if (fixed.length > 0) {
  console.log(`\nFixed since the baseline (run with --update-baseline to drop them):\n  ${fixed.join("\n  ")}`);
}
if (fresh.length > 0 && !updateBaseline) {
  console.error(`\n${fresh.length} new error(s):`);
  for (const finding of fresh) {
    console.error(`  ${specName(finding.source)} ${finding.code} ${where(finding)}: ${finding.message}`);
  }
  process.exitCode = 1;
}
