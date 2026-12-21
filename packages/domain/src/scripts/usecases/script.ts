/**
 * Reading a script: the whole of it (`status`, and what every other use case
 * starts from), every script on the account, and what bunny.jsonc's deploy
 * compares. Each use case reads through the `Api` port (provided by the host,
 * or in memory in tests), never prompts and never prints.
 */
import { CommandInputError, read } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import { isNotFound, notFoundAs } from "../../kernel/errors.ts";
import { idFrom, PullZoneId, type ScriptId } from "../../kernel/ids.ts";
import {
  deployedScriptFromResources,
  type ScriptWire,
  scriptFromResources,
  summaryFromScript,
} from "../mapping/script.ts";
import { OBJECT } from "./shared.ts";

/** At most this many listing pages, so a runaway account can't loop forever. */
const MAX_PAGES = 20;

/** Read the whole script: the script, its pull zone's hostnames, its secrets and its live release, side by side. */
export const readScript = (id: ScriptId) =>
  Effect.gen(function* () {
    const script = yield* read("scripts.get", { params: { id } }).pipe(notFoundAs(OBJECT, id));
    const zoneId = Option.getOrUndefined(idFrom(PullZoneId, script.LinkedPullZones?.[0]?.Id));
    const live = (script.CurrentReleaseId ?? -1) > 0;

    const [pullZone, secrets, release] = yield* Effect.all(
      [
        zoneId
          ? Effect.map(read("pullzones.get", { params: { id: zoneId } }), Option.some)
          : Effect.succeed(Option.none()),
        read("scripts.secrets.list", { params: { id } }),
        // A script that was never published has no active release to read.
        live
          ? read("scripts.releases.active", { params: { id } }).pipe(
              Effect.map(Option.some),
              Effect.catchIf(isNotFound, () => Effect.succeed(Option.none())),
            )
          : Effect.succeed(Option.none()),
      ],
      { concurrency: "unbounded" },
    );

    return yield* scriptFromResources(id, { script, pullZone, secrets, release });
  });

/** Every script on the account, from the listing alone (one request per page). */
export const listScripts = Effect.gen(function* () {
  const scripts: Array<ScriptWire> = [];
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) {
      return yield* new CommandInputError({ message: `More than ${MAX_PAGES} pages of scripts; listing stopped.` });
    }
    const answer = yield* read("scripts.list", { params: { page, perPage: 100, includeLinkedPullzones: true } });
    const items = answer.Items ?? [];
    scripts.push(...items);
    if (answer.HasMoreItems !== true || items.length === 0) break;
  }
  const rows = yield* Effect.forEach(scripts, summaryFromScript);

  return rows.flatMap((row) => (Option.isSome(row) ? [row.value] : [])).sort((a, b) => a.name.localeCompare(b.name));
});

/** A script as deploy compares it: the script, its code and its secrets' names, side by side. */
export const readDeployedScript = (id: ScriptId) =>
  Effect.gen(function* () {
    const [script, code, secrets] = yield* Effect.all(
      [
        read("scripts.get", { params: { id } }),
        read("scripts.code.get", { params: { id } }),
        read("scripts.secrets.list", { params: { id } }),
      ],
      { concurrency: "unbounded" },
    ).pipe(notFoundAs(OBJECT, id));

    return yield* deployedScriptFromResources(id, { script, code, secrets });
  });

/** The script and its pull zone, which a domain needs. */
export const withPullZone = (id: ScriptId) =>
  Effect.gen(function* () {
    const script = yield* readScript(id);
    if (Option.isNone(script.pullZone)) {
      return yield* new CommandInputError({
        message: `${script.name} has no pull zone, so nowhere to put a domain. Scripts made with --no-pull-zone answer only through a pull zone you attach`,
      });
    }
    return { script, pullZone: script.pullZone.value };
  });
