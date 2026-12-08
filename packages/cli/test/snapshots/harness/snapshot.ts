/**
 * What a scenario leaves behind, as two text snapshots.
 *
 * - The **feature snapshot** is what must hold across the rewrite: the writes
 *   sent (in order), the reads sent (as a set), what the storage host was
 *   sent and holds (`storage-section.ts`, for a scenario that asked for it),
 *   the processes started, the
 *   files left on disk with their modes, the exit code, and the parsed JSON
 *   document. It changes only under a declared change (a D-number; the
 *   README beside the scenarios lists them).
 * - The **presentation snapshot** is the text on stdout and stderr. It may
 *   change, and every changed line is read in the pull request.
 *
 * Snapshots are plain text in `.snap` files: a compact-JSON `.json` snapshot fails `biome ci`, and a
 * table in `.md` fails Prettier.
 */
import { expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LoggedRequest } from "@bunny.net/scripting/testing";
import { type KeyLabel, TEST_KEYS } from "./sandbox.ts";
import { type StorageRun, storageSection } from "./storage-section.ts";

export const SNAPSHOTS_DIR = join(import.meta.dir, "..", "__snapshots__");

/** GET routes that change state on the server; recorded with the writes. */
const WRITING_GETS = new Set(["/pullzone/loadFreeCertificate"]);

/** A prompt a command opened, as the in-process harness saw it. */
export interface AskedPrompt {
  type: string;
  message: string;
  initial?: unknown;
  choices?: string[];
}

export interface RunResult {
  /** in-process only: the prompts opened, in order. */
  prompts: AskedPrompt[];
  exitCode: number;
  stdout: string;
  stderr: string;
  requests: LoggedRequest[];
  guardLog: string;
  processLog: string;
  files: string[];
  /** Files written outside the project, when a scenario plants a way out. */
  outside: string[];
  /** What the fake storage host received and holds, when the scenario asked for it. */
  storage?: StorageRun;
}

export interface SnapshotHeader {
  id: string;
  harness: "spawned" | "in-process";
  argv: string[];
  declared: ReadonlyArray<string>;
  answers?: ReadonlyArray<unknown>;
  terminal?: boolean;
  /** The scenario declared that it sends a credential where it does not belong: see `Scenario.strayCredentials`. */
  strayCredentials?: boolean;
}

function requestLine(request: LoggedRequest): string {
  const query = request.query
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `${request.method} ${request.path}${query ? `?${query}` : ""}`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => [key, sortKeys(entry)]),
  );
}

function indent(text: string, by = "  "): string {
  return text
    .split("\n")
    .map((line) => (line === "" ? "" : `${by}${line}`))
    .join("\n");
}

function section(title: string, lines: string[]): string {
  return lines.length === 0
    ? `${title}: (none)`
    : `${title}:\n${lines.map((line) => indent(line)).join("\n")}`;
}

function keyLabel(accessKey: string | null): string {
  if (accessKey === null) return "no key";
  const match = (Object.keys(TEST_KEYS) as KeyLabel[]).find(
    (label) => TEST_KEYS[label] === accessKey,
  );
  return match ? `${match} key` : "an unknown key";
}

/** Does this invocation ask for JSON? */
export function wantsJson(argv: ReadonlyArray<string>): boolean {
  return argv.some(
    (arg, index) =>
      arg === "--output=json" ||
      arg === "-o=json" ||
      ((arg === "--output" || arg === "-o") && argv[index + 1] === "json"),
  );
}

