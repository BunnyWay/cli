/**
 * How the generator names things people type: commands, MCP tools and flags,
 * and the gate that keeps every command named on purpose. Pure functions, so
 * `naming.test.ts` checks them without loading a spec.
 *
 * Owned by the CLI team.
 */

export const lowerFirst = (value: string) => value.charAt(0).toLowerCase() + value.slice(1);
export const upperFirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** `Pull Zone` → `pull-zone`, `getLimitsV3` → `get-limits-v3`. For tags and summaries. */
export const kebab = (value: string) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();

/**
 * Words the spec writes in mixed case that are one word on the command line.
 * Without them `WebP` would be `web-p` and `DDos` `d-dos`.
 */
const COMPOUNDS = ["JavaScript", "WebSockets", "WebSocket", "WebP", "GitHub", "DDoS", "DDos", "IPv4", "IPv6"];

/**
 * A field's flag. Acronyms stay whole and split from the next word
 * (`AWSSigningEnabled` → `aws-signing-enabled`, `ConnectionLimitPerIPCount` →
 * `connection-limit-per-ip-count`), digits stay with what they qualify
 * (`EnableTLS1_1` → `enable-tls1-1`, `EnableMP4Fallback` → `enable-mp4-fallback`,
 * `OriginRetry5XXResponses` → `origin-retry-5xx-responses`), numbers of two
 * digits or more are words (`Rewrite404To200` → `rewrite-404-to-200`,
 * `Bitrate1080p` → `bitrate-1080p`), and the words in
 * `COMPOUNDS` stay one word.
 */
export const flagName = (name: string) => {
  let value = name;
  for (const word of COMPOUNDS) {
    value = value.replace(new RegExp(`${word}(?![a-z])`, "g"), `-${word.toLowerCase()}-`);
  }

  return (
    value
      // A number that starts an acronym: Retry5XX → Retry-5XX (but Mp4Files stays Mp4).
      .replace(/([a-z])(\d+[A-Z])(?![a-z])/g, "$1-$2")
      // A number of two digits or more is a word of its own: Rewrite404To200, Bitrate1080p.
      .replace(/([a-z])(\d{2,})/g, "$1-$2")
      // The end of an acronym: AWSSigning → AWS-Signing.
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
      .replace(/([a-z])([A-Z])/g, "$1-$2")
      // A word after a number: MP4Fallback → MP4-Fallback.
      .replace(/(\d)([A-Z][a-z])/g, "$1-$2")
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase()
  );
};

/**
 * Negative words and their opposites. A boolean flag that starts with one is
 * turned off by its opposite instead of a stacked `--no-`: `--disable-cookies`
 * and `--enable-cookies`, not `--no-disable-cookies`.
 */
const OPPOSITES: Readonly<Record<string, string>> = {
  disable: "enable",
  disabled: "enabled",
  block: "allow",
  deny: "allow",
  hide: "show",
  exclude: "include",
};

/**
 * The flag that sends `false` for a boolean flag, when the default `--no-<flag>`
 * would stack two negatives: `disable-cookies` → `enable-cookies`. Undefined
 * for every other flag, which keeps `--no-<flag>`. `taken` holds the
 * command's other flags: an opposite that is already one of them keeps `--no-`.
 */
export const negationOf = (flag: string, taken: ReadonlySet<string> = new Set()) => {
  const [first, ...rest] = flag.split("-");
  const opposite = first ? OPPOSITES[first] : undefined;
  if (!opposite) return undefined;
  const negation = [opposite, ...rest].join("-");

  return taken.has(negation) ? undefined : negation;
};

/** Matches `N = Name` (or `N=Name`) for one of the enum's values. */
const valueListing = (values: ReadonlyArray<number | string>) =>
  new RegExp(`(?<![\\w.])(?:${values.map((value) => String(value)).join("|")})\\s*=\\s*(?=\\S)`, "g");

/**
 * An integer enum field's description without the value table the spec
 * repeats (`0 = Cache\n1 = Load Balancer`, or an HTML `<details>` table):
 * the names are listed from `enumNames` instead. Prose around the table
 * stays; a listing inside a sentence (`policy: 0=IPv4Only, 1=DualStack`)
 * loses its numbers. Undefined when nothing but the table is left.
 */
export const enumDescription = (text: string | undefined, values: ReadonlyArray<number | string> = []) => {
  if (!text) return undefined;
  let out = text
    .replace(/<details>[\s\S]*?<\/details>/g, "")
    .split("\n")
    .filter((line) => !/^\s*-?\s*\d+\s*=\s*\S/.test(line))
    .join("\n");
  if (values.length > 0) {
    const inline = valueListing(values);
    if ((out.match(inline) ?? []).length >= 2) out = out.replace(inline, "");
  }
  out = out.replace(/\n{2,}/g, "\n").trim();

  return out || undefined;
};

/**
 * A command's words: the overlay's, else derived from the tag's group and the
 * summary. `named` says which, for the naming gate.
 */
export const commandPath = (
  operation: { readonly operationId: string; readonly summary?: string },
  group: string,
  override: string | undefined,
): { readonly path: ReadonlyArray<string>; readonly named: boolean } => {
  if (override) return { path: override.split(" "), named: true };
  const name = operation.summary ?? operation.operationId.split("_").at(-1) ?? operation.operationId;

  return { path: [group, kebab(name)], named: false };
};

/** An operation whose command name was derived from its summary. */
export interface Derived {
  readonly operationId: string;
  readonly tag: string;
  readonly path: ReadonlyArray<string>;
  /** The overlay file that owns the operation's tag, if any does. */
  readonly owner?: string;
}

/**
 * The naming gate. Every exposed operation is named in its product's overlay
 * (`commands`), because a name derived from a summary changes whenever the
 * summary does and reads like one ("trigger-a-background-scan-for-..."). An
 * operation a team hasn't named yet goes in its file's `unnamed` list, so the
 * debt is visible; an entry there that has since been named is stale.
 *
 * `allowlist` maps each `unnamed` entry to the file that lists it.
 */
export const namingProblems = (
  derived: ReadonlyArray<Derived>,
  allowlist: ReadonlyMap<string, string>,
  named: ReadonlySet<string>,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  for (const each of derived) {
    const listedIn = allowlist.get(each.operationId);
    if (listedIn) {
      if (each.owner && listedIn !== each.owner) {
        problems.push(
          `${listedIn} lists ${each.operationId} in unnamed, but its tag "${each.tag}" belongs to ${each.owner}: move it there`,
        );
      }
      continue;
    }
    const file = each.owner ? `generator/overlay/${each.owner}` : "the overlay file that owns its tag";
    problems.push(
      `${each.operationId} (tag "${each.tag}") has no command name, so it would be "bunny ${each.path.join(" ")}" ` +
        `from its summary. Name it in ${file}: commands: { ${each.operationId}: "<group> <resource> <verb>" }` +
        `${each.owner ? "" : ` (and add a groups entry for "${each.tag}")`}, ` +
        `or list it in that file's unnamed while you decide.`,
    );
  }
  for (const [operationId, file] of allowlist) {
    if (named.has(operationId)) {
      problems.push(`${file} lists ${operationId} in unnamed, but it is named in commands: remove it from unnamed`);
    }
  }

  return problems;
};
