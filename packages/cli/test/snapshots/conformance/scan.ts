/**
 * The scan every committed fixture and snapshot must pass: nothing that
 * looks like a credential, an account's host or address, or a person.
 *
 * It reports where a match is and how long it is, never the match itself: a
 * test log is not a place for a value that may be real.
 *
 * Extending it: a hostname the CLI itself prints goes in `ALLOWED_HOSTNAMES`, and a configuration key it names by its path in `ALLOWED_CONFIG_KEYS`;
 * a file extension that reads like a top-level domain goes in
 * `FILE_EXTENSIONS`. All three lists are exact and fail closed. Two more
 * lists let through values of the fake account alone, each by its exact
 * value: `DERIVED_ZONE_NAMES` and `SEEDED_RULE_GUIDS`.
 */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";

export type ScanPattern =
  | "pem-marker"
  | "hex-run"
  | "base64-run"
  | "long-token"
  | "email"
  | "hostname"
  | "uuid"
  | "ipv4"
  | "ipv6";

export interface ScanFinding {
  pattern: ScanPattern;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
  length: number;
}

/** Reserved by RFC 2606 and RFC 6761: no real host answers under them. */
const RESERVED_DOMAINS = ["example.com", "example.org", "example.net"];
const RESERVED_SUFFIXES = [".test", ".example", ".invalid", ".localhost"];
const RESERVED_TLDS = ["test", "example", "invalid", "localhost"];

/**
 * Hostnames the CLI prints itself, in help text, hints and template URLs.
 * Exact names only: `bunny.net` here does not allow `anything.bunny.net`, and
 * a pull zone's `*.b-cdn.net` name is account data, so it is not listed.
 */
export const ALLOWED_HOSTNAMES: ReadonlyArray<string> = [
  // The product's own sites, named in help text and hints.
  "bunny.net",
  "api.bunny.net",
  "cli.bunny.net",
  "dash.bunny.net",
  "docs.bunny.net",
  // Template repositories and the update check.
  "github.com",
  // Printed by the CLI's own text: the comment yargs puts in its completion script, and the `<name>.b-cdn.net` placeholder in the help of `sites`.
  "stackoverflow.com",
  "b-cdn.net",
];

/**
 * Endings that make a dotted token a file name, not a hostname
 * (`script.json`, `dist/worker.js`). A token with any other ending is judged
 * as a hostname.
 */
export const FILE_EXTENSIONS: ReadonlyArray<string> = [
  "cjs",
  // What a site's assets end with: the files a scenario of a deploy with assets syncs, and those the fake storage host is seeded with. None is a top-level domain.
  "css",
  "env",
  "gitignore",
  "html",
  "js",
  "json",
  "jsonc",
  "jsx",
  "lock",
  "mjs",
  "png",
  "svg",
  "toml",
  "ts",
  "tsx",
  "txt",
  "yaml",
  "yml",
];

/**
 * Dotfiles whose name reads like a hostname. Matched with the leading dot,
 * so `env.production` on its own is still judged as a hostname.
 */
export const ALLOWED_DOTFILES: ReadonlyArray<string> = [
  ".env.development",
  ".env.local",
  ".env.production",
  ".env.staging",
];

/**
 * File names whose ending is also a country's top-level domain. Exact names:
 * `md` is not in `FILE_EXTENSIONS`, so any other name under it is a hostname.
 */
export const ALLOWED_FILE_NAMES: ReadonlyArray<string> = [
  "agents.md",
  "changelog.md",
  "claude.md",
  "readme.md",
  "skill.md",
];

/**
 * Keys of `bunny.jsonc` the CLI names by their path, in help text, hints and
 * the issues of an invalid configuration. Exact paths, in lower case: a
 * dotted token that is not one of these is still judged as a hostname.
 */
