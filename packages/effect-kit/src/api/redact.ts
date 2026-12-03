/**
 * Redaction for everything the kit lets a host print: traced bodies, the
 * excerpt of a garbled answer, a rendered cause.
 *
 * This is a second implementation of `redactSecrets` in
 * `packages/openapi-client/src/middleware.ts`, which the kit cannot import.
 * `core/effect/redact.parity.test.ts` in the CLI runs the same inputs
 * through both while both exist, and names where they differ. The kit is
 * stricter on purpose: certificate material, PEM blocks, a secret-named
 * property whose value is not a string, `Name: value` text, and URLs of any
 * scheme.
 */

export const REDACTED = "[redacted]";

/** Property names whose values are secrets, whatever their kind. */
const SECRET_NAME =
  /^(.*key|.*password|.*secret|.*token|.*credentials?|.*authorization.*|.*cookie|.*certificate.*)$/i;

// Any scheme: a database URL carries its token in the query as an https one does.
// The lookbehind lets a match start only where a scheme can: without it, a long run of letters is rescanned from each of its characters.
const URL_SCHEME = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\//i;
const PEM_BLOCK =
  /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const MAX_DEPTH = 8;

// What says of what sort a secret is, and holds none: `CertificateKeyType`, `CertificateProvisionType`, `token_type`.
const DESCRIBES_A_SECRET = /type$/i;

/** Whether a property of this name holds a secret. A name that only says of what sort a secret is does not. */
export const isSecretName = (name: string): boolean =>
  SECRET_NAME.test(name) && !DESCRIBES_A_SECRET.test(name);

/** Property names a host withholds besides the secret-named ones, as a set to look names up in whatever their case. */
export const withheldNames = (
  names: ReadonlyArray<string> = [],
): ReadonlySet<string> => new Set(names.map((name) => name.toLowerCase()));

const NOTHING_MORE: ReadonlySet<string> = new Set();

/** Whether the value under this name is left out: a secret's name, or one the host withholds. */
const isLeftOut = (name: string, withheld: ReadonlySet<string>): boolean =>
  isSecretName(name) || withheld.has(name.toLowerCase());

// A URL's query string is where pre-signed credentials live, so it goes wholesale, as does any userinfo.
const redactUrl = (token: string): string => {
  const scheme = token.search(URL_SCHEME);
  if (scheme === -1) return token;
  const host = token.indexOf("//", scheme) + 2;
  let end = host;
  while (end < token.length && !"/?#".includes(token.charAt(end))) end++;
  const at = token.lastIndexOf("@", end - 1);
  const authority =
    at >= host ? `${REDACTED}${token.slice(at, end)}` : token.slice(host, end);
  let rest = token.slice(end);
  const query = rest.indexOf("?");
  const hash = rest.indexOf("#");
  if (query !== -1 && (hash === -1 || query < hash)) {
    rest = `${rest.slice(0, query)}?${REDACTED}${hash === -1 ? "" : rest.slice(hash)}`;
  }
  return `${token.slice(0, host)}${authority}${rest}`;
};

const JSON_PROPERTY_NAME = /"([^"\\]+)"\s*:\s*/g;
const JSON_STRING = /^"(?:[^"\\]|\\.)*("|$)/;
const JSON_SCALAR = /^[^,}\]\s]*/;

/**
 * JSON text with the value of every secret-named property replaced, without
 * parsing it: a body cut short is still text. A string or a scalar is
 * replaced where it stands. A list or an object cannot be delimited in text
 * that may be truncated, so everything from there on goes.
 */
const redactJsonText = (
  text: string,
  withheld: ReadonlySet<string>,
): string => {
  let out = "";
  let from = 0;
  for (const match of text.matchAll(JSON_PROPERTY_NAME)) {
    const start = match.index + match[0].length;
    if (start < from || !isLeftOut(match[1] ?? "", withheld)) continue;
    const rest = text.slice(start);
    if (rest.startsWith("[") || rest.startsWith("{")) {
      return `${out}${text.slice(from, start)}"${REDACTED}"`;
    }
    const value = rest.match(JSON_STRING) ?? rest.match(JSON_SCALAR);
    const length = value?.[0].length ?? 0;
    if (/^(null|true|false)?$/.test(rest.slice(0, length))) continue;
    out += `${text.slice(from, start)}"${REDACTED}"`;
    from = start + length;
  }
  return out + text.slice(from);
};

