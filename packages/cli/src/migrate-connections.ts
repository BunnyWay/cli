/**
 * The import credentials the v0.x CLI saved, for `bunny migrate` to save as
 * connections. That CLI keeps them apart from its config file, in
 * `$XDG_CONFIG_HOME/bunnynet/stream-import-credentials.json` (else under
 * `~/.config`), by profile, then source, then environment variable:
 *
 *   { "default": { "vimeo": { "VIMEO_ACCESS_TOKEN": "…" } } }
 *
 * Each is saved by the action behind `bunny stream import connect`, with its
 * checks, as `source:default`. One already saved is never replaced, the old
 * file is only read, and nothing here prints a value.
 */
import { businessObjects, formatRef, Vault } from "@bunny.net/domain";
import { Effect, FileSystem, Option, Path, Schema } from "effect";
import { withLocalEffects } from "./api.ts";
import { optionalEnv, selectedProfile } from "./config-file.ts";
import { decodeInput } from "./objects.ts";

const NAME = "default";

const Saved = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String))),
);

const connect = businessObjects
  .find((object) => object.path.join(" ") === "stream import")
  ?.actions.find((action) => action.name === "connect");

/** The old file's contents. Missing or unreadable is none, as in the v0.x CLI. */
const readSaved = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = (yield* optionalEnv("HOME")) ?? (yield* optionalEnv("USERPROFILE"));
  const base = (yield* optionalEnv("XDG_CONFIG_HOME")) ?? (home ? path.join(home, ".config") : undefined);
  if (!base) return {};
  return yield* fs.readFileString(path.join(base, "bunnynet", "stream-import-credentials.json")).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Saved)),
    Effect.orElseSucceed(() => ({})),
  );
});

/** What this run's profile has to save (`save` does it), and what stays behind and why. */
export const legacyConnections = Effect.gen(function* () {
  const ready: Array<{ readonly connection: string; readonly input: unknown }> = [];
  const notes: string[] = [];
  const profiles: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>> =
    yield* readSaved;
  const { profile } = yield* selectedProfile;
  const sources = Object.entries(profiles[profile] ?? {});
  if (connect && sources.length > 0) {
    const taken = yield* withLocalEffects(Effect.flatMap(Vault, (vault) => vault.list()));
    for (const [source, values] of sources) {
      const connection = formatRef({ source, name: NAME });
      if (taken.some((each) => formatRef(each) === connection)) {
        notes.push(`${connection} is saved already, so the v0.x CLI's ${source} credentials are left where they are`);
        continue;
      }
      const given: Record<string, unknown> = { source, name: NAME };
      const used = new Set<string>();
      for (const field of connect.fields) {
        const variable = field.env?.find((name) => values[name]);
        if (!variable) continue;
        given[field.key] = values[variable];
        used.add(variable);
      }
      const input = yield* decodeInput(connect, given).pipe(Effect.option);
      if (Option.isNone(input)) {
        notes.push(
          `The v0.x CLI's ${source} credentials aren't complete: save them with \`bunny stream import connect ${source}\``,
        );
        continue;
      }
      const left = Object.keys(values).filter((name) => !used.has(name));
      if (left.length > 0) notes.push(`${connection} doesn't hold ${left.join(", ")}: set it for each import instead`);
      ready.push({ connection, input: input.value });
    }
  }
  const others = Object.keys(profiles).filter(
    (name) => name !== profile && Object.keys(profiles[name] ?? {}).length > 0,
  );
  for (const name of others) {
    notes.push(`Profile ${name} has import credentials too: \`bunny migrate --profile ${name}\` saves them`);
  }

  return {
    connections: ready.map((each) => each.connection),
    notes,
    save: Effect.forEach(
      ready,
      ({ input }) => withLocalEffects((connect as NonNullable<typeof connect>).run(undefined, input)),
      {
        discard: true,
      },
    ),
  };
});
