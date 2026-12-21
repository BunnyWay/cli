/** Code: what `scripts deploy` and `bunny deploy` (create, update) both send. */
import { run } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type { ScriptsDeployInput } from "../../generated/inputs.ts";
import { Incomplete, stoppedAt } from "../../kernel/errors.ts";
import type { ScriptId } from "../../kernel/ids.ts";
import { type CodeDeploy, primaryAddress, textOf } from "../model/script.ts";
import { deployAssets } from "./assets.ts";
import { readScript } from "./script.ts";
import { OBJECT } from "./shared.ts";

/** Upload code. It isn't live until it's published. */
export const uploadCode = (id: ScriptId, code: string) =>
  run("scripts.code.set", { params: { id }, body: { Code: code } });

/** Publish the code uploaded last as the live release. */
export const publishCode = (id: ScriptId, note: string) =>
  run("scripts.publish", { params: { id }, body: { Note: note } });

/**
 * Deploy a file as a script's code, as the released CLI's `scripts deploy`
 * does: read the script (a wrong id fails before anything is sent), sync its
 * assets when it has some (not with `--no-publish`), upload, then publish
 * unless asked not to. Nothing of the code is sent when the assets fail. A
 * publish that fails leaves the code uploaded, and says so. Stored files that
 * couldn't be removed fail the deploy once everything else is done.
 */
export const deployCode = (id: ScriptId, input: ScriptsDeployInput) =>
  Effect.gen(function* () {
    const script = yield* readScript(id);
    const code = textOf(input.code);
    const assets =
      input.assets && input.publish
        ? yield* deployAssets(
            { id, name: script.name, pullZone: Option.getOrUndefined(script.pullZone) },
            {
              directory: input.assets,
              ...(input.assetsBinding !== undefined ? { binding: input.assetsBinding } : {}),
              force: input.force,
            },
          )
        : undefined;
    yield* uploadCode(id, code);
    if (input.publish) {
      yield* publishCode(id, input.note ?? "bunny scripts deploy").pipe(
        Effect.mapError(stoppedAt("Publishing", { code: `uploaded to ${OBJECT} ${id}, not live` })),
      );
    }
    const url = primaryAddress(script);
    const deployed: CodeDeploy = {
      id,
      name: script.name,
      bytes: new TextEncoder().encode(code).byteLength,
      published: input.publish,
      ...(url ? { url } : {}),
      ...(assets ? { assets } : {}),
    };
    if (assets && assets.notRemoved.length > 0) {
      return yield* new Incomplete({
        step: `Removing old assets from ${assets.storageZone.name}`,
        reason: `${assets.notRemoved.length} stored files couldn't be removed: ${assets.notRemoved.join(", ")}`,
        completed: { assets: "synced", code: input.publish ? "published" : "uploaded" },
      });
    }

    return deployed;
  });
