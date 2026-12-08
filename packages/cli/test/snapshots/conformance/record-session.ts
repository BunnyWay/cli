/**
 * Records one session against the bunny.net API. Run by the repository
 * owner, by hand. Never part of `bun test`.
 *
 *   BUNNY_RECORD_API_KEY=... bun packages/cli/test/snapshots/conformance/record-session.ts \
 *     script --out <dir outside the repository> [--dry-run] [--yes]
 *   BUNNY_RECORD_API_KEY=... bun packages/cli/test/snapshots/conformance/record-session.ts \
 *     pullzone --pull-zone <id> --domain <name> [--issue] --out <dir> [--dry-run] [--yes]
 *
 * The key comes from `BUNNY_RECORD_API_KEY` and from nowhere else. It is sent
 * in the `AccessKey` header and is never printed, recorded or written.
 * Request headers are not recorded at all.
 *
 * A recording goes to the production API unless `BUNNY_RECORD_API_URL` names
 * another deployment of it (a staging one), an HTTPS base URL, AND the same
 * host is given with `--api-host`. The variable alone is refused: Bun fills
 * the environment from dotenv files in the working directory, so a variable
 * is not proof that the person at the keyboard chose the host.
 */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { base64Forms } from "./literal-search.ts";
import { resolveOutsideRepo } from "./outside-repo.ts";
import {
  creationScriptName,
  keyProblem,
  type RunOptions,
  runSession,
  SESSION_FAKES,
  type SessionParams,
  scriptName,
  type Transport,
} from "./sessions.ts";
import { SESSION_NAMES, type SessionName } from "./types.ts";

/** Where a recording goes unless the owner names another deployment of the API. */
const API_URL = "https://api.bunny.net";
const KEY_VARIABLE = "BUNNY_RECORD_API_KEY";
/**
 * Another deployment of the API to record against, a staging one. Its own
 * variable, not `BUNNYNET_API_URL`, which the CLI reads. It is not enough
 * on its own, since a dotenv file can set it: `main` also wants the host
 * typed again with `--api-host`. The key goes to this host, so it is HTTPS, with at most a plain
 * path prefix.
 */
const URL_VARIABLE = "BUNNY_RECORD_API_URL";

/** The origin to record against, or why the variable's value cannot be one. */
export function recordingOrigin(
  value: string | undefined,
): { origin: string } | { problem: string } {
  if (value === undefined || value === "") return { origin: API_URL };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { problem: "it is not a URL" };
  }
  if (url.protocol !== "https:") return { problem: "it is not HTTPS" };
  if (url.username !== "" || url.password !== "") {
    return { problem: "it carries a user or a password" };
  }
  if (url.search !== "" || url.hash !== "") {
    return { problem: "it has a query or a fragment" };
  }
  // A deployment may sit under a prefix (https://host/api): plain segments only, so nothing in it can be mistaken for a route.
  if (!/^(\/[A-Za-z0-9_-]+)*\/?$/.test(url.pathname)) {
    return { problem: "its path is not a plain prefix" };
  }
  return { origin: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}
export const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

interface Arguments {
  session: SessionName;
  out: string;
  dryRun: boolean;
  yes: boolean;
  issue: boolean;
  pullZoneId: number | undefined;
  domain: string | undefined;
  /** The host of another deployment, typed again on the command line. */
  apiHost: string | undefined;
}

const USAGE = [
  "Usage:",
  "  record-session.ts script --out <dir> [--dry-run] [--yes] [--api-host <host>]",
  "  record-session.ts creation --out <dir> [--dry-run] [--yes] [--api-host <host>]",
  "  record-session.ts pullzone --pull-zone <id> --domain <name> [--issue] --out <dir> [--dry-run] [--yes] [--api-host <host>]",
  "",
  `The API key is read from ${KEY_VARIABLE}. --out must be outside any git repository.`,
  `To record against another deployment of the API, set ${URL_VARIABLE} to its base URL (https://host, or https://host/prefix) and give the host again with --api-host.`,
].join("\n");

class UsageError extends Error {}

const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