export const ALLOWED_CONFIG_KEYS: ReadonlyArray<string> = [
  "scripts.id",
  "scripts.name",
  "scripts.type",
  "scripts.main",
  "scripts.engine",
  "scripts.engine.kind",
  "scripts.engine.compatibilitydate",
  "scripts.assets",
  "scripts.assets.directory",
  "scripts.assets.binding",
  "scripts.assets.uploadmode",
  "scripts.pullzones",
];

/**
 * The storage zone names a deploy derives for the fake account, in the
 * scenarios that leave `scripts.assets.binding` out: `sz-`, eight
 * characters of the digest of the fake's account id, and the script's
 * name. The account id of the fake is fixed, so these are constants; a
 * test of `scan.test.ts` computes each from that id.
 *
 * Such a name is 28 characters or fewer and passes on its own. As the
 * first name of a storage path (`/<name>/css/site.css`) it is one word of
 * a longer run, and its eight characters, letters and digits mixed, then
 * read as a piece of a key. So a name of this list, **standing whole
 * between two slashes or at an end of the run**, is taken out of the run
 * before the run is judged. Exactly these values: another name of the
 * same shape (another account's digest, another script) is still judged,
 * and still stops the scan, which a test holds.
 */
export const DERIVED_ZONE_NAMES: ReadonlyArray<string> = [
  "sz-222e0734-alpha-standalone",
  "sz-222e0734-gamma-bare",
  "sz-222e0734-my-script",
];

/** A run with every derived zone name of the fake account taken out, where one stands as a whole name of a path. */
const withoutDerivedZoneNames = (run: string): string =>
  run
    .split("/")
    .filter((name) => !DERIVED_ZONE_NAMES.includes(name))
    .join("/");

/**
 * The `Guid`s of the edge rules the scenarios seed on a pull zone of the
 * fake account, in the fake's own form (zeroes around a number). A rule
 * that a deploy updates is sent back with its `Guid`, so the body of that
 * write holds it. Exactly these values, in lower case: any other UUID
 * still stops the scan, which a test holds.
 */
export const SEEDED_RULE_GUIDS: ReadonlyArray<string> = [
  "00000000-0000-4000-8000-000000008001",
  "00000000-0000-4000-8000-000000008002",
];

