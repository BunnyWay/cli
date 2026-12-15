import { Effect } from "effect";
import type { Spec, Specs } from "@/core/cli-spec/spec.ts";
import type { NativeCommand } from "@/core/effect/define-effect-command.ts";
import { CommandLineRejected } from "@/root/failures.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";

/** One sighting of a watched flag: where its words are, and what it was given (`false` for `--no-name`). */
interface Sighting {
  readonly key: string;
  readonly at: ReadonlyArray<number>;
  readonly value: string | false;
}

const flagWord = (token: string) =>
  token.startsWith("-") && token !== "-" && !/^-\d/.test(token);

/** Every sighting of the watched flags in `args`, up to `--`. */
const sightings = (
  args: ReadonlyArray<string>,
  watched: ReadonlyArray<readonly [string, Spec<unknown>]>,
): ReadonlyArray<Sighting> => {
  const found: Sighting[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? "";
    if (token === "--") break;
    if (!flagWord(token)) continue;
    const [name = "", inline] = token.replace(/^--?/, "").split(/=(.*)/s) as [
      string,
      string | undefined,
    ];
    for (const [key, spec] of watched) {
      if (name.startsWith("no-") && spec.names.includes(name.slice(3))) {
        found.push({ key, at: [i], value: false });
        break;
      }
      if (!spec.names.includes(name)) continue;
      if (inline !== undefined) found.push({ key, at: [i], value: inline });
      else if (i + 1 < args.length) {
        found.push({ key, at: [i, i + 1], value: args[i + 1] ?? "" });
        i++;
      }
      break;
    }
  }
  return found;
};

/**
 * A leaf whose `watched` text and number flags keep the shapes the family's
 * commands read: negated (`--no-domain`) they arrive as `false`, given more
 * than once as a list. Given once they go to the shared parser as usual.
 */
export const scriptLeaf = <A>(
  command: NativeCommand<A>,
  specs: Partial<Specs> = {},
  watched: ReadonlyArray<string> = [],
): NativeLeaf => {
  const leaf = toLeaf(command, specs);
  if (watched.length === 0) return leaf;
  const flags = specs.flags ?? {};
  const all = { ...specs.positionals, ...flags };
  const watchedSpecs = watched.flatMap((key) => {
    const spec = all[key];
    return spec ? [[key, spec] as const] : [];
  });
  return {
    ...leaf,
    run: (path, args, globals) =>
      Effect.suspend(() => {
        const seen = sightings(args, watchedSpecs);
        const taken = new Set<number>();
        const values: Record<string, unknown> = {};
        for (const [key, spec] of watchedSpecs) {
          const mine = seen.filter((sighting) => sighting.key === key);
          // A positional the parser takes no flag for is always read here.
          const asFlag = key in flags;
          if (
            mine.length === 0 ||
            (asFlag && mine.length === 1 && mine[0]?.value !== false)
          )
            continue;
          const read: Array<string | number | false> = [];
          for (const sighting of mine) {
            for (const index of sighting.at) taken.add(index);
            if (sighting.value === false || spec.type !== "number") {
              read.push(sighting.value);
              continue;
            }
            const number = Number(sighting.value);
            if (sighting.value.trim() === "" || !Number.isFinite(number)) {
              return Effect.fail(
                new CommandLineRejected({
                  command: [path, command.command.split(" ")[0]]
                    .filter(Boolean)
                    .join(" "),
                  message: `Invalid value for --${spec.names[0]}: expected a number.`,
                }),
              );
            }
            read.push(number);
          }
          values[key] = read.length === 1 ? read[0] : read;
        }
        if (taken.size === 0) return leaf.run(path, args, globals);
        return toLeaf<A>(
          { ...command, run: (given) => command.run({ ...given, ...values }) },
          specs,
        ).run(
          path,
          args.filter((_, index) => !taken.has(index)),
          globals,
        );
      }),
  };
};