export function parseArguments(argv: string[]): Arguments {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const positional: string[] = [];
  const valued = ["--out", "--pull-zone", "--domain", "--api-host"];
  const plain = ["--dry-run", "--yes", "--issue"];
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index] ?? "";
    if (valued.includes(argument)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`${argument} needs a value.`);
      }
      values.set(argument, value);
      index += 1;
    } else if (plain.includes(argument)) {
      flags.add(argument);
    } else if (argument.startsWith("-")) {
      // No flag carries the key: an unknown one is refused, not guessed at.
      throw new UsageError(`Unknown flag ${argument}.`);
    } else {
      positional.push(argument);
    }
  }
  const [session, ...rest] = positional;
  if (rest.length > 0 || !SESSION_NAMES.includes(session as SessionName)) {
    throw new UsageError("Name one session: script, creation or pullzone.");
  }
  const out = values.get("--out");
  if (!out) throw new UsageError("--out is required.");

  const zone = values.get("--pull-zone");
  const domain = values.get("--domain")?.toLowerCase();
  if (session === "pullzone") {
    // A whole number that is itself: past 2^53 the number read is not the one typed.
    if (
      !zone ||
      !/^[1-9]\d*$/.test(zone) ||
      !Number.isSafeInteger(Number(zone))
    ) {
      throw new UsageError("--pull-zone needs a pull zone id.");
    }
    if (!domain || !HOSTNAME.test(domain)) {
      throw new UsageError("--domain needs a hostname, without a scheme.");
    }
  } else if (zone || domain || flags.has("--issue")) {
    throw new UsageError(
      "--pull-zone, --domain and --issue belong to the pullzone session.",
    );
  }
  return {
    session: session as SessionName,
    out,
    dryRun: flags.has("--dry-run"),
    yes: flags.has("--yes"),
    issue: flags.has("--issue"),
    pullZoneId: zone ? Number(zone) : undefined,
    domain,
    apiHost: values.get("--api-host")?.toLowerCase(),
  };
}

/** What `main` touches outside itself; a test passes its own. */
export interface Surroundings {
  env: Record<string, string | undefined>;
  transport: Transport;
  log: (line: string) => void;
  error: (line: string) => void;
  /** How long a cleanup waits for a request that was on its way; a test passes 0. */
  settleMs?: number;
}

const REAL: Surroundings = {
  env: process.env,
  transport: (request) => fetch(request),
  log: (line) => console.log(line),
  error: (line) => console.error(line),
};

function printPlan(
  io: Surroundings,
  args: Arguments,
  plan: string[],
  creates: string[],
  out: string,
  origin: string,
): void {
  io.log(`Session "${args.session}" against ${origin}.`);
  if (origin !== API_URL) {
    io.log(
      `That is not the production API: ${URL_VARIABLE} is set. The key in ${KEY_VARIABLE} is sent there.`,
    );
  }
  io.log("");
  io.log("It will create, and remove again:");
  for (const line of creates) io.log(`  ${line}`);
  if (args.session === "creation") {
    io.log("");
    io.log(
      "The pull zone is deleted only after it is read and found to be the session's own: it names the session's script as its script, carries the name that script reported, and answers to no hostname the script does not report. It is read twice: while its script exists, when it must name that script, and again once the script is deleted, when it must be otherwise unchanged and name that script or none. Otherwise it is left and named under NOT REMOVED. It is also left while a script of the session may still exist.",
    );
  }
  if (args.session === "pullzone") {
    io.log("");
    io.log(
      "It changes nothing else on the pull zone. Force SSL is set on the hostname it adds, and ends on the value the hostname started with.",
    );
    io.log(
      args.issue
        ? "--issue: it requests a real certificate for the domain, which must already point at the pull zone. It also adds, and removes, one more hostname under the domain, with no DNS record, to record the refusal; if a wildcard record covers that name, a certificate is issued for it as well."
        : "Without --issue it still requests a certificate for the domain, to record the refusal. The domain must NOT point at the pull zone yet: if it does, a certificate is issued.",
    );
    io.log(
      "With or without --issue, it also requests a certificate for a name under the domain that it never adds to a zone (cli-conformance-unregistered-...), to record that refusal. If a wildcard hostname on any of your pull zones covers that name, a certificate is issued for it.",
    );
  }
  io.log("");
  io.log(`Requests, in order (${plan.length} lines):`);
  for (const line of plan) io.log(`  ${line}`);
  io.log("");
  io.log(`The capture goes to ${join(out, `${args.session}.json`)}.`);
}