// `Name: value` and `Name=value` as headers, logs and messages write them, up to the end of the line or a separator.
// The lookbehind is there for the same reason as the URL scheme's: a name starts only at the start of a word.
const ASSIGNMENT =
  /(?<![\w.-])([A-Za-z_][\w.-]*)([ \t]*[:=][ \t]*)([^\s,;&"'][^,;&\n"']*)/g;

/** Each assignment as a whole, its value running to the end of the line or a separator. */
const redactAssignments = (text: string): string =>
  text.replace(ASSIGNMENT, (whole, name: string, separator: string) =>
    isSecretName(name) ? `${name}${separator}${REDACTED}` : whole,
  );

const ASSIGNED_NAME =
  /(?<![\w.-])([A-Za-z_][\w.-]*)[ \t]*[:=][ \t]*(?=[^\s,;&"'])/g;
const ASSIGNED_VALUE = /[^,;&\n"']*/y;

/**
 * The assignments the pass above cannot see: one inside the value of
 * another (`Error: AccessKey=…`, `status=500 token=…`), since a value runs
 * to the end of its line. Names are found one after the other and a value
 * is read only under a secret's name, so the work stays linear, with no
 * recursion.
 */
const redactNestedAssignments = (text: string): string => {
  let out = "";
  let from = 0;
  ASSIGNED_NAME.lastIndex = 0;
  for (
    let match = ASSIGNED_NAME.exec(text);
    match !== null;
    match = ASSIGNED_NAME.exec(text)
  ) {
    if (!isSecretName(match[1] ?? "")) continue;
    const start = match.index + match[0].length;
    ASSIGNED_VALUE.lastIndex = start;
    const end = start + (ASSIGNED_VALUE.exec(text)?.[0].length ?? 0);
    out += `${text.slice(from, start)}${REDACTED}`;
    from = end;
    ASSIGNED_NAME.lastIndex = end;
  }
  return out + text.slice(from);
};

/**
 * A string with what can be recognised as a secret without parsing it: PEM
 * blocks, the value of a secret-named property in JSON text or in a
 * `Name: value` line, and the query string and userinfo of every URL.
 *
 * It is a best effort, not a guarantee: a secret under a name that does not
 * say so, or quoted inside another string, passes. What must not leak is
 * kept out of text in the first place (see `describeCause`).
 */
export const redactText = (
  text: string,
  withheld: ReadonlySet<string> = NOTHING_MORE,
): string =>
  // In this order: whole assignments first, so a secret-named one inside a URL takes its value with it even when
  // that value lies past the URL; then URLs; then the assignments nested in a value, which would otherwise take
  // the rest of the line after a secret-named query parameter.
  //
  // What a host withholds is looked for in JSON text only. A withheld name is an ordinary word (`Code`), and as an
  // assignment in plain text it is what a proxy's page or a log line says (`Error code: 502`): hiding that would
  // cost the reader the one thing the text is for, and a script's source after `Code:` is not delimited anyway.
  redactNestedAssignments(
    redactAssignments(
      redactJsonText(text.replace(PEM_BLOCK, REDACTED), withheld),
    ).replace(/\S+/g, redactUrl),
  );

// Under a secret's name everything goes, whatever its kind: an API that answers a key as a list or an object has still answered a key.
const holdsSomething = (value: unknown): boolean =>
  value !== null && value !== undefined && typeof value !== "boolean";

/**
 * A copy of a parsed body with the value of every secret-named property
 * replaced. By property name, so it holds for shapes never seen before.
 *
 * `withheld` names more properties to replace, by their whole name without
 * regard to case: what a host does not want in a log though it is no
 * credential, such as a script's source code. `redactText` and `excerptOf`
 * take the same set and apply it to JSON text, cut short or not; a
 * `Name: value` line in plain text is redacted for secret names only.
 */
export const redactBody = (
  value: unknown,
  depth = 0,
  withheld: ReadonlySet<string> = NOTHING_MORE,
): unknown => {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) {
    return value.map((entry) => redactBody(entry, depth + 1, withheld));
  }
  if (typeof value === "string") return redactText(value, withheld);
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) {
    out[name] =
      isLeftOut(name, withheld) && holdsSomething(entry)
        ? REDACTED
        : redactBody(entry, depth + 1, withheld);
  }
  return out;
};

const EXCERPT_LENGTH = 200;

/** The start of a body that should have been JSON: one line, capped, redacted. */
export const excerptOf = (
  text: string,
  withheld: ReadonlySet<string> = NOTHING_MORE,
): string => {
  const cut =
    text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text;
  // Control and format characters go too: an excerpt is printed to a terminal, and a body may hold escape sequences or text-direction marks.
  return redactText(cut, withheld)
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
};
