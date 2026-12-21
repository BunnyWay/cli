/**
 * Create and update, as bunny.jsonc's deploy sends them: the script, then its
 * variables, secrets, assets and code. Assets go before the code is
 * published, as the released CLI does, so the live code never answers for
 * files that aren't there yet. `bunny deploy` asked before anything ran (or
 * was given --force), so what a deploy with assets asks about goes ahead.
 */
import { read, run } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type { ScriptsCreateInput, ScriptsUpdateInput } from "../../generated/inputs.ts";
import { Incomplete, InvalidObject, stoppedAt } from "../../kernel/errors.ts";
import { idFrom, ScriptId } from "../../kernel/ids.ts";
import { deployedScriptFromResources, SCRIPT_TYPES } from "../mapping/script.ts";
import { type DeployedAssets, textOf } from "../model/script.ts";
import { deployAssets } from "./assets.ts";
import { publishCode, uploadCode } from "./code.ts";
import { readDeployedScript, readScript } from "./script.ts";
import { OBJECT } from "./shared.ts";

/** What `create` and `update` set besides the script itself, in the order they're sent. */
interface Configuration {
  readonly code?: string;
  readonly variables?: Readonly<Record<string, string>>;
  readonly secrets?: Readonly<Record<string, string>>;
}

const configuration = (
  input: Pick<ScriptsUpdateInput, "variables" | "secrets">,
  code: string | undefined,
): Configuration => ({
  ...(input.variables ? { variables: input.variables } : {}),
  ...(input.secrets ? { secrets: input.secrets } : {}),
  ...(code !== undefined ? { code } : {}),
});

/** The assets a deploy syncs, as bunny.jsonc gives them. */
interface Assets {
  readonly assets?: ScriptsUpdateInput["assets"];
  readonly assetsBinding?: string;
}

/** Sync the assets, if any, for a script on its pull zone; what bunny.jsonc said, with what was done. */
const syncAssets = (
  script: { readonly id: number; readonly name: string; readonly pullZone?: number },
  input: Assets,
) =>
  Effect.gen(function* () {
    if (!input.assets) return undefined;
    const synced = yield* deployAssets(script, {
      directory: input.assets,
      ...(input.assetsBinding !== undefined ? { binding: input.assetsBinding } : {}),
      force: true,
    });
    if (synced && synced.notRemoved.length > 0) {
      return yield* new Incomplete({
        step: `Removing old assets from ${synced.storageZone.name}`,
        reason: `${synced.notRemoved.length} stored files couldn't be removed: ${synced.notRemoved.join(", ")}`,
        completed: { assets: "synced" },
      });
    }
    return {
      directory: input.assets.path,
      ...(input.assetsBinding !== undefined ? { binding: input.assetsBinding } : {}),
      ...(synced ? { synced } : {}),
    };
  });

/** Set each variable, then each secret, then (after `before`, the assets) publish the code if there's new code. */
const configure = <E = never, R = never>(
  id: ScriptId,
  { code, variables = {}, secrets = {} }: Configuration,
  before: Effect.Effect<unknown, E, R> = Effect.void as Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    for (const [name, value] of Object.entries(variables)) {
      yield* run("scripts.variables.set", {
        params: { id },
        body: { Name: name, DefaultValue: value, Required: false },
      });
    }
    for (const [name, value] of Object.entries(secrets)) {
      yield* run("scripts.secrets.set", { params: { id }, body: { Name: name, Secret: value } });
    }
    yield* before;
    if (code !== undefined) yield* publishCode(id, "bunny deploy");
  });

/** The step that syncs a new script's assets, given the script: deploy's, never `scripts init`'s. */
type AssetsStep<E extends { readonly _tag: string; readonly message: string }, R> = (script: {
  readonly id: number;
  readonly name: string;
  readonly pullZone?: number;
}) => Effect.Effect<DeployedAssets | undefined, E, R>;