/**
 * Create the output directory and prove a file can be written in it, before
 * anything is sent: a capture that cannot be saved would be lost after the
 * real requests, an issued certificate included.
 */
function prepareOutput(directory: string): boolean {
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const probe = join(directory, `.write-test-${crypto.randomUUID()}`);
    writeFileSync(probe, "", { mode: 0o600, flag: "wx" });
    rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

/** Variables that make the runtime print request headers, or let another party read them. */
export function unsafeEnvironment(
  env: Record<string, string | undefined>,
): string[] {
  // A proxy reads the request; an added certificate authority lets one in.
  const proxies = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
  ];
  return Object.keys(env)
    .filter((name) => (env[name] ?? "") !== "")
    .filter((name) => {
      const upper = name.toUpperCase();
      return (
        upper.startsWith("BUN_CONFIG_VERBOSE") ||
        proxies.includes(upper) ||
        (upper === "NODE_TLS_REJECT_UNAUTHORIZED" && env[name] === "0")
      );
    })
    .sort();
}

const REMOVED = "[removed]";

/**
 * The last line of defence: everything about to be printed or written goes
 * through this, and any occurrence of a listed secret is replaced. Nothing
 * above is meant to let one through; this is for the path nobody thought of.
 */
export function scrubber(secrets: string[]): (text: string) => string {
  return (text) => {
    let clean = text;
    for (const secret of secrets) {
      if (secret === "") continue;
      for (const form of new Set([
        secret,
        JSON.stringify(secret).slice(1, -1),
        encodeURIComponent(secret),
        // Base64 at each alignment, in both alphabets, as the literal search.
        ...base64Forms(secret).filter((form) => form.length >= 8),
      ])) {
        clean = clean.replaceAll(form, REMOVED);
      }
    }
    return clean;
  };
}

function writeCapture(directory: string, name: string, data: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, name);
  writeFileSync(path, data, { mode: 0o600 });
  // An existing file keeps its old mode through a rewrite; set it again.
  chmodSync(path, 0o600);
  return path;
}

