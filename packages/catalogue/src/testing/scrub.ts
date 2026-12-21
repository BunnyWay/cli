/**
 * Make recordings safe to commit. Runs on a whole set of cassettes at once,
 * so a name replaced in one answer is replaced the same way in every other
 * (a pull zone's name, and the hostname built from it).
 *
 * 1. Secrets: any field the catalogue marks secret or withheld, and any key
 *    that looks like one (password, token, key, secret), becomes `<scrubbed>`.
 * 2. People: emails become `user@example.com`; fields naming a person or an
 *    address become `<scrubbed>`.
 * 3. The account: names of zones, scripts, libraries and databases become
 *    stable placeholders (`pullzone-1`), custom hostnames `host-1.example.com`,
 *    DNS zones `zone-1.example`, IPv4 addresses `192.0.2.1`, account and user
 *    ids the zero UUID. Replacement is textual, so hostnames and URLs that
 *    contain a name change with it.
 * 4. `extraSecrets`: any value the caller knows is secret (the API key) is
 *    replaced wherever it appears, as a last line of defence.
 */
import { Catalogue } from "../catalogue.ts";
import type { Cassette } from "./cassette.ts";

export const SCRUBBED = "<scrubbed>";
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

const SECRET_KEYS = new Set([...Catalogue.secretFields, ...Catalogue.withheldFields]);
const SECRET_PATTERN = /password|secret|token|key$/i;
const PERSON_PATTERN =
  /^(author|username|user_name|fullname|firstname|lastname|phone.*|address.*|street|city|zip.*|postal.*|vatnumber|company.*|billing.*name)$/i;
const ACCOUNT_ID_PATTERN = /^(user_?id|account_?id|owner_?id|team_?id|createdby|created_by|guid)$/i;
const VALUE_PATTERN = /^(defaultvalue|value)$/i;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const IPV4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IS_IPV4 = new RegExp(`^${IPV4.source}$`);

/** Hostnames that belong to bunny.net, not the account. The name label inside them is replaced on its own. */
const PLATFORM_HOST =
  /(^|\.)(b-cdn\.net|bunny\.run|bunnycdn\.com|bunny\.net|bunnyinfra\.net|bunnydb\.net|mediadelivery\.net|bunnycdn\.ru|storage\.bunnycdn\.com)$/i;

/** Platform hostnames whose first label the account names. */
const NAMED_HOST = /(?<![A-Za-z0-9.-])([A-Za-z0-9][A-Za-z0-9-]{2,})\.(?:b-cdn\.net|bunny\.run|lite\.bunnydb\.net)/g;

/** Reference data: no account names in these. */
const REFERENCE = new Set([
  "regions.list",
  "countries.list",
  "storage.regions",
  "db.regions",
  "db.limits",
  "stream.libraries.languages",
]);

const NAME_KINDS: Readonly<Record<string, string>> = {
  PullZoneName: "pullzone",
  StorageZoneName: "storage",
  ScriptName: "script",
  LibraryName: "library",
};

