import type { Spec, Specs } from "./spec.ts";

/** Why a command line was refused: flags nobody takes, or a sentence about a value. */
export type ParseFailure =
  | {
      readonly kind: "unknown";
      readonly flags: ReadonlyArray<string>;
      readonly known: ReadonlyArray<string>;
    }
  | { readonly kind: "rejected"; readonly message: string };

export type Parsed =
  | { readonly ok: true; readonly values: Record<string, unknown> }
  | ({ readonly ok: false } & ParseFailure);

/** Flags the root reads itself; a leaf's parser skips them and the value after a valued one. */
const GLOBAL_VALUED = new Set(["profile", "p", "output", "o", "api-key"]);
const GLOBAL_SWITCHES = new Set(["verbose", "v", "help", "h", "version", "V"]);

const typed = (spec: Spec<unknown>, raw: string, label: string): unknown => {
  if (spec.type === "number") {
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(value))
      throw `Invalid value for ${label}: expected a number.`;
    return value;
  }
  if (spec.choices && !spec.choices.includes(raw)) {
    throw `Invalid value for ${label}: "${raw}". Choose from: ${spec.choices.join(", ")}.`;
  }
  return raw;
};

/** Parse the words after a command's path against its specs: `--name value`, `--name=value`, `-n value`, `--no-name`, `--`. */
export const parseArgs = (
  args: ReadonlyArray<string>,
  specs: Specs,
): Parsed => {
  const byName = new Map<string, [string, Spec<unknown>]>();
  // A positional may also be given as a flag (`--name x`, `--no-name`), as yargs allowed.
  for (const [key, spec] of [
    ...Object.entries(specs.positionals),
    ...Object.entries(specs.flags),
  ]) {
    for (const name of spec.names) byName.set(name, [key, spec]);
  }
  const values: Record<string, unknown> = {};
  const words: string[] = [];
  const unknown: string[] = [];
  const set = (key: string, spec: Spec<unknown>, value: unknown) => {
    if (!spec.array) {
      // Given twice, a single-valued flag holds both, as yargs did; the command decides what that means.
      const before = values[key];
      values[key] =
        before === undefined
          ? value
          : [...(Array.isArray(before) ? before : [before]), value];
    } else {
      const parts =
        typeof value === "string" && !spec.whole
          ? value.split(",").filter(Boolean)
          : [value];
      values[key] = [
        ...((values[key] as unknown[] | undefined) ?? []),
        ...parts,
      ];
    }
  };
  try {
    for (let i = 0; i < args.length; i++) {
      const token = args[i] ?? "";
      if (token === "--") {
        values["--"] = args.slice(i + 1);
        break;
      }
      if (!token.startsWith("-") || token === "-" || /^-\d/.test(token)) {
        words.push(token);
        continue;
      }
      const [flag = "", inline] = token.replace(/^--?/, "").split(/=(.*)/s) as [
        string,
        string | undefined,
      ];
      if (GLOBAL_SWITCHES.has(flag)) continue;
      if (GLOBAL_VALUED.has(flag)) {
        if (inline === undefined) i++;
        continue;
      }
      const negated = flag.startsWith("no-")
        ? byName.get(flag.slice(3))
        : undefined;
      if (negated && !byName.has(flag)) {
        values[negated[0]] = false;
        continue;
      }
      const entry = byName.get(flag);
      if (!entry) {
        unknown.push(flag);
        continue;
      }
      const [key, spec] = entry;
      if (spec.type === "boolean") {
        values[key] =
          inline === undefined ? true : !["false", "0", "no"].includes(inline);
        continue;
      }
      const next = args[i + 1];
      const bare =
        inline === undefined &&
        spec.bare !== undefined &&
        (next === undefined || (next.startsWith("-") && next !== "-"));
      const raw = bare ? spec.bare : (inline ?? args[++i]);
      if (raw === undefined) throw `Not enough arguments following: ${flag}`;
      set(key, spec, typed(spec, raw, `--${spec.names[0]}`));
    }
    if (unknown.length > 0) {
      const known = Object.values(specs.flags).flatMap((spec) => {
        const long =
          spec.names.find((name) => name.length > 1) ?? spec.names[0] ?? "";
        return [long, `no-${long}`];
      });
      return { ok: false, kind: "unknown", flags: unknown, known };
    }
    const positionals = Object.entries(specs.positionals);
    positionals.forEach(([key, spec], index) => {
      if (spec.array && index === positionals.length - 1) {
        const rest = words.splice(0);
        if (rest.length > 0)
          values[key] = rest.map((word) =>
            typed(spec, word, spec.names[0] ?? key),
          );
        return;
      }
      const word = words.shift();
      if (word !== undefined)
        set(key, spec, typed(spec, word, spec.names[0] ?? key));
    });
    if (words.length > 0)
      throw `Unknown argument${words.length > 1 ? "s" : ""}: ${words.join(", ")}`;
    const missing = [...positionals, ...Object.entries(specs.flags)]
      .filter(([key, spec]) => spec.required && values[key] === undefined)
      .map(([, spec]) => spec.names[0]);
    if (missing.length > 0)
      throw `Missing required argument${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`;
    for (const [key, spec] of [
      ...positionals,
      ...Object.entries(specs.flags),
    ]) {
      if (values[key] === undefined && spec.default !== undefined)
        values[key] = spec.default;
    }
    return { ok: true, values };
  } catch (message) {
    if (typeof message !== "string") throw message;
    return { ok: false, kind: "rejected", message };
  }
};