export async function main(
  argv: string[],
  outer: Surroundings = REAL,
): Promise<number> {
  // The fake secret values from the start; the key joins them once it is read.
  const secrets: string[] = [...SESSION_FAKES.secretValues];
  const scrub = scrubber(secrets);
  const io: Surroundings = {
    ...outer,
    log: (line) => outer.log(scrub(line)),
    error: (line) => outer.error(scrub(line)),
  };
  let args: Arguments;
  let out: string;
  try {
    args = parseArguments(argv);
    out = resolveOutsideRepo(args.out);
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    io.error("");
    io.error(USAGE);
    return 1;
  }

  const target = recordingOrigin(io.env[URL_VARIABLE]);
  if ("problem" in target) {
    io.error(`${URL_VARIABLE} cannot be used: ${target.problem}.`);
    return 1;
  }
  const { origin } = target;
  // A variable alone never moves a recording: the runtime also fills the environment from dotenv files in the
  // working directory, which can arrive in a commit. The host has to be typed again, on the command line.
  const host = new URL(origin).host;
  if (origin !== API_URL && args.apiHost !== host) {
    io.error(
      args.apiHost === undefined
        ? `${URL_VARIABLE} names a host that is not the production API. To record there, give that host again with --api-host. Nothing was sent.`
        : `--api-host is not the host ${URL_VARIABLE} names. Give the two the same host, port included. Nothing was sent.`,
    );
    return 1;
  }
  if (origin === API_URL && args.apiHost !== undefined) {
    io.error(
      `--api-host was given and ${URL_VARIABLE} is not set: there is no other deployment to record against. Nothing was sent.`,
    );
    return 1;
  }

  const now = new Date();
  const params: SessionParams = {
    suffix: `${now.toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8)}`,
    today: now.toISOString().slice(0, 10),
    unknownUuid: crypto.randomUUID(),
    pullZoneId: args.pullZoneId,
    domain: args.domain,
    issue: args.issue,
  };
  const base: Omit<RunOptions, "dryRun" | "key" | "transport"> = {
    session: args.session,
    params,
    baseUrl: origin,
  };

  // The plan comes from a dry run of the session itself: it sends nothing.
  const planned = await runSession({
    ...base,
    dryRun: true,
    key: "",
    transport: () => {
      throw new Error("A dry run sends nothing.");
    },
  });
  if (planned.error) {
    io.error(`The plan could not be built: ${planned.error.message}`);
    return 1;
  }
  printPlan(io, args, planned.plan, planned.creates, out, origin);
  if (args.dryRun) {
    io.log("");
    io.log("Dry run: nothing was sent.");
    return 0;
  }
  if (!args.yes) {
    io.log("");
    io.log("Nothing was sent. Run again with --yes to record.");
    return 1;
  }

  const unsafe = unsafeEnvironment(io.env);
  if (unsafe.length > 0) {
    io.error(
      `Unset ${unsafe.join(", ")} first: with it, the runtime prints request headers, or the request passes through another party. Nothing was sent.`,
    );
    return 1;
  }

  const key = io.env[KEY_VARIABLE];
  if (!key) {
    io.error(`${KEY_VARIABLE} is not set.`);
    return 1;
  }
  secrets.push(key);
  const problem = keyProblem(key);
  if (problem !== null) {
    io.error(`${KEY_VARIABLE} cannot be used: ${problem}. Nothing was sent.`);
    return 1;
  }

  if (!prepareOutput(out)) {
    io.error("--out cannot be created or written to. Nothing was sent.");
    return 1;
  }

  // Ctrl-C stops the request in flight; the session then removes what it created.
  const abort = new AbortController();
  let cleaning = false;
  const onSignal = () => {
    if (cleaning) {
      io.error("Still removing what the session created. Wait.");
      return;
    }
    // Abort first: a print to a terminal that has just closed may throw.
    abort.abort();
    try {
      io.error("Interrupted. Removing what the session created...");
    } catch {
      // Nobody is left to read it; the cleanup matters, the line does not.
    }
  };
  // A closed terminal (SIGHUP) and a kill (SIGTERM) clean up like Ctrl-C.
  for (const signal of SIGNALS) process.on(signal, onSignal);

  io.log("");
  io.log("Recording...");
  const result = await runSession({
    ...base,
    dryRun: false,
    key,
    transport: io.transport,
    signal: abort.signal,
    onCleanup: () => {
      cleaning = true;
    },
    settleMs: io.settleMs,
  });
  for (const signal of SIGNALS) process.off(signal, onSignal);

  // What is left on the account is said first, before the capture is written: a write that fails or hangs must not keep it from being read.
  if (result.leftBehind.length > 0) {
    io.error("");
    io.error("NOT REMOVED. Remove by hand:");
    for (const line of result.leftBehind) io.error(`  ${line}`);
  }
  if (result.error) {
    io.error("");
    io.error(`The session stopped early: ${result.error.message}`);
    io.error("The capture is marked incomplete; the sanitiser refuses it.");
    io.error(
      args.session === "script"
        ? `Check that no Edge Script named "${scriptName(params)}" is left on the account.`
        : args.session === "creation"
          ? `Check that no Edge Script named "${creationScriptName(params)}" is left on the account, and no pull zone made for it.`
          : `Check that pull zone ${args.pullZoneId} holds no hostname this session added: the domain, or a name starting with "cli-conformance-".`,
    );
  }
  if (result.notices.length > 0) {
    io.error("");
    io.error("The session cannot vouch for everything:");
    for (const line of result.notices) io.error(`  ${line}`);
  }

  let written = true;
  try {
    const path = writeCapture(
      out,
      `${args.session}.json`,
      scrub(`${JSON.stringify(result.capture, null, 2)}\n`),
    );
    io.log(
      `${result.capture.exchanges.length} exchanges written to ${path} (mode 600).`,
    );
  } catch {
    written = false;
    io.error("The capture could not be written.");
  }
  if (
    result.error ||
    result.leftBehind.length > 0 ||
    result.notices.length > 0
  ) {
    return 1;
  }
  io.log("Everything the session created was removed.");
  return written ? 0 : 1;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