export function isReservedDomain(domain: string): boolean {
  const name = domain.toLowerCase().replace(/\.$/, "");
  if (RESERVED_TLDS.includes(name)) return true;
  if (RESERVED_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  return RESERVED_DOMAINS.some(
    (reserved) => name === reserved || name.endsWith(`.${reserved}`),
  );
}

function isAllowedHostname(candidate: string): boolean {
  const name = candidate.toLowerCase();
  if (isReservedDomain(name)) return true;
  if (ALLOWED_HOSTNAMES.includes(name)) return true;
  if (ALLOWED_FILE_NAMES.includes(name)) return true;
  if (ALLOWED_CONFIG_KEYS.includes(name)) return true;
  const ending = name.slice(name.lastIndexOf(".") + 1);
  return FILE_EXTENSIONS.includes(ending);
}

function isAllowedIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  const [a, b, c] = parts;
  if (parts.some((part) => part > 255)) return true; // Not an address.
  if (a === 127) return true;
  // Documentation ranges, RFC 5737.
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

/**
 * An API error key (`pullzone.hostname_already_registered`) reads as a
 * hostname followed by `_`. The one shape let through: lower-case letters, one
 * dot, then words joined by `_`, taken to the end of the token.
 */
const ERROR_KEY = /^[a-z]+\.[a-z]+(?:_[a-z]+)+$/;

function isErrorKey(match: RegExpExecArray): boolean {
  const rest = match.input.slice(match.index + match[0].length);
  const tail = /^[A-Za-z0-9_.-]*/.exec(rest)?.[0] ?? "";
  const before = match.input[match.index - 1] ?? "";
  return (
    tail.startsWith("_") && before !== "_" && ERROR_KEY.test(match[0] + tail)
  );
}

/** The eight groups of an IPv6 address, or null when the text is not one. */
function parseIpv6(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groupsOf = (half: string) => (half === "" ? [] : half.split(":"));
  const head = groupsOf(halves[0] ?? "");
  const tail = halves.length === 2 ? groupsOf(halves[1] ?? "") : [];
  const all = [...head, ...tail];
  if (all.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  if (halves.length === 1) {
    return all.length === 8 ? all.map((group) => parseInt(group, 16)) : null;
  }
  if (all.length > 7) return null;
  const zeros = new Array<number>(8 - all.length).fill(0);
  return [
    ...head.map((group) => parseInt(group, 16)),
    ...zeros,
    ...tail.map((group) => parseInt(group, 16)),
  ];
}

function isAllowedIpv6(groups: number[]): boolean {
  const loopback =
    groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1;
  // Documentation range, RFC 3849.
  const documentation = groups[0] === 0x2001 && groups[1] === 0x0db8;
  return loopback || documentation;
}

/** A run of letters and digits this long, holding a digit, is not a word. */
const ALNUM_RUN = 24;
/** A run of letters alone this long is not a name. */
const LETTERS_ONLY_RUN = 44;
/** From this length, a run of words and separators is judged word by word. */
const SEPARATED_RUN = 32;
/** A word mixing letters and digits may be this long (`sha256`, `utf8`). */
const MIXED_WORD = 6;
/** A number may be this long. */
const DIGIT_WORD = 12;

/**
 * Whether a run of `[A-Za-z0-9+/_-]` is key-shaped. It is judged by length and
 * by what its words are made of, never by its case.
 *
 * A path or a slug is a run too (`/compute/script/1001/variables/4001`,
 * `do-not-print-this-value`). What keeps those out is that their words are
 * plain: letters only, or a short number. A key's words mix letters and
 * digits, or run long.
 */
export function tokenOffends(run: string): boolean {
  const words = run.split(/[+/_=-]+/).filter((word) => word !== "");
  const mixed = (word: string) => /[A-Za-z]/.test(word) && /\d/.test(word);
  if (words.some((word) => word.length >= ALNUM_RUN && /\d/.test(word))) {
    return true;
  }
  if (words.some((word) => word.length >= LETTERS_ONLY_RUN)) return true;
  if (run.length < SEPARATED_RUN) return false;
  return words.some(
    (word) =>
      (mixed(word) && word.length > MIXED_WORD) ||
      (/^\d+$/.test(word) && word.length > DIGIT_WORD),
  );
}

const PATTERNS: ReadonlyArray<{
  pattern: ScanPattern;
  expression: RegExp;
  /** Returns false to let a match through. */
  offends?: (match: RegExpExecArray) => boolean;
}> = [
  { pattern: "pem-marker", expression: /-----(?:BEGIN|END)\b/g },
  {
    pattern: "uuid",
    expression:
      /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi,
    offends: (match) => !SEEDED_RULE_GUIDS.includes(match[0]),
  },
  { pattern: "hex-run", expression: /[0-9a-f]{32,}/gi },
  {
    // Both alphabets, both cases present. Letters alone need 44 characters:
    // the API's own property names reach 40.
    pattern: "base64-run",
    expression: /[A-Za-z0-9+/_-]{40,}={0,2}/g,
    offends: (match) =>
      /[A-Z]/.test(match[0]) &&
      /[a-z]/.test(match[0]) &&
      (match[0].length >= LETTERS_ONLY_RUN || /[^A-Za-z]/.test(match[0])),
  },
  {
    // Whatever the case and the alphabet: hexadecimal with or without dashes,
    // base32, base36, identifiers glued together. See `tokenOffends`.
    pattern: "long-token",
    expression: /[A-Za-z0-9+/_-]{24,}={0,2}/g,
    offends: (match) => tokenOffends(withoutDerivedZoneNames(match[0])),
  },
  {
    pattern: "email",
    expression: /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g,
    offends: (match) => !isReservedDomain(match[1] ?? ""),
  },
  {
    pattern: "hostname",
    expression:
      /(?<![A-Za-z0-9-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z](?![A-Za-z0-9-])/gi,
    offends: (match) => {
      if (isAllowedHostname(match[0])) return false;
      if (isErrorKey(match)) return false;
      const dotted = match.input[match.index - 1] === ".";
      return !(dotted && ALLOWED_DOTFILES.includes(`.${match[0]}`));
    },
  },
  {
    pattern: "ipv4",
    expression: /(?<![0-9.])(?:\d{1,3}\.){3}\d{1,3}(?![0-9.])/g,
    offends: (match) => !isAllowedIpv4(match[0]),
  },
  {
    pattern: "ipv6",
    expression:
      /(?<![0-9A-Za-z:.])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![0-9A-Za-z:.])/gi,
    offends: (match) => {
      if (!/[0-9a-f]/i.test(match[0])) return false;
      const groups = parseIpv6(match[0]);
      return groups !== null && !isAllowedIpv6(groups);
    },
  },
];

/** Every offender in a string. Overlapping patterns each report. */
export function scanText(text: string): ScanFinding[] {
  const findings: ScanFinding[] = [];
  const lineStarts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\n") lineStarts.push(index + 1);
  }
  const locate = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - (lineStarts[low] ?? 0) + 1 };
  };
  const seen = new Set<string>();
  // The domain of an e-mail address is judged with the address, once.
  const emails: Array<[number, number]> = [];
  for (const { pattern, expression, offends } of PATTERNS) {
    for (const match of text.matchAll(expression)) {
      if (pattern === "email") {
        emails.push([match.index, match.index + match[0].length]);
      }
      if (
        pattern === "hostname" &&
        emails.some(([from, to]) => match.index >= from && match.index < to)
      ) {
        continue;
      }
      if (offends && !offends(match)) continue;
      const key = `${pattern}:${match.index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        pattern,
        ...locate(match.index),
        length: match[0].length,
      });
    }
  }
  return findings.sort(
    (a, b) =>
      a.line - b.line ||
      a.column - b.column ||
      a.pattern.localeCompare(b.pattern),
  );
}

const SNAPSHOTS = join(import.meta.dir, "..");

/** Committed files built from, or checked against, a real account's answers. */
export const SCANNED_DIRECTORIES: ReadonlyArray<string> = [
  join(import.meta.dir, "fixtures"),
  join(SNAPSHOTS, "__snapshots__"),
  // The target documents, not the test code beside them.
  join(SNAPSHOTS, "targets", "__snapshots__"),
];

/** Every file under the scanned directories; a directory that does not exist yet has none. */
export function scannedFiles(
  directories: ReadonlyArray<string> = SCANNED_DIRECTORIES,
): string[] {
  const files: string[] = [];
  for (const directory of directories) {
    if (!existsSync(directory)) continue;
    const glob = new Bun.Glob("**/*");
    for (const name of glob.scanSync({
      cwd: directory,
      dot: true,
      onlyFiles: true,
    })) {
      files.push(join(directory, name));
    }
  }
  return files.sort();
}

export interface FileFinding extends ScanFinding {
  /** Relative to the snapshots directory. */
  file: string;
}

export async function scanFiles(
  files: ReadonlyArray<string> = scannedFiles(),
): Promise<FileFinding[]> {
  const findings: FileFinding[] = [];
  for (const file of files) {
    const text = await Bun.file(file).text();
    for (const finding of scanText(text)) {
      findings.push({ file: relative(SNAPSHOTS, file), ...finding });
    }
  }
  return findings;
}

export function renderFinding(finding: FileFinding): string {
  return `${finding.file}:${finding.line}:${finding.column} ${finding.pattern} (${finding.length} characters)`;
}

if (import.meta.main) {
  const files = scannedFiles();
  const findings = await scanFiles(files);
  for (const finding of findings) console.error(renderFinding(finding));
  console.log(`${files.length} files scanned, ${findings.length} findings.`);
  process.exit(findings.length === 0 ? 0 : 1);
}