const GROUP_KINDS: Readonly<Record<string, string>> = {
  pullzones: "pullzone",
  storage: "storage",
  scripts: "script",
  stream: "library",
  db: "db",
  dns: "zone",
  "load-balancers": "lb",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const walk = (value: unknown, visit: (key: string, value: unknown, parentKey: string) => void, parentKey = "") => {
  if (Array.isArray(value)) {
    for (const item of value) walk(item, visit, parentKey);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    visit(key, inner, parentKey);
    walk(inner, visit, key);
  }
};

const hostOf = (value: string) => {
  try {
    return new URL(value.includes("://") ? value : `https://${value}`).hostname;
  } catch {
    return undefined;
  }
};

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every account name in the set, mapped to its placeholder. */
const collectNames = (cassettes: ReadonlyArray<Cassette>) => {
  const names = new Map<string, string>();
  const counters = new Map<string, number>();
  const add = (real: string, kind: string, make: (n: number) => string) => {
    const key = real.toLowerCase();
    if (real.length < 3 || names.has(key)) return;
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    names.set(key, make(n));
  };
  const addHost = (value: string) => {
    const host = hostOf(value);
    if (!host || PLATFORM_HOST.test(host) || IS_IPV4.test(host) || !host.includes(".")) return;
    add(host, "host", (n) => `host-${n}.example.com`);
  };

  for (const cassette of cassettes) {
    if (REFERENCE.has(cassette.command)) continue;
    const groupKind = GROUP_KINDS[cassette.command.split(".")[0] ?? ""] ?? "name";
    walk(cassette.response.body, (key, value, parentKey) => {
      if (typeof value !== "string" || value === "") return;
      if (key === "Domain") {
        add(value, "zone", (n) => `zone-${n}.example`);
      } else if (key in NAME_KINDS) {
        const kind = NAME_KINDS[key] as string;
        add(value, kind, (n) => `${kind}-${n}`);
      } else if (key === "Name" || key === "name") {
        // Names of things inside a resource (an edge rule, a variable) aren't the account's.
        if (parentKey === "" || parentKey === "Items" || /zones?$|libraries$|scripts$|databases$/i.test(parentKey)) {
          add(value, groupKind, (n) => `${groupKind}-${n}`);
        }
      } else if (
        (key === "Value" && parentKey === "Hostnames") ||
        /hostname|originurl|originhostheader|^url$|^domain$/i.test(key)
      ) {
        addHost(value);
      }
    });
  }

  // A platform hostname's first label is often a name the account chose (`my-webhook-x1.bunny.run`).
  for (const cassette of cassettes) {
    if (REFERENCE.has(cassette.command)) continue;
    const text = JSON.stringify(cassette.response.body);
    for (const match of text.matchAll(NAMED_HOST)) {
      const label = match[1] as string;
      const known = [...names.keys()].some((name) => label.toLowerCase().includes(name));
      if (!known) add(label, "name", (n) => `name-${n}`);
    }
  }

  return names;
};

const replaceText = (text: string, replacements: ReadonlyArray<readonly [RegExp, string]>) => {
  let result = text.replace(EMAIL, "user@example.com");
  for (const [pattern, placeholder] of replacements) result = result.replace(pattern, placeholder);

  return result.replace(IPV4, "192.0.2.1");
};

const scrubValue = (
  value: unknown,
  replacements: ReadonlyArray<readonly [RegExp, string]>,
  key = "",
  parentKey = "",
): unknown => {
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, replacements, key, key));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([inner, innerValue]) => [inner, scrubValue(innerValue, replacements, inner, key)]),
    );
  }
  if (typeof value !== "string" || value === "") return value;
  if (SECRET_KEYS.has(key) || SECRET_PATTERN.test(key) || PERSON_PATTERN.test(key)) return SCRUBBED;
  if (ACCOUNT_ID_PATTERN.test(key)) return ZERO_UUID;
  // A script's variable values are the account's configuration.
  if (VALUE_PATTERN.test(key) && /variables/i.test(parentKey)) return SCRUBBED;

  return replaceText(value, replacements);
};

/** Scrub a set of cassettes. `extraSecrets` are replaced wherever they appear, whatever the key. */
export const scrubCassettes = (
  cassettes: ReadonlyArray<Cassette>,
  extraSecrets: ReadonlyArray<string> = [],
): ReadonlyArray<Cassette> => {
  const names = collectNames(cassettes);
  const replacements = [...names.entries()]
    .sort(([a], [b]) => b.length - a.length)
    .map(
      ([real, placeholder]) =>
        [new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(real)}(?![A-Za-z0-9])`, "gi"), placeholder] as const,
    );

  return cassettes.map((cassette) => {
    const scrubbed: Cassette = {
      ...cassette,
      request: {
        ...cassette.request,
        path: replaceText(cassette.request.path, replacements),
        ...(cassette.request.query
          ? {
              query: Object.fromEntries(
                Object.entries(cassette.request.query).map(([key, value]) => [key, replaceText(value, replacements)]),
              ),
            }
          : {}),
      },
      response: { ...cassette.response, body: scrubValue(cassette.response.body, replacements) },
    };
    let text = JSON.stringify(scrubbed);
    for (const secret of extraSecrets) {
      if (secret.length >= 8) text = text.split(secret).join(SCRUBBED);
    }

    return JSON.parse(text) as Cassette;
  });
};

/** Anything in a cassette that still looks like a secret: the check before a commit and in CI. */
export const leftoverSecrets = (cassette: Cassette): ReadonlyArray<string> => {
  const found: string[] = [];
  walk(cassette.response.body, (key, value) => {
    if (typeof value !== "string" || value === "" || value === SCRUBBED) return;
    if (SECRET_KEYS.has(key) || SECRET_PATTERN.test(key)) found.push(key);
  });
  const text = JSON.stringify(cassette);
  for (const email of text.match(EMAIL) ?? []) if (email !== "user@example.com") found.push(`email ${email}`);
  // UUID-shaped values under a key-like name: bunny.net API keys are UUIDs.
  walk(cassette.response.body, (key, value) => {
    if (typeof value === "string" && /(key|token|secret)$/i.test(key) && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value)) {
      found.push(`${key} (a UUID)`);
    }
  });

  return found;
};