/**
 * Make a script with its code, then set its variables and secrets, sync
 * its assets (with `assetsStep`) and publish. A failure once the script
 * exists is `Incomplete`, with its id. Built from what the create answered
 * and what was set, without reading it back.
 */
const makeScript = <E extends { readonly _tag: string; readonly message: string } = never, R = never>(
  input: ScriptsCreateInput,
  assetsStep?: AssetsStep<E, R>,
) =>
  Effect.gen(function* () {
    const code = input.code ? textOf(input.code) : undefined;
    // A DNS script answers DNS queries, so it has no pull zone; every other kind gets one unless told not to.
    const pullZone = input.pullZone ?? input.type !== "dns";
    const script = yield* read("scripts.create", {
      params: {},
      body: {
        Name: input.name,
        ScriptType: SCRIPT_TYPES[input.type],
        CreateLinkedPullZone: pullZone,
        ...(code !== undefined ? { Code: code } : {}),
      },
    });
    const id = Option.getOrUndefined(idFrom(ScriptId, script.Id));
    if (id === undefined) {
      return yield* new InvalidObject({
        object: OBJECT,
        id: script.Id,
        issue: "the API didn't say the new script's id",
      });
    }
    const pullZoneId = script.LinkedPullZones?.[0]?.Id;
    let assets: DeployedAssets | undefined;
    const sync = assetsStep
      ? Effect.map(
          assetsStep({
            id,
            name: script.Name ?? input.name,
            ...(pullZoneId !== undefined ? { pullZone: pullZoneId } : {}),
          }),
          (synced) => {
            assets = synced;
          },
        )
      : Effect.void;
    yield* configure(id, configuration(input, code), sync).pipe(
      // A step part-way says what it did; anything else is the script's configuration that stopped.
      Effect.mapError((error) =>
        error instanceof Incomplete
          ? new Incomplete({
              step: error.step,
              reason: error.reason,
              completed: { script: { id, name: script.Name }, ...error.completed },
              made: id,
            })
          : stoppedAt("Configuring the script", { script: { id, name: script.Name } }, id)(error),
      ),
    );

    const deployed = yield* deployedScriptFromResources(
      id,
      {
        script: {
          ...script,
          EdgeScriptVariables: Object.entries(input.variables ?? {}).map(([Name, DefaultValue]) => ({
            Name,
            DefaultValue,
          })),
        },
        code: { Code: code ?? "" },
        secrets: { Secrets: Object.keys(input.secrets ?? {}).map((Name) => ({ Name })) },
      },
      pullZone,
    );
    return assets ? { ...deployed, assets } : deployed;
  });

/** Make a script, as `scripts init --create` does: with no assets. */
export const createScript = (input: ScriptsCreateInput) => makeScript(input);

/** Make a script as bunny.jsonc's deploy does: with its assets synced before the code is published. */
export const createDeployedScript = (input: ScriptsCreateInput) =>
  makeScript(input, (script) => syncAssets(script, input));

/** Change the type, the code (publishing it), variables and secrets, then read the script back. */
export const updateScript = (id: ScriptId, input: ScriptsUpdateInput) =>
  Effect.gen(function* () {
    const code = input.code ? textOf(input.code) : undefined;
    if (input.type !== undefined) {
      yield* run("scripts.update", { params: { id }, body: { ScriptType: SCRIPT_TYPES[input.type] } });
    }
    // The assets first: nothing of the code is sent when they fail.
    const script = input.assets ? yield* readScript(id) : undefined;
    const assets = script
      ? yield* syncAssets({ id, name: script.name, pullZone: Option.getOrUndefined(script.pullZone) }, input)
      : undefined;
    if (code !== undefined) yield* uploadCode(id, code);
    yield* configure(id, configuration(input, code));

    const deployed = yield* readDeployedScript(id);
    return assets ? { ...deployed, assets } : deployed;
  });