export function featureSnapshot(
  header: SnapshotHeader,
  result: RunResult,
  normalise: (text: string) => string,
): string {
  const writes: string[] = [];
  const reads = new Set<string>();
  const credentials = new Set<string>();
  for (const request of result.requests) {
    credentials.add(
      `${keyLabel(request.accessKey)}, user agent ${request.userAgent ?? "(none)"}`,
    );
    const isWrite = request.method !== "GET" || WRITING_GETS.has(request.path);
    if (!isWrite) {
      reads.add(requestLine(request));
      continue;
    }
    writes.push(
      request.body === undefined
        ? requestLine(request)
        : `${requestLine(request)}\n  body: ${JSON.stringify(sortKeys(request.body))}`,
    );
  }

  const refused = [
    ...new Set(
      result.guardLog.split("\n").filter((line) => line.startsWith("refuse ")),
    ),
  ];

  const parts = [
    `scenario: ${header.id}`,
    `harness: ${header.harness}`,
    `argv: ${header.argv.join(" ")}`,
    `declared changes: ${header.declared.length > 0 ? header.declared.join(", ") : "(none)"}`,
  ];
  if (header.harness === "in-process") {
    parts.push(
      `terminal: ${header.terminal ? "yes" : "no"}`,
      `answers: ${JSON.stringify(header.answers ?? [])}`,
    );
  }
  if (header.harness === "in-process") {
    parts.push(
      section(
        "prompts opened, in order",
        result.prompts.map((prompt) => `${prompt.type}: ${prompt.message}`),
      ),
    );
  }
  parts.push(
    "",
    `exit: ${result.exitCode}`,
    "",
    section("writes, in order", writes),
    section("reads, as a set", [...reads].sort()),
    section("credentials seen by the API", [...credentials].sort()),
  );
  // Only for a scenario that asked for storage: every other snapshot is as it was.
  if (result.storage !== undefined) {
    parts.push(
      storageSection(header.id, result.storage, result.requests, {
        strayCredentials: header.strayCredentials === true,
      }),
    );
  }
  parts.push(
    section("network refused", refused),
    section(
      "processes started",
      result.processLog.split("\n").filter((line) => line !== ""),
    ),
    section("files", result.files),
  );
  if (result.outside.length > 0) {
    parts.push(section("files outside the project", result.outside));
  }

  if (wantsJson(header.argv)) {
    let document: string;
    try {
      document = JSON.stringify(
        sortKeys(maskErrorWording(JSON.parse(result.stdout.trim()))),
        null,
        2,
      );
    } catch {
      document = `(stdout is not one JSON document)\n${result.stdout}`;
    }
    parts.push(`json document, keys sorted:\n${indent(document)}`);
  }

  return `${normalise(parts.join("\n"))}\n`;
}

/**
 * In an error document the keys, `status`, `field` and `validationErrors` are
 * features; the wording of `error` and `hint` is presentation (declared
 * change D2 rewords errors) and is read in the presentation snapshot.
 */
function maskErrorWording(document: unknown): unknown {
  if (
    !document ||
    typeof document !== "object" ||
    Array.isArray(document) ||
    typeof (document as { error?: unknown }).error !== "string"
  ) {
    return document;
  }
  const masked: Record<string, unknown> = { ...document, error: "<wording>" };
  if (typeof masked.hint === "string") masked.hint = "<wording>";
  return masked;
}

export function presentationSnapshot(
  header: SnapshotHeader,
  result: RunResult,
  normalise: (text: string) => string,
): string {
  return `${normalise(
    [
      `scenario: ${header.id}`,
      "",
      "--- stdout",
      result.stdout,
      "--- stderr",
      result.stderr,
      ...(header.harness === "in-process"
        ? [
            "--- prompts",
            ...result.prompts.flatMap((prompt) => [
              `${prompt.type}: ${prompt.message}${prompt.initial === undefined ? "" : ` (initial: ${JSON.stringify(prompt.initial)})`}`,
              ...(prompt.choices ?? []).map((choice) => `  - ${choice}`),
            ]),
          ]
        : []),
      "--- end",
    ].join("\n"),
  )}\n`;
}

export function snapshotPaths(id: string): {
  feature: string;
  presentation: string;
} {
  return {
    feature: join(SNAPSHOTS_DIR, `${id}.feature.snap`),
    presentation: join(SNAPSHOTS_DIR, `${id}.presentation.snap`),
  };
}

export const UPDATING = process.env.UPDATE_SNAPSHOTS === "1";

/**
 * Compare a snapshot with the one on disk. With `UPDATE_SNAPSHOTS=1` the snapshot
 * is written instead; a snapshot is never regenerated to make a suite green
 * without a declared change behind it.
 */
export function expectSnapshot(path: string, actual: string): void {
  if (UPDATING) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, actual);
    return;
  }
  if (!existsSync(path)) {
    throw new Error(
      `No snapshot at ${path}. Record it with UPDATE_SNAPSHOTS=1 and review it.`,
    );
  }
  expect(actual).toBe(readFileSync(path, "utf-8"));
}
