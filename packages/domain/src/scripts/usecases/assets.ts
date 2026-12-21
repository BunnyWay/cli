/**
 * Deploy an Edge Script's static assets, as the released CLI's `scripts
 * deploy` does with `scripts.assets` (see `model.ts` for what lands where):
 *
 * 1. Read: the zone's name (the binding, else from the account's id), the
 *    zone if it exists, its marker, the directory's files and hashes, the
 *    zone's listing, and the pull zone.
 * 2. Without `force`, stop with what would need saying yes to: making the
 *    zone, syncing into a zone with files and no marker, removing every
 *    stored file, pointing the pull zone at the zone, or taking a rule over
 *    from another script. A zone marked for another script, or with a marker
 *    that can't be read, is refused whatever `force` says.
 * 3. Make the zone if it's missing (in DE), write the marker, upload what
 *    differs, check the zone lists every upload, then remove what the
 *    directory lacks.
 * 4. Point the pull zone at the zone, then add or update the 404 rule, then
 *    the POST rule.
 *
 * The code is the caller's: it's published after this, and not at all when
 * this fails. Removals that fail don't stop the rest: they're in the result.
 */
import {
  Account,
  ApiRejected,
  CommandInputError,
  type FileEntry,
  Files,
  read,
  run,
  type ZoneAddress,
} from "@bunny.net/catalogue";
import { Effect, Option, Ref } from "effect";
import type { ScriptsUpdateInput } from "../../generated/inputs.ts";
import { Incomplete, stoppedAt } from "../../kernel/errors.ts";
import { idFrom, PullZoneId, StorageZoneId } from "../../kernel/ids.ts";
import { hashFile, localPath, Planning, Progress, sha256, uploadBody } from "../../kernel/ports/index.ts";
import { pullZoneUrl } from "../../pullzones/index.ts";
import * as Storage from "../../storage/index.ts";
import {
  checksumOf,
  MARKER_PATH,
  markerBytes,
  RULE_KINDS,
  type RuleKind,
  type RulePlan,
  type RuleWire,
  ruleBody,
  rulePlan,
  servesZone,
  standingOf,
} from "../mapping/assets.ts";
import {
  ASSETS_REGION,
  bindingProblem,
  derivedZoneName,
  FILES_LIMIT,
  FOLDERS_LIMIT,
  type LocalAsset,
  ownsName,
  ownsPath,
  type ScriptAssets,
  type StoredAsset,
  syncPlan,
} from "../model/assets.ts";

const CONCURRENCY = 8;

/** How long a zone just made may refuse its own password: 1, 2, then 4 s, ten tries, 31 s in all. */
const PASSWORD_WAITS = [1, 2, 4, 4, 4, 4, 4, 4, 4];

/** A directory as the interface listed it. */
type LocalDirectory = NonNullable<ScriptsUpdateInput["assets"]>;

export interface AssetsRequest {
  readonly directory: LocalDirectory;
  readonly binding?: string;
  /** Say yes to what a deploy with assets would otherwise stop and ask about. */
  readonly force: boolean;
}

export interface AssetsScript {
  readonly id: number;
  readonly name: string;
  /** The pull zone that serves the script: its own. */
  readonly pullZone?: number;
}

const refuse = (message: string, hint?: string) => new CommandInputError({ message, ...(hint ? { hint } : {}) });

/** The zone's name: the binding, else `sz-<hash of the account>-<script>`. */
const zoneNameFor = (script: AssetsScript, binding: string | undefined) =>
  Effect.gen(function* () {
    if (binding !== undefined) {
      const problem = bindingProblem(binding);
      if (problem) return yield* refuse(`assets.binding "${binding}": ${problem}`);
      return binding;
    }
    const account = yield* Account.use((each) => each.id);
    const name = derivedZoneName((yield* sha256(account)).toUpperCase(), script.name);
    if (name === undefined) {
      return yield* refuse(
        `No storage zone name comes from the script's name "${script.name}"`,
        "Set assets.binding to the storage zone to keep its assets in.",
      );
    }
    return name;
  });

/** The zone of that name, if the account has one. */
const findZone = (name: string) =>
  Effect.gen(function* () {
    const answer = yield* read("storage.zones.list", { params: { search: name } });
    const zones = "Items" in answer ? (answer.Items ?? []) : answer;
    const found = zones.find((zone) => zone.Deleted !== true && zone.Name === name);
    return Option.getOrUndefined(idFrom(StorageZoneId, found?.Id));
  });

/** Every file the zone holds that the sync owns, one folder at a time. */
const listZone = (where: ZoneAddress) =>
  Effect.gen(function* () {
    const files = yield* Files;
    const stored: StoredAsset[] = [];
    const folders = [""];
    let walked = 0;
    while (folders.length > 0) {
      const folder = folders.shift() as string;
      if (++walked > FOLDERS_LIMIT)
        return yield* refuse(`The storage zone ${where.zone} has more than ${FOLDERS_LIMIT} folders`);
      const entries: ReadonlyArray<FileEntry> = yield* files.list(where, folder);
      for (const entry of entries) {
        if (!ownsName(entry.name)) continue;
        const path = folder ? `${folder}/${entry.name}` : entry.name;
        if (entry.directory) {
          folders.push(path);
          continue;
        }
        stored.push({
          path,
          size: entry.size,
          ...(checksumOf(entry.checksum) ? { checksum: checksumOf(entry.checksum) } : {}),
        });
        if (stored.length > FILES_LIMIT) {
          return yield* refuse(`The storage zone ${where.zone} holds more than ${FILES_LIMIT} files`);
        }
      }
    }
    return stored;
  });

/** The directory's files the sync owns, hashed. Symbolic links stop it: what they point at isn't the project's to publish. */
const localAssets = (directory: LocalDirectory) =>
  Effect.gen(function* () {
    const link = (directory.links ?? []).find(ownsPath);
    if (link !== undefined) {
      return yield* refuse(
        `${directory.path}/${link} is a symbolic link`,
        "Copy what it points at into the assets directory, or move it out.",
      );
    }
    const owned = directory.files.filter((file) => ownsPath(file.path));
    if (owned.length > FILES_LIMIT) return yield* refuse(`${directory.path} has more than ${FILES_LIMIT} files`);
    return yield* Effect.forEach(
      owned,
      (file) =>
        Effect.map(
          hashFile(localPath(directory.path, file.path)),
          (hash): LocalAsset => ({ path: file.path, size: file.size, sha256: hash.toUpperCase() }),
        ),
      { concurrency: CONCURRENCY },
    );
  });

const passwordRefused = (error: unknown) =>
  error instanceof ApiRejected && (error.status === 401 || error.status === 403);

/** A zone just made refuses its password for a while: try again, as the released CLI does, for 401 and 403 only. */
const whilePasswordRefused = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  waits: ReadonlyArray<number>,
): Effect.Effect<A, E, R> => {
  const [wait, ...rest] = waits;
  return wait === undefined
    ? effect
    : effect.pipe(
        Effect.catchIf(passwordRefused, () =>
          Effect.andThen(Effect.sleep(`${wait} seconds`), whilePasswordRefused(effect, rest)),
        ),
      );
};

const say = (message: string) => Progress.use((progress) => progress.report({ _tag: "Noted", message }));

/** Deploy a script's assets: sync the directory into its storage zone, and serve it through the script's pull zone. */
export const deployAssets = (script: AssetsScript, request: AssetsRequest) =>
  Effect.gen(function* () {
    // A dry run's new script is a stand-in, with no pull zone yet: the sync is planned from the directory alone.
    if (script.pullZone === undefined && (yield* Planning) !== undefined) {
      yield* say(
        `Would sync ${request.directory.files.filter((file) => ownsPath(file.path)).length} files from ${request.directory.path} once the script's pull zone exists.`,
      );
      return undefined;
    }
    if (script.pullZone === undefined) {
      return yield* refuse(
        `${script.name} has no pull zone, so nothing can serve its assets`,
        "Assets need a script made with a pull zone (pullZone: true, the default).",
      );
    }
    const pullZoneId = Option.getOrThrow(idFrom(PullZoneId, script.pullZone));
    const local = yield* localAssets(request.directory);
    const name = yield* zoneNameFor(script, request.binding);
    const existing = yield* findZone(name);
    const pullZone = yield* read("pullzones.get", { params: { id: pullZoneId } });

    // What's there now: the zone's address, its marker and listing, and what the sync would do.
    const zone = existing === undefined ? undefined : yield* Storage.readStorageZone(existing);
    const where = zone ? Storage.zoneAddress(zone) : undefined;
    const files = yield* Files;
    const standing = where
      ? standingOf(Option.getOrUndefined(yield* files.get(where, MARKER_PATH)), script.id)
      : ({ kind: "unmarked" } as const);
    if (standing.kind === "another") {
      return yield* refuse(
        `The storage zone ${name} holds the assets of script ${standing.script} (${MARKER_PATH})`,
        "Set assets.binding to another storage zone.",
      );
    }
    if (standing.kind === "unreadable") {
      return yield* refuse(
        `The storage zone ${name} has a ${MARKER_PATH} that can't be read`,
        "Set assets.binding to another storage zone, or remove the file from it if the zone is this script's.",
      );
    }
    const stored = where ? yield* listZone(where) : [];
    const plan = syncPlan(local, stored);
    const repoint = zone === undefined || !servesZone(pullZone, zone.id);
    const rules = (Object.keys(RULE_KINDS) as RuleKind[]).map((kind) =>
      rulePlan((pullZone.EdgeRules ?? []) as ReadonlyArray<RuleWire>, kind, script),
    );
    const refused = rules.find((rule): rule is Extract<RulePlan, { action: "refuse" }> => rule.action === "refuse");
    if (refused) return yield* refuse(`Pull zone ${pullZone.Name ?? pullZoneId}: ${refused.problem}`);

    // Asked first, in the released CLI's order.
    const asks = [
      ...(zone === undefined ? [`create the storage zone ${name}`] : []),
      ...(zone !== undefined && standing.kind === "unmarked" && stored.length > 0
        ? [`sync into the storage zone ${name}, which holds ${stored.length} files and isn't marked for this script`]
        : []),
      ...(plan.upload.length === 0 && plan.unchanged.length === 0 && plan.remove.length > 0
        ? [`remove every file in the storage zone ${name} (${plan.remove.length}) and upload none`]
        : []),
      ...(repoint
        ? [`point pull zone ${pullZone.Name ?? pullZoneId} at the storage zone ${name}, in place of its origin`]
        : []),
      ...rules.flatMap((rule) =>
        rule.action === "update" && rule.takesOver !== undefined
          ? [
              `make the ${RULE_KINDS[rule.kind].pattern} rule of pull zone ${pullZone.Name ?? pullZoneId} run this script, where it runs script ${rule.takesOver}`,
            ]
          : [],
      ),
    ];
    if (asks.length > 0 && !request.force) {
      return yield* refuse(
        ["This deploy needs a confirmation. It would:", ...asks.map((ask) => `  ${ask}`)].join("\n"),
        "Pass --force to go ahead.",
      );
    }
    for (const kept of plan.keptForFolding)
      yield* say(`Kept ${kept} in ${name}: it differs from a file here only in case.`);
    for (const kept of plan.keptAsDirectory)
      yield* say(`Kept ${kept} in ${name}: a folder here has its name, in another case.`);
    for (const paths of plan.foldedTogether)
      yield* say(`${paths.join(" and ")} are one path to storage that folds case.`);

    // The zone, made if it's missing.
    const done: Record<string, unknown> = {};
    let address = where;
    let zoneId = zone?.id;
    if (zone === undefined) {
      const created = yield* read("storage.zones.create", { params: {}, body: { Name: name, Region: ASSETS_REGION } });
      const id = Option.getOrUndefined(idFrom(StorageZoneId, created.Id));
      done.storageZone = { id: created.Id, name };
      yield* say(`Created storage zone ${name}${id === undefined ? "" : ` (${id})`}.`);
      if (id === undefined) {
        // A dry run's stand-in has no id: what follows is planned from the directory alone.
        if ((yield* Planning) !== undefined) {
          yield* say(
            `Would upload ${plan.upload.length} files to ${name}, then point pull zone ${pullZone.Name ?? pullZoneId} at it.`,
          );
          return undefined;
        }
        return yield* new Incomplete({
          step: "Creating the storage zone",
          reason: "the API didn't say its id",
          completed: done,
        });
      }
      zoneId = id;
      address = Storage.zoneAddress(
        yield* Storage.readStorageZone(id).pipe(Effect.mapError(stoppedAt("Reading the new storage zone", done))),
      );
    }
    const target = address as ZoneAddress;
    const storageZoneId = zoneId as number;

    // The files: marker, uploads, a listing that shows them, then removals.
    if (standing.kind !== "ours") {
      yield* whilePasswordRefused(
        files.put(target, MARKER_PATH, markerBytes(script.id)),
        zone === undefined ? PASSWORD_WAITS : [],
      ).pipe(Effect.mapError(stoppedAt(`Marking ${name} for script ${script.id}`, done)));
    }
    const uploaded = yield* Ref.make(0);
    yield* Effect.forEach(
      plan.upload,
      (file) =>
        Effect.flatMap(uploadBody(localPath(request.directory.path, file.path), file.size), (body) =>
          files.put(target, file.path, body, file.sha256),
        ).pipe(Effect.andThen(Ref.update(uploaded, (n) => n + 1))),
      { concurrency: CONCURRENCY, discard: true },
    ).pipe(
      Effect.catch((error) =>
        Effect.flatMap(Ref.get(uploaded), (count) =>
          Effect.fail(
            stoppedAt(`Uploading the assets to ${name}`, {
              ...done,
              uploaded: `${count} of ${plan.upload.length} files`,
              removed: "none",
            })(error),
          ),
        ),
      ),
    );
    if (plan.upload.length > 0 && (yield* Planning) === undefined) {
      const listed = new Map((yield* listZone(target)).map((file) => [file.path, file]));
      const missing = plan.upload.filter((file) => {
        const there = listed.get(file.path);
        return !there || there.size !== file.size || there.checksum !== file.sha256;
      });
      if (missing.length > 0) {
        return yield* new Incomplete({
          step: `Checking the uploads to ${name}`,
          reason: `the zone doesn't list ${missing.length} of them as sent (${missing[0]?.path}${missing.length > 1 ? ", …" : ""}), so nothing was removed`,
          completed: { ...done, uploaded: plan.upload.length },
        });
      }
    }
    const notRemoved: string[] = [];
    yield* Effect.forEach(
      plan.remove,
      (path) =>
        files
          .remove(target, path)
          .pipe(
            Effect.catch((error) =>
              error._tag === "ApiRejected" && error.status === 404
                ? Effect.void
                : Effect.sync(() => void notRemoved.push(path)),
            ),
          ),
      { concurrency: CONCURRENCY, discard: true },
    );
    const removed = plan.remove.length - notRemoved.length;
    yield* say(`Assets: ${plan.upload.length} uploaded, ${removed} removed, ${plan.unchanged.length} unchanged.`);
    const synced = { ...done, assets: `${plan.upload.length} uploaded, ${removed} removed` };

    // The pull zone: its origin, then the 404 rule, then the POST rule.
    if (repoint) {
      yield* run("pullzones.update", {
        params: { id: pullZoneId },
        body: { OriginType: "StorageZone", StorageZoneId: storageZoneId },
      }).pipe(Effect.mapError(stoppedAt(`Pointing pull zone ${pullZoneId} at ${name}`, synced)));
      yield* say(`Pull zone ${pullZoneId}: origin set to storage zone ${name}.`);
    }
    for (const rule of rules) {
      if (rule.action !== "add" && rule.action !== "update") continue;
      yield* run("pullzones.edge-rules.upsert", {
        params: { pullZoneId },
        body: ruleBody(rule.kind, script, rule.action === "update" ? rule.guid : undefined),
      }).pipe(
        Effect.mapError(
          stoppedAt(`Setting the ${RULE_KINDS[rule.kind].pattern} rule on pull zone ${pullZoneId}`, {
            ...synced,
            originSet: repoint,
          }),
        ),
      );
      yield* say(
        `Pull zone ${pullZoneId}: ${rule.action === "add" ? "added" : "updated"} the rule that runs the script on ${RULE_KINDS[rule.kind].pattern}.`,
      );
    }

    const result: ScriptAssets = {
      storageZone: { id: storageZoneId, name, created: zone === undefined },
      pullZone: { id: pullZoneId, name: pullZone.Name ?? "", url: pullZoneUrl(pullZone), originChanged: repoint },
      uploaded: plan.upload.length,
      removed,
      unchanged: plan.unchanged.length,
      notRemoved,
      rulesTakenOver: rules.flatMap((rule) =>
        rule.action === "update" && rule.takesOver !== undefined ? [rule.takesOver] : [],
      ),
    };
    return result;
  });
