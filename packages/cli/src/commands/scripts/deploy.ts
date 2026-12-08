import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { Progress, type ProgressStep, type Same } from "@bunny.net/effect-kit";
import {
  type AssetsZones,
  type CreatableKind,
  createRecorded,
  fileTarget,
  linkedZoneOf,
  PullZoneNotRecordable,
  type PullZoneNotRecorded,
  prepareRecording,
  prepareZoneRecording,
  publishLatest,
  type RecordedZone,
  recordableLinkedZone,
  recordedZoneIdFrom,
  recordZone,
  type Script,
  type ScriptCreatedNotRecorded,
  type ScriptCreation,
  type ScriptCreationUnread,
  type ScriptId,
  type ScriptIdNotRecordable,
  type ScriptNotFound,
  ScriptRepository,
  said,
  scriptIdFrom,
  uploadCode,
  ZoneRecordable,
  type ZoneRecording,
  zonesOfRun,
} from "@bunny.net/scripting";
import {
  carryOutPullZone,
  createPullZone,
  derivedPullZoneName,
  hostnameUrl,
  type PullZone,
  type PullZoneConsentReason,
  type PullZoneCreatedUnread,
  PullZoneId,
  type PullZoneLack,
  type PullZoneName,
  type PullZoneNotConsented,
  type PullZoneNotFound,
  type PullZoneOutcome,
  type PullZonePlan,
  type PullZoneStopped,
  PullZones,
  type PullZoneUnread,
  type PullZoneWrite,
  pullZoneNameFrom,
  pullZonePlan,
  type RuleKind,
  type RuleReadOnly,
  type RuleScript,
  type RuleUnreadable,
  ruleScriptFrom,
  type StorageOriginId,
  storageOriginIdFrom,
} from "@bunny.net/scripting/pullzone";
import {
  type AssetPath,
  type AssetsDirectory,
  type AssetsFailure,
  accessTo,
  assetsDirectoryTextFrom,
  type ConsentReason,
  carryOutSync,
  createStorageZone,
  type DirectoryRefusal,
  type DirectoryTextRefusal,
  derivedZoneName,
  type EndpointRefusal,
  type FailedUpload,
  judgedDirectory,
  LOCAL_FILES_LIMIT,
  type MarkedScript,
  type MarkerFailure,
  markedScriptFrom,
  type PlannedSync,
  planCreatedZoneSync,
  planZoneSync,
  regionCodeFrom,
  type SegmentRefusal,
  type ShownName,
  type StorageEndpointRefused,
  type StorageFailure,
  type StorageZone,
  type StorageZoneCreatedUnread,
  StorageZones,
  type SyncNotConsented,
  type SyncOutcome,
  type SyncStopped,
  sha256From,
  shownName,
  type ZoneLack,
  type ZoneName,
  zoneNameFrom,
} from "@bunny.net/scripting/storage";
import {
  Array as Arr,
  type Context,
  Data,
  Duration,
  Effect,
  Either,
  ExecutionStrategy,
  Exit,
  Option,
  Scope,
} from "effect";
import { Account } from "@/core/effect/account.ts";
import {
  profileNotFound,
  type SharedFailure,
} from "@/core/effect/api-failures.ts";
import { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import {
  Declined,
  type ErrorPresentation,
} from "@/core/effect/define-effect-command.ts";
import { codeOf, look } from "@/core/effect/host/looked.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import {
  type AssetsPlan,
  assetsPlan,
  GO_AHEAD,
  type PullZoneToCreate,
  questionLines,
} from "./assets-plan.ts";
import { boundConfig, configSuffix, shownConfig } from "./config-flag.ts";
import { failurePresentation, InvalidScriptId, scripts } from "./family.ts";
import { printLiveAt, zonesOf } from "./live-at.ts";
import {
  mainPath,
  printableKey,
  printablePath,
  ScriptsConfigInvalid,
  type ScriptsProjectFile,
} from "./project-config.ts";
import {
  ENTRY_RECORDING,
  idIn,
  noScript,
  onNamedScript,
  recordId,
  recordZoneIdAt,
  resolveProjectScript,
  zonesIn,
} from "./project-script.ts";
import {
  linkedZoneNotAddedLine,
  notRecordableReason,
  putBackWithKeys,
  wroteIdLine,
  wroteZoneLine,
  zoneNotRecordedReason,
} from "./recording-lines.ts";
import { type ConfigArgs, configOption } from "./selector-flags.ts";
import { STORAGE_URL_VARIABLE, storageEndpoint } from "./storage-endpoint.ts";
import { type TextFlag, textFlag } from "./text-flag.ts";

const COMMAND = "deploy [file] [id]";
const DESCRIPTION = "Deploy code to an Edge Script.";

const ARG_FILE = "file";
const ARG_FILE_DESCRIPTION =
  "Built file to deploy (default: scripts.main of bunny.jsonc)";
const ARG_ID = "id";
const ARG_ID_DESCRIPTION =
  "Edge Script ID (default: scripts.id; no section: the link)";
const ARG_SKIP_PUBLISH = "skip-publish";
const ARG_SKIP_PUBLISH_DESCRIPTION =
  "Upload code without publishing or syncing assets";
const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION =
  "Create the script bunny.jsonc names, and answer yes to what a deploy with assets asks";

export interface DeployArgs extends ConfigArgs {
  // Optional, so the parser also takes it as a flag, in every spelling a flag has.
  [ARG_FILE]?: TextFlag;
  [ARG_ID]?: number;
  [ARG_SKIP_PUBLISH]?: boolean;
  [ARG_FORCE]?: boolean;
}

/** The file to deploy is not there. */
class DeployFileMissing extends Data.TaggedError("DeployFileMissing")<{
  /** As given, or as the configuration names it, from where the command runs. */
  readonly file: string;
  /** The file was typed, is a whole number, and no id was given: an id was probably meant. */
  readonly looksLikeId: boolean;
  /** The configuration file that named it, when none was typed. */
  readonly namedBy: Option.Option<string>;
}> {}

/** The system's codes for "nothing has that name". */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** The configuration's `main` is there and is not a file: a directory, or something that is never opened, since a pipe would be waited on for ever. What is typed as the argument is left to the read. */
class ScriptsMainNotAFile extends Data.TaggedError("ScriptsMainNotAFile")<{
  /** The configuration file. */
  readonly path: string;
  /** What `main` names, from where the command runs. */
  readonly main: string;
  readonly what: "a directory" | "something that is not a file";
}> {}

/** The configuration's `main` is a file the system would not let be read. */
class ScriptsMainUnreadable extends Data.TaggedError("ScriptsMainUnreadable")<{
  /** The configuration file. */
  readonly path: string;
  /** What `main` names, from where the command runs. */
  readonly main: string;
  /** The system's code, never its message, which holds an absolute path. */
  readonly code: string;
}> {}

/** No file was given and the project has no configuration that names one. */
class DeployFileNotGiven extends Data.TaggedError("DeployFileNotGiven")<{
  /** The file given to `--config`, from the working directory: the hint names it. */
  readonly config: Option.Option<string>;
}> {}

/**
 * The model's `ScriptIdNotRecordable`, with the configuration file as the
 * person reads it and the file given to `--config`, which the remedy of
 * creating the script by hand passes on. The same tag: it is that failure,
 * worded by this command.
 */
class DeployIdNotRecordable extends Data.TaggedError("ScriptIdNotRecordable")<{
  /** The configuration file, as a sentence names it: the project's `shown`. */
  readonly path: ScriptIdNotRecordable["path"];
  readonly reason: ScriptIdNotRecordable["reason"];
  readonly config: Option.Option<string>;
}> {}
// The fields the two constructors take, `config` apart: a field the model gains, or one this class drops, fails here, whatever its name. (`keyof` of the classes would also hold `Error`'s own keys, `name`, `message`, `stack` and `cause`, and miss a field named like one of them.)
true satisfies Same<
  Exclude<
    keyof ConstructorParameters<typeof DeployIdNotRecordable>[0],
    "config"
  >,
  keyof ConstructorParameters<typeof ScriptIdNotRecordable>[0]
>;

/**
 * The model's `ScriptCreatedNotRecorded`, with the configuration file as
 * the person reads it and the file given to `--config`, which the remedy
 * of another id written meanwhile passes on. The same tag: it is that
 * failure, worded by this command.
 */
class DeployScriptNotRecorded extends Data.TaggedError(
  "ScriptCreatedNotRecorded",
)<{
  readonly id: ScriptCreatedNotRecorded["id"];
  readonly name: ScriptCreatedNotRecorded["name"];
  /** The configuration file, as a sentence names it: the project's `shown`. */
  readonly path: ScriptCreatedNotRecorded["path"];
  readonly reason: ScriptCreatedNotRecorded["reason"];
  readonly linkedZone: ScriptCreatedNotRecorded["linkedZone"];
  readonly config: Option.Option<string>;
}> {}
// The fields the two constructors take, `config` apart: a field the model gains, or one this class drops, fails here, whatever its name. (`keyof` of the classes would also hold `Error`'s own keys, `name`, `message`, `stack` and `cause`, and miss a field named like one of them.)
true satisfies Same<
  Exclude<
    keyof ConstructorParameters<typeof DeployScriptNotRecorded>[0],
    "config"
  >,
  keyof ConstructorParameters<typeof ScriptCreatedNotRecorded>[0]
>;

/**
 * The project's configuration names a script to create, and `--force` was
 * not given. Creating a script and a pull zone is never done on the
 * command's own word, and never asked: it takes the flag (owner,
 * 2026-12-02).
 */
class ScriptCreationNeedsForce extends Data.TaggedError(
  "ScriptCreationNeedsForce",
)<{
  /** The name, as the configuration has it. */
  readonly name: string;
  readonly kind: CreatableKind;
  /** The configuration file. */
  readonly path: string;
}> {}

/**
 * The API answered the creation with success, in a form that cannot be
 * read as a script: the port's `ScriptCreationUnread`, with the
 * configuration file as the person reads it, since that is where the id
 * goes once the script is found.
 */
class DeployCreationUnread extends Data.TaggedError("DeployCreationUnread")<{
  readonly name: string;
  /** The configuration file. */
  readonly path: string;
}> {}

/** What a creation can fail with: the port's own channel, so that a member added there must be sorted here. */
type CreationFailure = Effect.Effect.Error<
  ReturnType<Context.Tag.Service<typeof ScriptRepository>["create"]>
>;

/** What a write that creates may have left behind, by its failure: nothing was sent, the API refused it, or it is not known, and then why, in words. */
type WriteFate =
  | { readonly kind: "not-sent" }
  | { readonly kind: "refused" }
  | { readonly kind: "unknown"; readonly why: string };

/**
 * What a creation may have left, by its failure: of a script, of a storage
 * zone and of a pull zone alike. The one place a failure of the API is
 * sorted for that.
 *
 * Modelled on `stopsTheWait`, with no `default`: a failure added to a
 * port's channel does not compile until it has an arm.
 *
 * - Nothing was sent: no login, no such profile, an input the client
 *   itself refused.
 * - Refused: a status from 400 to 499. (A 408 among them: the API is not
 *   known to answer one.)
 * - Not known: the API could not be reached, whatever the code, since a
 *   request cut after it arrived reads the same as one that never left;
 *   any other status, a 3xx and a 5xx alike; an answer that was a success
 *   and could not be read.
 */
const writeFate = (
  failure: CreationFailure | ScriptCreationUnread | KitFailure,
): WriteFate => {
  const byStatus = (status: number): WriteFate =>
    status >= 400 && status <= 499
      ? { kind: "refused" }
      : { kind: "unknown", why: `the API answered ${status}` };
  switch (failure._tag) {
    case "NotLoggedIn":
    case "ProfileNotFound":
    case "ApiInputRejected":
      return { kind: "not-sent" };
    case "ApiRejected":
    case "ApiGarbled":
      return byStatus(failure.status);
    case "ApiDrift":
    case "ScriptCreationUnread":
      return { kind: "unknown", why: "the API's answer could not be read" };
    case "ApiUnreachable":
      return {
        kind: "unknown",
        why: `the bunny.net API could not be reached (${failure.code ?? "no answer"})`,
      };
  }
};

/**
 * Whether a script may exist after its creation failed this way, and why,
 * for the person who will have to look: nothing when the failure says
 * nothing was created. `writeFate`'s answer, read for its words.
 */
export const creationMayHaveHappened = (
  failure: CreationFailure | ScriptCreationUnread,
): Option.Option<string> => {
  const fate = writeFate(failure);
  switch (fate.kind) {
    case "not-sent":
    case "refused":
      return Option.none();
    case "unknown":
      return Option.some(fate.why);
  }
};

/** The project's configuration names no file and none was given. */
class ScriptsMainMissing extends Data.TaggedError("ScriptsMainMissing")<{
  /** The configuration file. */
  readonly path: string;
}> {}

/** The file is there and cannot be read: a directory, or one this user may not open. */
class DeployFileUnreadable extends Data.TaggedError("DeployFileUnreadable")<{
  /** The system's own sentence. */
  readonly reason: string;
}> {}

/** The script a deploy created, as the document says it. */
interface DeployCreated {
  readonly id: ScriptId;
  /** The name the API answered. */
  readonly name: string;
  readonly type: CreatableKind;
  readonly hostname: string | null;
  /** The file its id was written to, as the command prints it. */
  readonly configFile: string;
}

/** A pull zone the deploy set up, as the document says it. */
interface DeployedPullZone {
  readonly id: PullZoneId;
  /** The zone's name, as the API has it. */
  readonly name: string;
  /** Where the zone answers, as an address. */
  readonly hostname: string;
  /** Whether this deploy created the zone. */
  readonly created: boolean;
  /** Whether this deploy replaced the zone's origin. */
  readonly originChanged: boolean;
}

/** The storage zone the assets are in, as the document says it. */
interface DeployedStorageZone {
  readonly id: number;
  readonly name: string;
  /** Whether this deploy created the zone. */
  readonly created: boolean;
}

/** What became of the assets, as the document says it: not synced, or the counts of a sync and the raw paths of what it could not remove. */
type DeployedAssets =
  | { readonly synced: false }
  | {
      readonly synced: true;
      readonly uploaded: number;
      readonly removed: number;
      readonly unchanged: number;
      readonly notRemoved: ReadonlyArray<string>;
    };

/** What every deploy says of itself. */
interface DeployedScript {
  readonly id: ScriptId;
  readonly file: string;
  readonly published: boolean;
  /** Present only when this deploy created the script. */
  readonly created?: DeployCreated;
}

/**
 * What the document says of the assets, as the three shapes it has and no
 * other: nothing, for a configuration without `scripts.assets`; not
 * synced, with no zone; or synced, with the storage zone and the pull
 * zones set up, in the file's order.
 */
type DeployedAssetsPart =
  | {
      readonly assets?: never;
      readonly pullZones?: never;
      readonly storageZone?: never;
    }
  | {
      readonly assets: Extract<DeployedAssets, { readonly synced: false }>;
      readonly pullZones?: never;
      readonly storageZone?: never;
    }
  | {
      readonly assets: Extract<DeployedAssets, { readonly synced: true }>;
      readonly pullZones: ReadonlyArray<DeployedPullZone>;
      readonly storageZone: DeployedStorageZone;
    };

/** The document of a deploy. A run the person declined has none: it answers `Declined`, having printed `Cancelled.`, and exits 0. */
type DeployResult = DeployedScript & DeployedAssetsPart;

/** A failure of the kit's, as a command may name it: a command does not import the kit's `api` entry. */
type KitFailure = Exclude<SharedFailure, LegacyFailure>;

/** The assets directory the configuration names may not be one. Nothing was sent. */
class AssetsDirectoryUnusable extends Data.TaggedError(
  "AssetsDirectoryUnusable",
)<{
  /** The configuration file. */
  readonly path: string;
  readonly reason:
    | { readonly kind: "grammar"; readonly what: DirectoryTextRefusal }
    | {
        readonly kind: "judged";
        /** The directory, as the configuration names it: past the grammar, so it holds nothing that is not seen. */
        readonly directory: string;
        /** The deployed file, from where the command runs. */
        readonly main: string;
        readonly refusal: DirectoryRefusal;
      }
    | {
        readonly kind: "unreadable";
        readonly directory: string;
        /** The system's code, bounded. */
        readonly code: string;
      };
}> {}

/** No name of a zone can be made from the script's name. */
class AssetsNameNotDerived extends Data.TaggedError("AssetsNameNotDerived")<{
  readonly what: "storage zone" | "pull zone";
  /** The script's name, as the API has it. */
  readonly script: string;
  /** The configuration file. */
  readonly path: string;
}> {}

/** The kit's `AccountIdMissing`, with the configuration file, where the key to set instead is. */
class DeployAccountIdMissing extends Data.TaggedError(
  "DeployAccountIdMissing",
)<{
  readonly path: string;
}> {}

/** The storage context's `StorageZoneUnread` for the zone found by its name, with the configuration file. */
class StorageZoneUnusable extends Data.TaggedError("StorageZoneUnusable")<{
  /** The name that was asked for. */
  readonly zone: ZoneName;
  readonly missing: ZoneLack;
  readonly path: string;
}> {}

/**
 * A pull zone that exists could not be read or planned: the failure of
 * the read, which names no entry, with the entry of the configuration
 * that lists the zone. `index` is none for the zone linked to a script
 * this deploy created, which no entry lists.
 */
class EntryFailed extends Data.TaggedError("EntryFailed")<{
  readonly index: Option.Option<number>;
  readonly id: PullZoneId;
  /** The configuration file. */
  readonly path: string;
  readonly cause:
    | PullZoneNotFound
    | PullZoneUnread
    | RuleUnreadable
    | RuleReadOnly
    | KitFailure;
}> {}

/** The sync could not be planned: the directory could not be walked, the zone not listed, or its marker refuses. Nothing was sent to the zone. */
class AssetsPlanFailed extends Data.TaggedError("AssetsPlanFailed")<{
  /** The assets directory, as the configuration names it. */
  readonly directory: string;
  readonly zone: ZoneName;
  /** The configuration file. */
  readonly path: string;
  /** The script's id, when it was typed and is not the one the project's file names. */
  readonly typedId: Option.Option<ScriptId>;
  /** Whether this run created the zone. When it did, a storage failure that deploying again can get past has the hint to deploy again. */
  readonly created: boolean;
  readonly cause: AssetsFailure | StorageFailure | MarkerFailure;
}> {}

/** The storage zone's add failed: the kit's failure, with the name that was sent and the configuration file. */
class StorageZoneNotCreated extends Data.TaggedError("StorageZoneNotCreated")<{
  readonly zone: ZoneName;
  readonly path: string;
  readonly cause: KitFailure;
}> {}

/** The sync did not go through: it stopped, or the plan needed a yes it did not have. */
class AssetsSyncFailed extends Data.TaggedError("AssetsSyncFailed")<{
  readonly zone: ZoneName;
  readonly cause: SyncStopped | SyncNotConsented;
}> {}

/** Some uploads failed. Their paths were printed; nothing was removed. */
class AssetsNotUploaded extends Data.TaggedError("AssetsNotUploaded")<{
  readonly failed: number;
  /** How many uploads were planned. */
  readonly planned: number;
}> {}

/** Some uploads storage accepted are not in the zone as they were sent. Their paths were printed; nothing was removed. */
class AssetsNotVerified extends Data.TaggedError("AssetsNotVerified")<{
  readonly zone: ZoneName;
  readonly count: number;
}> {}

/**
 * A pull zone could not be created or set up, and the rest were not
 * tried: the failure, with the zones that were done before it and the
 * zone it is about. The assets are synced by then; no code was uploaded.
 */
class AssetsStopped extends Data.TaggedError("AssetsStopped")<{
  /** The zones set up before this one, in order. */
  readonly zonesDone: ReadonlyArray<PullZoneId>;
  /** The zone that failed: its id when it exists and was read, and its name as the API has it, or the name sent for one that was to be created. */
  readonly zone: {
    readonly id: Option.Option<PullZoneId>;
    readonly name: string;
  };
  /** The configuration file. */
  readonly path: string;
  readonly cause:
    | KitFailure
    | PullZoneCreatedUnread
    | PullZoneStopped
    | PullZoneNotConsented
    | RuleReadOnly;
}> {}

/** The publish failed after the assets were synced and the code uploaded. */
class PublishFailedAfterSync extends Data.TaggedError(
  "PublishFailedAfterSync",
)<{
  readonly cause: ScriptNotFound | KitFailure;
}> {}

/** The region a storage zone is created in, with no replication, as `bunny sites` creates one. */
const REGION = Option.getOrThrow(regionCodeFrom("DE"));

/** Why a `scripts.assets.binding` is refused, as a sentence. The schema refuses an empty one first, in its own words. */
const BINDING_REFUSED: Record<SegmentRefusal, string> = {
  empty: "expected a non-empty string",
  dot: 'a storage zone may not be named "." or ".."',
  separator: 'a storage zone\'s name may not hold "/" or "\\"',
  "invisible-character":
    "a name may not hold an invisible or control character",
  "ill-formed": "a name must be well-formed text",
};

/** A value an API or a file gave that the model already held to its rule: none here is a defect of this command, said as one. */
const held = <A>(value: Option.Option<A>, what: string): Effect.Effect<A> =>
  Option.match(value, {
    onSome: (made) => Effect.succeed(made),
    onNone: () => Effect.dieMessage(`deploy: ${what}`),
  });

/** An address that is nothing but an address: a scheme, a host name of letters, digits, dots and hyphens no longer than a host name may be, and a port at most. */
const PLAIN_ADDRESS =
  /^https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,252}(?::[0-9]{1,5})?$/;

/**
 * A zone's address as a line prints it. The hostname is the API's, as it
 * sent it: one that is a plain address is printed as it is, and any other
 * is quoted, cut short and escaped as every name of the API is
 * (`printableKey`), so that nothing of it moves the cursor or changes how
 * the line reads. The JSON document holds it encoded, as it was.
 */
const shownAddress = (address: string): string =>
  PLAIN_ADDRESS.test(address) ? address : printableKey(address);

/** An entry of `scripts.pullZones`, in the pull-zone context's values. */
type CheckedEntry =
  | {
      readonly kind: "listed";
      readonly index: number;
      readonly id: PullZoneId;
      /** The name beside the id: a label, never sent and never compared. */
      readonly label: Option.Option<string>;
    }
  | {
      readonly kind: "named";
      readonly index: number;
      readonly name: PullZoneName;
      /** The recording of the id of the zone created under the name. */
      readonly recordable: ZoneRecordable;
    };

/** An entry of `scripts.pullZones` as the file has it. */
type FileEntry = ScriptsProjectFile["pullZones"][number];

/** An entry held to the pull-zone context's values, before anything is prepared for it. */
type BrandedEntry =
  | Extract<CheckedEntry, { readonly kind: "listed" }>
  | {
      readonly kind: "named";
      readonly index: number;
      readonly name: PullZoneName;
    };

/** The configuration's assets, as a run that deploys them carries them. */
interface AssetsOf {
  readonly project: ScriptsProjectFile;
  readonly assets: Option.Option.Value<ScriptsProjectFile["assets"]>;
}

/** The model's answer for a run that deploys assets: which zones it sets up. */
type ZonesAsked = Exclude<
  AssetsZones<AssetsOf, FileEntry>,
  { readonly kind: "not-deployed" }
>;

/**
 * The zones a deploy with assets sets up, as the model answered them
 * (`zonesOfRun`), with what was prepared for each before the login:
 *
 * - `derived`: the recording of the one zone the deploy creates;
 * - `listed`: the file's entries, each one to create with the recording of
 *   its id;
 * - `linked`: nothing yet. The target is the zone the creation answers,
 *   and `after` says what it is once it has.
 */
type PreparedZones =
  | { readonly kind: "derived"; readonly recordable: ZoneRecordable }
  | {
      readonly kind: "listed";
      readonly entries: Arr.NonEmptyReadonlyArray<CheckedEntry>;
    }
  | {
      readonly kind: "linked";
      readonly after: Extract<ZonesAsked, { readonly kind: "linked" }>["after"];
    };

/** The zones to set up once the script is there: what was prepared, or the linked zone of the script this run created. */
type ZonesToSetUp =
  | Extract<PreparedZones, { readonly kind: "derived" | "listed" }>
  | { readonly kind: "linked"; readonly zone: PullZoneId };

/** What is known of the assets before the login. */
interface AssetsChecked {
  readonly project: ScriptsProjectFile;
  readonly directory: AssetsDirectory;
  /** The directory, as the configuration names it. */
  readonly directoryText: string;
  readonly binding: Option.Option<ZoneName>;
  readonly zones: PreparedZones;
}

/** An entry of the file in the pull-zone context's values, or the issue of the configuration it is. The contexts' constructors have the last word on what the schema let through. */
const brandedEntry = (
  entry: FileEntry,
  index: number,
): Either.Either<BrandedEntry, string> => {
  const key = `scripts.pullZones[${index}]`;
  if (entry.id !== undefined) {
    if (!Number.isSafeInteger(entry.id) || entry.id <= 0) {
      return Either.left(`${key}.id: expected a positive whole number`);
    }
    return Either.right({
      kind: "listed",
      index,
      id: PullZoneId.make(entry.id),
      label: Option.fromNullable(entry.name),
    });
  }
  return Option.match(
    Option.flatMap(Option.fromNullable(entry.name), pullZoneNameFrom),
    {
      onNone: () => Either.left(`${key}.name: expected a non-empty string`),
      onSome: (name) => Either.right({ kind: "named", index, name }),
    },
  );
};

/**
 * Everything of the assets that can be refused before the login, in
 * order: the names, the directory, where storage is reached, and that the
 * file can take the id of each zone the deploy would create. It reads
 * names on this machine and sends nothing.
 */
const checkAssets = (given: {
  /** The zones the run sets up, with the configuration's assets. */
  readonly zones: ZonesAsked;
  /** Where the deployed file is, and how it reads from where the command runs. */
  readonly deployed: { readonly path: string; readonly file: string };
  readonly environment: () => Readonly<Record<string, string | undefined>>;
}) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const { zones, deployed } = given;
    const { project, assets } = zones.assets;
    // The file as the sentences name it.
    const path = project.shown;

    // The contexts' constructors have the last word on what the schema let through: what they refuse is an issue of the configuration, with the key's whole path.
    const issues: string[] = [];
    const invalid = () =>
      new ScriptsConfigInvalid({ path, of: "section", issues });
    const binding =
      assets.binding === undefined
        ? Option.none<ZoneName>()
        : Either.match(zoneNameFrom(assets.binding), {
            onRight: Option.some,
            onLeft: (reason) => {
              issues.push(`scripts.assets.binding: ${BINDING_REFUSED[reason]}`);
              return Option.none<ZoneName>();
            },
          });
    let branded:
      | Exclude<PreparedZones, { readonly kind: "derived" | "listed" }>
      | { readonly kind: "derived" }
      | {
          readonly kind: "listed";
          readonly entries: Arr.NonEmptyReadonlyArray<BrandedEntry>;
        };
    switch (zones.kind) {
      case "derived":
        branded = { kind: "derived" };
        break;
      case "linked":
        branded = { kind: "linked", after: zones.after };
        break;
      case "listed": {
        const judged = Arr.map(zones.entries, brandedEntry);
        issues.push(...Arr.getLefts(judged));
        const entries = Either.all(judged);
        // Every issue is said, the binding's first: the first left alone would say one.
        if (Either.isLeft(entries)) return yield* Effect.fail(invalid());
        branded = { kind: "listed", entries: entries.right };
        break;
      }
    }
    if (issues.length > 0) return yield* Effect.fail(invalid());

    const text = yield* Either.match(
      assetsDirectoryTextFrom(assets.directory),
      {
        onRight: (checked) => Effect.succeed(checked),
        onLeft: (what) =>
          Effect.fail(
            new AssetsDirectoryUnusable({
              path,
              reason: { kind: "grammar", what },
            }),
          ),
      },
    );
    const directory = yield* judgedDirectory(
      project.directory,
      text,
      // The file as an absolute path, and nothing worked out of its text here: where it really is, through whatever link or case it was typed, is asked of the machine there.
      Option.some(deployed.path),
    ).pipe(
      Effect.catchTags({
        AssetsDirectoryRefused: (refused) =>
          Effect.fail(
            new AssetsDirectoryUnusable({
              path,
              reason: {
                kind: "judged",
                directory: text,
                main: deployed.file,
                refusal: refused.reason,
              },
            }),
          ),
        AssetsUnreadable: (unreadable) =>
          Effect.fail(
            new AssetsDirectoryUnusable({
              path,
              reason: {
                kind: "unreadable",
                directory: text,
                code: unreadable.code,
              },
            }),
          ),
      }),
    );

    // Asked here so that a refusal is said before the login; the family's layer asks again when storage is first used, and is answered the same.
    const endpoint = yield* storageEndpoint(given.environment);
    // The parsed origin, never the variable's text.
    if (Option.isSome(endpoint.override)) {
      yield* output.info(
        `Storage requests go to ${endpoint.override.value} (${STORAGE_URL_VARIABLE}).`,
      );
    }

    // What the model's answer names to prepare, and nothing else: that the file can take the id of each zone the deploy would create.
    const recordable = (how: ZoneRecording) => zoneRecordable(project, how);
    const prepared = (entry: BrandedEntry) => {
      switch (entry.kind) {
        case "listed":
          return Effect.succeed<CheckedEntry>(entry);
        case "named":
          return Effect.map(
            recordable({
              kind: "fill",
              index: entry.index,
              name: entry.name,
              edit: recordZoneIdAt,
              zonesIn,
            }),
            (made): CheckedEntry => ({ ...entry, recordable: made }),
          );
      }
    };
    let prepare: PreparedZones;
    switch (branded.kind) {
      case "derived":
        prepare = {
          kind: "derived",
          recordable: yield* recordable(ENTRY_RECORDING),
        };
        break;
      case "linked":
        prepare = branded;
        break;
      case "listed":
        // In the file's order, one after another: the first entry that cannot be recorded is the one said.
        prepare = {
          kind: "listed",
          entries: yield* Effect.forEach(branded.entries, prepared),
        };
        break;
    }
    return {
      project,
      directory,
      directoryText: text,
      binding,
      zones: prepare,
    } satisfies AssetsChecked;
  });

/** Whether the project's file can take a pull zone, found out before anything is created; its failure is worded with the path as the person reads it. */
const zoneRecordable = (project: ScriptsProjectFile, how: ZoneRecording) =>
  prepareZoneRecording(project.file, how).pipe(
    Effect.mapError(
      (refused) =>
        new PullZoneNotRecordable({ ...refused, path: project.shown }),
    ),
  );

/** One pull zone the deploy sets up: one that exists, read and planned, or one to create and record. */
type Target =
  | {
      readonly kind: "existing";
      readonly plan: PullZonePlan;
    }
  | {
      readonly kind: "create";
      readonly name: PullZoneName;
      readonly recordable: ZoneRecordable;
    };

/** What was read of the account for a deploy with assets, and the plan made of it. */
interface AssetsRead {
  readonly zoneName: ZoneName;
  /** The storage zone and the sync planned on it; none when no zone has the name yet. */
  readonly standing: Option.Option<{
    readonly zone: StorageZone;
    readonly planned: PlannedSync;
  }>;
  readonly targets: Arr.NonEmptyReadonlyArray<Target>;
  /** The script's id, as storage's marker holds it. */
  readonly marked: MarkedScript;
  /** The script, as a rule names it. */
  readonly ruleScript: RuleScript;
  /** The script's id, when it was typed and is not the one the project's file names. */
  readonly typedId: Option.Option<ScriptId>;
  readonly plan: AssetsPlan;
}

/**
 * The reads of a deploy with assets, none of which writes, and the plan
 * of what they found: the storage zone's name (the account's id is asked
 * only when the configuration names no zone), the storage zone, each
 * listed pull zone in the file's order, and the sync when the storage
 * zone exists.
 *
 * `zones` is what is set up: what was prepared before the login, or the
 * zone a creation of this run answered, read by its id. Each is one target
 * at least.
 */
const readAssets = (given: {
  readonly checked: AssetsChecked;
  readonly zones: ZonesToSetUp;
  readonly script: Pick<Script, "id" | "name">;
  /** The script's id, when it was typed and is not the one the project's file names: a zone marked for another script is then said with the typed id. */
  readonly typedId: Option.Option<ScriptId>;
}) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const { checked, script } = given;
    // The file as the sentences name it.
    const path = checked.project.shown;
    const marked = yield* held(
      markedScriptFrom(script.id),
      "a script's id is not one a marker can hold",
    );
    const ruleScript = yield* held(
      ruleScriptFrom(script.id, script.name),
      "a script's id is not one a rule can run",
    );

    const zoneName = yield* Option.match(checked.binding, {
      onSome: (binding) => Effect.succeed(binding),
      onNone: () =>
        Effect.gen(function* () {
          const account = yield* Account;
          const accountId = yield* Effect.catchTag(
            account.id,
            "AccountIdMissing",
            () => Effect.fail(new DeployAccountIdMissing({ path })),
          );
          // The digest of the id's UTF-8 bytes, in hex: the id itself is in no name.
          const digest = yield* held(
            sha256From(
              createHash("sha256").update(accountId, "utf8").digest("hex"),
            ),
            "a SHA-256 was not 64 characters",
          );
          return yield* Either.match(derivedZoneName(digest, script.name), {
            onRight: (name) => Effect.succeed(name),
            onLeft: () =>
              Effect.fail(
                new AssetsNameNotDerived({
                  what: "storage zone",
                  script: script.name,
                  path,
                }),
              ),
          });
        }),
    });

    const storageZones = yield* StorageZones;
    const found = yield* Effect.catchTag(
      storageZones.byName(zoneName),
      "StorageZoneUnread",
      (unread) =>
        Effect.fail(
          new StorageZoneUnusable({
            zone: zoneName,
            missing: unread.missing,
            path,
          }),
        ),
    );
    const origin = Option.flatMap(found, (zone) =>
      storageOriginIdFrom(zone.id),
    );

    const pullZones = yield* PullZones;
    const planOf = (index: Option.Option<number>, id: PullZoneId) =>
      pullZones.byId(id, ruleScript).pipe(
        Effect.flatMap((zone) => pullZonePlan(zone, origin)),
        Effect.mapError((cause) => new EntryFailed({ index, id, path, cause })),
      );
    const targetsOf = (
      zones: ZonesToSetUp,
    ): Effect.Effect<
      Arr.NonEmptyReadonlyArray<Target>,
      EntryFailed | AssetsNameNotDerived
    > => {
      switch (zones.kind) {
        case "linked":
          return Effect.map(
            planOf(Option.none(), zones.zone),
            (plan): Arr.NonEmptyReadonlyArray<Target> => [
              { kind: "existing", plan },
            ],
          );
        case "derived":
          return Either.match(derivedPullZoneName(script.name), {
            onRight: (name) =>
              Effect.succeed<Arr.NonEmptyReadonlyArray<Target>>([
                { kind: "create", name, recordable: zones.recordable },
              ]),
            onLeft: () =>
              Effect.fail(
                new AssetsNameNotDerived({
                  what: "pull zone",
                  script: script.name,
                  path,
                }),
              ),
          });
        case "listed":
          // In the file's order, so the first entry that fails is the one said.
          return Effect.forEach(zones.entries, (entry) =>
            Effect.gen(function* () {
              switch (entry.kind) {
                case "named":
                  return {
                    kind: "create",
                    name: entry.name,
                    recordable: entry.recordable,
                  } satisfies Target;
                case "listed": {
                  const plan = yield* planOf(
                    Option.some(entry.index),
                    entry.id,
                  );
                  if (
                    Option.isSome(entry.label) &&
                    entry.label.value !== plan.zone.name
                  ) {
                    yield* output.warn(
                      `scripts.pullZones[${entry.index}] names pull zone ${entry.id} ${printableKey(entry.label.value)}; the API calls it ${printableKey(plan.zone.name)}.`,
                    );
                  }
                  return { kind: "existing", plan } satisfies Target;
                }
              }
            }),
          );
      }
    };
    const targets = yield* targetsOf(given.zones);

    const standing = yield* Effect.transposeMapOption(found, (zone) =>
      Effect.map(
        Progress.step("Reading assets...")(
          planZoneSync(accessTo(zone), checked.directory, marked),
        ).pipe(
          Effect.mapError(
            (cause) =>
              new AssetsPlanFailed({
                directory: checked.directoryText,
                zone: zoneName,
                path,
                typedId: given.typedId,
                created: false,
                cause,
              }),
          ),
        ),
        (planned) => ({ zone, planned }),
      ),
    );

    const plan = assetsPlan({
      storageZone: Option.match(standing, {
        onNone: () => ({ kind: "create", name: zoneName }),
        onSome: ({ zone }) => ({ kind: "use", id: zone.id, name: zone.name }),
      }),
      pullZones: targets.map((target): PullZonePlan | PullZoneToCreate =>
        target.kind === "existing"
          ? target.plan
          : { kind: "create", name: target.name },
      ),
      sync: Option.map(standing, ({ planned }) => ({
        uploads: planned.plan.upload.length,
        removals: planned.plan.remove.length,
        consent: planned.consent,
      })),
    });
    return {
      zoneName,
      standing,
      targets,
      marked,
      ruleScript,
      typedId: given.typedId,
      plan,
    } satisfies AssetsRead;
  });

/**
 * The one question of a deploy with assets. Its lines are printed on
 * stderr whenever something is asked, in every format: before the prompt,
 * alone under `--force`, and before the refusal when nobody can answer.
 *
 * `agreed` means the lines were shown and answered yes, by the person or
 * by `--force`; `nothing` that nothing was asked.
 */
const confirmAssets = (
  plan: AssetsPlan,
  path: string,
  args: Pick<DeployArgs, typeof ARG_FORCE> & Pick<GlobalArgs, "output">,
) =>
  Effect.gen(function* () {
    const lines = questionLines(plan.questions, path);
    if (lines.length === 0) return "nothing" as const;
    const output = yield* Output;
    yield* output.info(lines.join("\n"));
    if (args[ARG_FORCE] === true) return "agreed" as const;
    const interactivity = yield* Interactivity;
    if (!(yield* interactivity.canPrompt(args.output))) {
      return yield* Effect.fail(
        new ConfirmationNeedsForce({
          message: "This deploy needs a confirmation.",
          hint: "Pass --force to go ahead.",
        }),
      );
    }
    const prompt = yield* Prompt;
    return (yield* prompt.gate({ message: GO_AHEAD }))
      ? ("agreed" as const)
      : ("declined" as const);
  });

/** How many paths a list on stderr shows. */
const LISTED_PATHS = 20;

/** A list as it is printed: at most twenty of its lines, then how many more there are. */
const listed = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  lines.length > LISTED_PATHS
    ? [
        ...lines.slice(0, LISTED_PATHS),
        `… and ${lines.length - LISTED_PATHS} more`,
      ]
    : lines;

const zoneLack = (missing: PullZoneLack): string => {
  switch (missing) {
    case "id":
      return "its id is missing";
    case "name":
      return "its name is missing";
    case "hostname":
      return "its hostname is missing";
  }
};

/** A storage zone that was created and not read, as a sentence: the form with a cause, and the form of an add whose answer named no zone. */
const storageCreatedUnread = (failure: StorageZoneCreatedUnread): string =>
  Option.isSome(failure.cause)
    ? `Storage zone ${printableKey(failure.zone)} was created, and could not be read afterwards.`
    : `Storage zone ${printableKey(failure.zone)} was created, and the API's answer did not say which zone it is.`;

const STORAGE_FOUND_AGAIN =
  "Deploy again: a zone of that name is found and used.";

/** A pull zone that was created and not read, as a sentence. */
const pullZoneCreatedUnread = (failure: PullZoneCreatedUnread): string =>
  Option.isSome(failure.cause)
    ? `Pull zone ${printableKey(failure.zone)} was created, and could not be read afterwards.`
    : `Pull zone ${printableKey(failure.zone)} was created, and the list of pull zones does not show exactly one zone of that name serving from this storage zone.`;

const findOnDashboard = (path: string): string =>
  `Find it on the dashboard and add its id to scripts.pullZones in ${path}.`;

const lookOnDashboard = (path: string): string =>
  `Look for it on the dashboard; if it is there, add its id to scripts.pullZones in ${path}.`;

/** The warning for a pull zone that exists and is not in the file, with what to write by hand. One sentence for a zone created from an entry that has a name and for one written to a list with no entry: the failure does not say which, and beside a named entry the id is to take that entry's place, or the next deploy creates the zone again. */
const zoneNotRecordedLine = (
  failure: PullZoneNotRecorded,
  path: string,
): string =>
  `Pull zone ${failure.id} (${printableKey(failure.zone)}) was created, and its id was not written to ${path} (${zoneNotRecordedReason(failure.reason, "the deploy")}). List it in scripts.pullZones as { "id": ${failure.id} }, in place of any entry that has its name and no id.`;

/** The writes of a zone that worked, in few words: for the warning that says how far a zone got. */
const doneWords = (done: ReadonlyArray<PullZoneWrite>): string => {
  const rules = done.filter((write) => write.write === "rule").length;
  return [
    ...(done.some((write) => write.write === "origin") ? ["its origin"] : []),
    ...(rules === 0 ? [] : [rules === 1 ? "1 rule" : `${rules} rules`]),
  ].join(", ");
};

/** One write to a pull zone as the line that says it was made. */
const writeLine = (
  id: PullZoneId,
  write: PullZoneWrite,
  storageZone: ZoneName,
): string => {
  switch (write.write) {
    case "origin":
      return `Pull zone ${id}: origin set to storage zone ${printableKey(storageZone)}.`;
    case "rule": {
      const { step } = write;
      switch (step.action) {
        case "add":
          return `Pull zone ${id}: rule ${step.kind} added (script ${step.script.id}).`;
        case "update":
          return `Pull zone ${id}: rule ${step.kind} updated (script ${step.script.id}${Option.match(
            step.replaces,
            {
              onNone: () => "",
              onSome: (other) => `, was script ${other}`,
            },
          )}).`;
      }
    }
  }
};

/** A kind of rule as a sentence names it. */
const onKind = (kind: RuleKind): string => {
  switch (kind) {
    case "404":
      return "a 404";
    case "POST":
      return "POST";
  }
};

/** A path of the zone or of the directory as a line prints it: quoted, cut and escaped. */
const shown = (path: AssetPath): ShownName => shownName(path);

/** A count of files as a sentence says it: `1 file`, `2 files`. */
const files = (count: number): string =>
  count === 1 ? "1 file" : `${count} files`;

/** How many files a sync that stopped had uploaded by then, as a sentence says it: a floor, since an upload cut short may have arrived. With none it is said as none. */
const uploadedBefore = (count: number): string =>
  count === 0
    ? "No file had been uploaded"
    : `At least ${files(count)} had been uploaded`;

/** Whether a failure is that the API could not be reached: in text its own line is the fixed sentence of an unexpected error, with no hint, so what to do is said in the warning before it. */
const unreached = (failure: { readonly _tag: string }): boolean =>
  failure._tag === "ApiUnreachable";

/** A warning of one kind of kept file: one line, with the paths shown and how many there are. */
const keptLine = (sentence: string, paths: ReadonlyArray<string>): string =>
  `${sentence}: ${listed(paths).join(", ")} (${files(paths.length)}).`;

/**
 * A pull zone to create: created, said, recorded and said again, as one
 * region an interrupt does not cut, so that the id of a zone that exists
 * is written or its loss is said. Every line inside is guarded: what a
 * line does cannot undo what was done.
 */
const createRecordedZone = (
  target: Extract<Target, { kind: "create" }>,
  origin: StorageOriginId,
  script: RuleScript,
  path: string,
) => {
  if (!ZoneRecordable.is(target.recordable)) {
    return Effect.dieMessage(
      "deploy: a zone's recording was not made by prepareZoneRecording",
    );
  }
  return Effect.gen(function* () {
    const output = yield* Output;
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const zone = yield* Progress.step(
          `Creating pull zone ${printableKey(target.name)}...`,
        )(createPullZone(target.name, origin, script)).pipe(
          Effect.tapError((failure) =>
            said(() => {
              if (failure._tag === "PullZoneCreatedUnread") {
                return output.warn(
                  `${pullZoneCreatedUnread(failure)} ${findOnDashboard(path)}`,
                );
              }
              return writeFate(failure).kind === "unknown"
                ? output.warn(
                    `Pull zone ${printableKey(target.name)} may have been created. ${lookOnDashboard(path)}`,
                  )
                : Effect.void;
            }),
          ),
        );
        yield* said(() =>
          output.success(
            `Created pull zone ${printableKey(zone.name)} (${zone.id}).`,
          ),
        );
        const recorded = yield* Effect.either(
          Effect.flatMap(
            held(
              recordedZoneIdFrom(zone.id),
              "a pull zone's id is not one a configuration can list",
            ),
            (id) => recordZone(target.recordable, id, zone.name),
          ),
        );
        yield* said(() =>
          Either.match(recorded, {
            onRight: () =>
              output.success(
                `Wrote pull zone ${zone.id} to scripts.pullZones in ${path}.`,
              ),
            onLeft: (failure) =>
              output.warn(zoneNotRecordedLine(failure, path)),
          }),
        );
        return zone;
      }),
    );
  });
};

/** What a deploy with assets did, for the document and for the lines after the publish. */
interface AssetsDeployed {
  readonly pullZones: ReadonlyArray<DeployedPullZone>;
  readonly storageZone: DeployedStorageZone;
  readonly assets: Extract<DeployedAssets, { synced: true }>;
  /** The removals that failed, shown, for the lines that end the run. */
  readonly notRemoved: ReadonlyArray<ShownName>;
  readonly zoneName: ZoneName;
}

/**
 * Carry out a deploy's assets: the storage zone, the sync, then each pull
 * zone in the file's order, the first failure stopping the rest. The files
 * are synced before any pull zone is touched.
 *
 * `agreed` is whether the plan's questions were shown and answered yes. A
 * plan made after the question (the sync of a storage zone just created,
 * the plan of a pull zone just created) is never carried out as
 * consented: it has no reason, and one that appears is refused.
 */
const carryOutAssets = (given: {
  readonly checked: AssetsChecked;
  readonly read: AssetsRead;
  readonly agreed: boolean;
}) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const { checked, read, agreed } = given;
    // The file as the sentences name it.
    const path = checked.project.shown;
    const name = read.zoneName;
    const zoneShown = printableKey(name);

    let zone: StorageZone;
    let planned: PlannedSync;
    let consented: boolean;
    let zoneCreated = false;
    if (Option.isSome(read.standing)) {
      ({ zone, planned } = read.standing.value);
      consented = agreed;
    } else {
      zone = yield* Progress.step(`Creating storage zone ${zoneShown}...`)(
        createStorageZone(name, REGION),
      ).pipe(
        // What the failure leaves behind, with what to do, before the failure: in text an unreachable API prints no more than a fixed sentence.
        Effect.tapError((failure) => {
          if (failure._tag === "StorageZoneCreatedUnread") {
            return output.warn(
              `${storageCreatedUnread(failure)} ${STORAGE_FOUND_AGAIN}`,
            );
          }
          return writeFate(failure).kind === "unknown"
            ? output.warn(
                `Storage zone ${zoneShown} may have been created. ${STORAGE_FOUND_AGAIN}`,
              )
            : Effect.void;
        }),
        Effect.mapError((failure) =>
          failure._tag === "StorageZoneCreatedUnread"
            ? failure
            : new StorageZoneNotCreated({ zone: name, path, cause: failure }),
        ),
      );
      yield* output.success(`Created storage zone ${zoneShown}.`);
      zoneCreated = true;
      // Each step is held in a scope of its own, not wrapped with `Progress.step`, which gives no handle to end or relabel one: the first wait ends the reading step and starts the waiting step, and later waits relabel it.
      planned = yield* Effect.scoped(
        Effect.gen(function* () {
          const progress = yield* Progress;
          const outer = yield* Effect.scope;
          // A child of the enclosing scope: an interrupt before the `ensuring` below is attached still ends the step.
          const reading = yield* Scope.fork(
            outer,
            ExecutionStrategy.sequential,
          );
          yield* Scope.extend(progress.start("Reading assets..."), reading);
          let waiting: ProgressStep | undefined;
          return yield* planCreatedZoneSync(
            accessTo(zone),
            checked.directory,
            read.marked,
            (wait) =>
              Effect.gen(function* () {
                const label = `Waiting for the storage zone to accept its password (attempt ${wait.next}/${wait.attempts})...`;
                if (waiting !== undefined) return yield* waiting.relabel(label);
                // No spinner is live when the line is printed: a line written under one sticks to its frame, since under Bun `console.error` does not pass through the stream the spinner hooks.
                yield* Scope.close(reading, Exit.void);
                // Once, on stderr in every format: a spinner is silent off a terminal, and the wait would leave nothing in a log.
                yield* output.info(
                  `Storage zone ${zoneShown} does not accept its password yet. Trying again for up to ${Math.round(Duration.toSeconds(wait.total))}s.`,
                );
                waiting = yield* Scope.extend(progress.start(label), outer);
              }),
          ).pipe(Effect.ensuring(Scope.close(reading, Exit.void)));
        }),
      ).pipe(
        Effect.mapError(
          (cause) =>
            new AssetsPlanFailed({
              directory: checked.directoryText,
              zone: name,
              path,
              typedId: read.typedId,
              created: true,
              cause,
            }),
        ),
      );
      // Planned after the question: it has no reason, and one that appears is refused.
      consented = false;
    }
    // A zone this run created was said when it was created (`Created storage zone`): no failure below says it again.
    const { upload, remove } = planned.plan;
    const sync = carryOutSync(planned, { consented });
    const outcome: SyncOutcome = yield* (
      upload.length > 0
        ? Progress.step("Uploading assets...")(sync)
        : remove.length > 0
          ? Progress.step("Removing old assets...")(sync)
          : sync
    ).pipe(
      Effect.tapError((failure) =>
        failure._tag === "SyncStopped"
          ? output.warn(
              `${uploadedBefore(failure.accepted.length)}; nothing was removed.`,
            )
          : Effect.void,
      ),
      Effect.mapError((cause) => new AssetsSyncFailed({ zone: name, cause })),
    );
    if (outcome.failedUploads.length > 0) {
      for (const line of listed(
        outcome.failedUploads.map(
          (failed) => `${shown(failed.path)}: ${uploadFailure(failed)}`,
        ),
      )) {
        yield* output.dim(line);
      }
      return yield* Effect.fail(
        new AssetsNotUploaded({
          failed: outcome.failedUploads.length,
          planned: upload.length,
        }),
      );
    }
    if (outcome.unverified.length > 0) {
      for (const line of listed(outcome.unverified.map(shown))) {
        yield* output.dim(line);
      }
      return yield* Effect.fail(
        new AssetsNotVerified({ zone: name, count: outcome.unverified.length }),
      );
    }
    if (outcome.keptForFolding.length > 0) {
      yield* output.warn(
        keptLine(
          `Kept in storage zone ${zoneShown}, since each differs from an uploaded file only by case or Unicode form and removing it could remove that file`,
          outcome.keptForFolding.map(shown),
        ),
      );
    }
    if (outcome.keptAsDirectory.length > 0) {
      yield* output.warn(
        keptLine(
          `Kept in storage zone ${zoneShown}, since each is now the name of a directory of uploaded files`,
          outcome.keptAsDirectory.map(shown),
        ),
      );
    }
    if (outcome.foldedTogether.length > 0) {
      const groups = outcome.foldedTogether.length;
      yield* output.warn(
        `These files differ only by case or Unicode form, and storage may keep only one of each group: ${listed(
          outcome.foldedTogether.map((group) => group.map(shown).join(" and ")),
        ).join("; ")} (${groups === 1 ? "1 group" : `${groups} groups`}).`,
      );
    }
    // A removal that found nothing there left the zone without the file too.
    const removed = outcome.removed.length + outcome.alreadyGone.length;
    yield* output.success(
      `Assets: ${outcome.uploaded.length} uploaded, ${removed} removed, ${outcome.unchanged.length} unchanged.`,
    );

    const origin = yield* held(
      storageOriginIdFrom(zone.id),
      "a storage zone's id is not one a pull zone can serve from",
    );
    const done: Array<PullZoneOutcome & { readonly created: boolean }> = [];
    const stopped =
      (failed: AssetsStopped["zone"]) => (cause: AssetsStopped["cause"]) =>
        new AssetsStopped({
          zonesDone: done.map((outcome) => outcome.id),
          zone: failed,
          path,
          cause,
        });
    const setUp = (target: Target) =>
      Effect.gen(function* () {
        let plan: PullZonePlan;
        if (target.kind === "create") {
          const made: PullZone = yield* Effect.mapError(
            createRecordedZone(target, origin, read.ruleScript, path),
            stopped({ id: Option.none(), name: target.name }),
          );
          // No reason can be in it: its origin is this storage zone, and it has no rule.
          plan = yield* Effect.mapError(
            pullZonePlan(made, Option.some(origin)),
            stopped({ id: Option.some(made.id), name: made.name }),
          );
        } else {
          plan = target.plan;
        }
        const { id } = plan.zone;
        for (const kind of ["404", "POST"] as const) {
          const more = plan.duplicates.filter(
            (rule) => rule.kind === kind,
          ).length;
          if (more > 0) {
            yield* output.warn(
              `Pull zone ${id} has ${more} more ${more === 1 ? "rule" : "rules"} on ${onKind(kind)}, left as ${more === 1 ? "it is" : "they are"}.`,
            );
          }
        }
        const carriedOut = carryOutPullZone(plan, origin, {
          // A zone just created was planned after the question.
          consented: target.kind === "existing" && agreed,
        });
        // The step is shown only over a plan that writes: a zone that is set up already has nothing under way.
        const outcome = yield* (
          plan.origin === "use" && plan.rules.length === 0
            ? carriedOut
            : Progress.step(`Setting up pull zone ${id}...`)(carriedOut)
        ).pipe(
          Effect.mapError(
            stopped({ id: Option.some(id), name: plan.zone.name }),
          ),
        );
        for (const write of outcome.did) {
          yield* output.success(writeLine(id, write, name));
        }
        done.push({ ...outcome, created: target.kind === "create" });
      });
    // One after another, in the file's order: the first failure stops the rest.
    yield* Effect.forEach(read.targets, setUp, {
      concurrency: 1,
      discard: true,
    }).pipe(
      Effect.tapError((failure) =>
        Effect.gen(function* () {
          // A zone whose set-up the API could not be reached for fails with the fixed sentence in text, with no hint: what to do is said here.
          yield* output.warn(
            `The assets are synced; no code was uploaded.${failure.cause._tag === "PullZoneStopped" && unreached(failure.cause.cause) ? " Deploy again." : ""}`,
          );
          if (failure.zonesDone.length > 0) {
            yield* output.warn(
              `${failure.zonesDone.length === 1 ? "Pull zone" : "Pull zones"} set up before this: ${failure.zonesDone.join(", ")}.`,
            );
          }
          if (
            failure.cause._tag === "PullZoneStopped" &&
            failure.cause.done.length > 0
          ) {
            yield* output.warn(
              `Done on pull zone ${failure.cause.id} before this: ${doneWords(failure.cause.done)}.`,
            );
          }
        }),
      ),
    );

    return {
      pullZones: done.map((outcome) => ({
        id: outcome.id,
        name: outcome.name,
        hostname: hostnameUrl(outcome.hostname),
        created: outcome.created,
        originChanged: outcome.did.some((write) => write.write === "origin"),
      })),
      storageZone: { id: zone.id, name: zone.name, created: zoneCreated },
      assets: {
        synced: true,
        uploaded: outcome.uploaded.length,
        removed,
        unchanged: outcome.unchanged.length,
        notRemoved: outcome.failedRemovals.map((failed) => failed.path),
      },
      notRemoved: outcome.failedRemovals.map((failed) => shown(failed.path)),
      zoneName: name,
    } satisfies AssetsDeployed;
  });

/**
 * The zones to set up once the script is there, or that the script this
 * run created has no zone to serve its assets. `linked` is the linked zone
 * of a script this run created, as a configuration can list it.
 */
const zonesToSetUp = (
  prepared: PreparedZones,
  linked: Option.Option<RecordedZone>,
): ZonesToSetUp | { readonly kind: "no-linked-zone" } => {
  switch (prepared.kind) {
    case "derived":
    case "listed":
      return prepared;
    case "linked": {
      const target = prepared.after(linked);
      switch (target.kind) {
        case "no-linked-zone":
          return target;
        case "linked":
          // A recorded zone's id is a positive whole number, which a pull zone's id is.
          return { kind: "linked", zone: PullZoneId.make(target.zone.id) };
      }
    }
  }
};

/** What a deploy did with the assets: nothing, for a configuration without them; not synced; or synced, with what was done. */
type AssetsOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "not-synced" }
  | { readonly kind: "synced"; readonly done: AssetsDeployed };

/** The part of the document that says what became of the assets: one of its three shapes, in the order its keys are printed. */
const assetsPart = (outcome: AssetsOutcome): DeployedAssetsPart => {
  switch (outcome.kind) {
    case "none":
      return {};
    case "not-synced":
      return { assets: { synced: false } };
    case "synced":
      return {
        pullZones: outcome.done.pullZones,
        storageZone: outcome.done.storageZone,
        assets: outcome.done.assets,
      };
  }
};

/** `runDeploy`'s program. Its failures and services are read off it; what it answers is declared on `runDeploy`. */
const deploying = (
  args: DeployArgs & Pick<GlobalArgs, "output" | "verbose">,
  environment: () => Readonly<Record<string, string | undefined>>,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const given = args[ARG_ID];
    // The order of the checks is the command's own: the arguments, then the configuration, then the script, then the file, then the login.
    const idGiven =
      given === undefined
        ? Option.none()
        : Option.some(
            yield* Option.match(scriptIdFrom(given), {
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new InvalidScriptId({ given })),
            }),
          );
    // An empty file is no file, as for every text flag of the family.
    const fileGiven = Option.filter(
      yield* textFlag(ARG_FILE, args[ARG_FILE]),
      (text) => text !== "",
    );
    // The mode is the model's to say, once, for the script; the file follows the same configuration.
    const resolved = yield* resolveProjectScript(idGiven, {
      using: "always",
      file: "needed",
    });
    const { script: named, configuration } = resolved;
    // The script, when it exists already; none when the configuration names one to create, which is done after the file is read.
    let known: Option.Option<ScriptId>;
    let creation: Option.Option<
      ScriptCreation & { readonly configuration: ScriptsProjectFile }
    > = Option.none();
    if (named._tag === "named") {
      known = Option.some(named.id);
    } else {
      if (Option.isNone(named.creation) || named.remember === "here") {
        return yield* noScript(named, "deploy");
      }
      const project = named.remember.configuration;
      known = Option.none();
      creation = Option.some({
        ...named.creation.value,
        configuration: project,
      });
    }
    if (args.verbose && Option.isSome(configuration)) {
      yield* output.debug(`Configuration: ${configuration.value.shown}`);
    }
    const target = { file: fileTarget({ file: fileGiven, configuration }) };

    // What the configuration names is a mistake in the project's file when it is wrong, and is said as one, with the key; what was typed is read as it is.
    let source: {
      /** Where the file is. */
      readonly path: string;
      /** As the person would have typed it from where the command runs. */
      readonly file: string;
      /** The configuration file that named it, when none was typed, as the sentences name it. */
      readonly namedBy: Option.Option<string>;
    };
    // The file `main` names, as a sentence names it for a run given its file: escaped where it holds a character that is not seen. The result keeps the true path. The configuration file's own is its `shown`.
    const shown: (path: string) => string = Option.isSome(yield* boundConfig)
      ? printablePath
      : (path) => path;
    if (Option.isSome(configuration) && target.file.from === "main") {
      const project = configuration.value;
      const path = mainPath(project, target.file.main);
      source = {
        path,
        file: relative(project.from, path),
        namedBy: Option.some(project.shown),
      };
    } else if (target.file.from === "argument") {
      source = {
        path: resolve(target.file.path),
        file: target.file.path,
        namedBy: Option.none(),
      };
    } else {
      const config = yield* boundConfig;
      return yield* Effect.fail(
        Option.match(configuration, {
          onNone: () => new DeployFileNotGiven({ config }),
          onSome: (project) => new ScriptsMainMissing({ path: project.shown }),
        }),
      );
    }
    const { path, file, namedBy } = source;
    // What has the name, or the system's code when it will not say. For what the configuration names, only "nothing has that name" is "not found": any other refusal (a directory on the way that may not be entered, a link to itself) is said with its code. A typed file the system will not look at is "not found", as it always was.
    const found = yield* Effect.sync(() => look(() => statSync(path)));
    if ("code" in found) {
      if (Option.isSome(namedBy) && !ABSENT.has(found.code)) {
        return yield* Effect.fail(
          new ScriptsMainUnreadable({
            path: namedBy.value,
            main: shown(file),
            code: found.code,
          }),
        );
      }
      return yield* Effect.fail(
        new DeployFileMissing({
          file: Option.isSome(namedBy) ? shown(file) : file,
          looksLikeId:
            Option.isNone(namedBy) &&
            Option.isNone(idGiven) &&
            /^[1-9][0-9]*$/.test(file),
          namedBy,
        }),
      );
    }
    // A directory typed as the argument is there, and is refused when it is read. What the configuration names is held to a file before it is opened: a pipe would be waited on for ever.
    if (Option.isSome(namedBy)) {
      if (!found.facts.isFile()) {
        return yield* Effect.fail(
          new ScriptsMainNotAFile({
            path: namedBy.value,
            main: shown(file),
            what: found.facts.isDirectory()
              ? "a directory"
              : "something that is not a file",
          }),
        );
      }
    }
    const code = yield* Effect.tryPromise({
      try: () => Bun.file(path).text(),
      catch: (cause) =>
        Option.match(namedBy, {
          onNone: () =>
            new DeployFileUnreadable({
              reason: cause instanceof Error ? cause.message : String(cause),
            }),
          onSome: (configured) =>
            new ScriptsMainUnreadable({
              path: configured,
              main: shown(file),
              code: codeOf(cause),
            }),
        }),
    });

    // A script to create. Everything that can be refused here is refused before the login and before anything exists: the file could be read (above), the id can be recorded, the assets can be deployed, each zone can be recorded, and the flag was given.
    const recordable = yield* Effect.transposeMapOption(creation, (wanted) =>
      Effect.gen(function* () {
        const { configuration } = wanted;
        const config = yield* boundConfig;
        const prepared = yield* prepareRecording(configuration.file, {
          edit: recordId,
          idIn,
        }).pipe(
          // Worded from its own fields: the path the person reads is put in it here.
          Effect.mapError(
            (refused) =>
              new DeployIdNotRecordable({
                path: configuration.shown,
                reason: refused.reason,
                config,
              }),
          ),
        );
        return { ...wanted, prepared };
      }),
    );
    // The assets, when the configuration has them. With `--skip-publish` nothing of them is touched and nothing of them is checked.
    const assetsOf = Option.flatMap(configuration, (project) =>
      Option.map(project.assets, (assets): AssetsOf => ({ project, assets })),
    );
    // Which pull zones this run sets up, and what becomes of a new script's linked zone: asked of the model once, here. What is prepared now and what is done after the creation both switch on this answer.
    const zones = zonesOfRun({
      creates: Option.isSome(creation),
      assets: Option.filter(assetsOf, () => args[ARG_SKIP_PUBLISH] !== true),
      listed: Option.match(configuration, {
        onNone: (): ReadonlyArray<FileEntry> => [],
        onSome: (project) => project.pullZones,
      }),
    });
    let checked: Option.Option<AssetsChecked>;
    switch (zones.assets.kind) {
      case "not-deployed":
        checked = Option.none();
        break;
      case "derived":
      case "listed":
      case "linked":
        checked = Option.some(
          yield* checkAssets({
            zones: zones.assets,
            // The deployed file as a sentence names it, for a refusal that says the assets directory holds it.
            deployed: { path, file: shown(file) },
            environment,
          }),
        );
        break;
    }
    // The zone linked to the script this run creates is written to a file that lists none, with assets or without. Tried now, as the id's is, and its failure kept: a file that takes the id and not the zone never refuses the creation. The failure becomes a warning with the zone's id once the script exists, and the deploy goes on.
    let linkedRecordable: Option.Option<
      Either.Either<ZoneRecordable, PullZoneNotRecordable>
    >;
    switch (zones.linked.kind) {
      case "record":
        linkedRecordable = yield* Effect.transposeMapOption(
          recordable,
          (wanted) =>
            Effect.either(
              zoneRecordable(wanted.configuration, ENTRY_RECORDING),
            ),
        );
        break;
      case "leave":
      case "no-creation":
        linkedRecordable = Option.none();
        break;
    }
    if (Option.isSome(recordable) && args[ARG_FORCE] !== true) {
      const { name, kind, configuration } = recordable.value;
      return yield* Effect.fail(
        new ScriptCreationNeedsForce({
          name,
          kind,
          path: configuration.shown,
        }),
      );
    }
    yield* requireLogin;

    let id: ScriptId;
    let created: Option.Option<DeployCreated> = Option.none();
    /** The script as this run created it: its name is the API's, and its linked zone the one a deploy with assets sets up. */
    let made: Option.Option<Script> = Option.none();
    if (Option.isSome(recordable)) {
      const { name, kind, configuration, prepared } = recordable.value;
      const progress = yield* Progress;
      const config = yield* boundConfig;
      const creation = yield* createRecorded(
        prepared,
        { name, kind },
        {
          // The step is shown over the creation alone: it is gone when a line below is printed.
          creating: Effect.asVoid(
            progress.start(`Creating script ${printableKey(name)}...`),
          ),
          created: (script) =>
            output.success(
              `Created script ${printableKey(script.name)} (${script.id}).`,
            ),
          creationFailed: (failure) =>
            Option.match(creationMayHaveHappened(failure), {
              onNone: () => Effect.void,
              onSome: (why) =>
                output.warn(
                  `Script ${printableKey(name)} may have been created: ${why}. Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in ${configuration.shown} to its id before deploying again.`,
                ),
            }),
          recorded: () => output.success(wroteIdLine(configuration.shown)),
          notRecorded: (failure) =>
            output.warn(
              `The id of script ${printableKey(failure.name)} (${failure.id}) was not written to ${configuration.shown}.`,
            ),
        },
        Option.match(linkedRecordable, {
          onNone: () => undefined,
          onSome: (zone) => ({
            prepared: zone,
            zoneRecorded: (written: RecordedZone) =>
              output.success(wroteZoneLine(written.id, configuration.shown)),
            // A preparation that failed is said in its own words, by its own reason: the file did not change, it never took the zone.
            zoneNotRecorded: (failure: PullZoneNotRecorded) =>
              output.warn(zoneNotRecordedLine(failure, configuration.shown)),
          }),
        }),
      ).pipe(
        // Worded from their own fields: the path the person reads is put in them here.
        Effect.mapError((failure) => {
          switch (failure._tag) {
            case "ScriptCreatedNotRecorded":
              // The zone that would have followed the id is the use case's to say, and is in the failure already.
              return new DeployScriptNotRecorded({
                id: failure.id,
                name: failure.name,
                path: configuration.shown,
                reason: failure.reason,
                linkedZone: failure.linkedZone,
                config,
              });
            case "ScriptCreationUnread":
              return new DeployCreationUnread({
                name: failure.name,
                path: configuration.shown,
              });
            default:
              return failure;
          }
        }),
      );
      const linked = linkedZoneOf(creation.script);
      // Beside a list that has entries the linked zone is left alone: those entries are the script's zones, and nothing is appended to them.
      switch (zones.linked.kind) {
        case "leave": {
          const left = zones.linked.after(
            recordableLinkedZone(creation.script),
          );
          switch (left.kind) {
            case "left-alone":
              yield* output.warn(
                linkedZoneNotAddedLine(left.zone, configuration.shown),
              );
              break;
            case "nothing":
              break;
          }
          break;
        }
        case "record":
        case "no-creation":
          break;
      }
      id = creation.script.id;
      made = Option.some(creation.script);
      created = Option.some({
        id: creation.script.id,
        name: creation.script.name,
        type: kind,
        // As `create`'s document: null when the API answers no zone, the address as sent otherwise.
        hostname: Option.getOrNull(Option.map(linked, (zone) => zone.hostname)),
        configFile: configuration.path,
      });
    } else {
      // No script to create means one was resolved above: the model's two answers are the only ones. Said as a defect of this command, not thrown.
      id = yield* Option.match(known, {
        onSome: (resolved) => Effect.succeed(resolved),
        onNone: () =>
          Effect.dieMessage("deploy: neither a script nor one to create"),
      });
    }

    // The assets: read, asked about once, then the storage zone, the files and each pull zone, all before the code.
    const assetsDone = yield* Option.match(checked, {
      // Not deployed: a configuration without assets, or one whose assets `--skip-publish` leaves alone.
      onNone: () =>
        Effect.succeed<AssetsOutcome | Declined>(
          Option.isSome(assetsOf) ? { kind: "not-synced" } : { kind: "none" },
        ),
      onSome: (held) =>
        Effect.gen(function* () {
          const { project } = held;
          // In a run that created the script, with no zone listed, the one target is the zone the creation answered, whether or not it was written to the file.
          const toSetUp = zonesToSetUp(
            held.zones,
            Option.flatMap(made, recordableLinkedZone),
          );
          switch (toSetUp.kind) {
            case "no-linked-zone": {
              yield* output.warn(
                `The new script has no pull zone, so its assets were not deployed. Add a pull zone to scripts.pullZones in ${project.shown} and deploy again.`,
              );
              const outcome: AssetsOutcome | Declined = { kind: "not-synced" };
              return outcome;
            }
            case "derived":
            case "listed":
            case "linked": {
              // The script's name is the API's: the one this run's creation answered, or read now. A script the project's file names and the API does not have is said with the file that names it.
              const script = yield* Option.match(made, {
                onSome: (script) => Effect.succeed(script),
                onNone: () =>
                  onNamedScript(resolved)(
                    Effect.flatMap(ScriptRepository, (repository) =>
                      repository.get(id),
                    ),
                  ),
              });
              const read = yield* readAssets({
                checked: held,
                zones: toSetUp,
                script,
                // Typed, and another than the one the file names: only then is a zone marked for another script said with the typed id.
                typedId: Option.filter(idGiven, (typed) =>
                  Option.exists(
                    idIn(project.file.text),
                    (own) => own !== typed,
                  ),
                ),
              });
              const answer = yield* confirmAssets(
                read.plan,
                project.shown,
                args,
              );
              if (answer === "declined") {
                yield* output.log("Cancelled.");
                const outcome: AssetsOutcome | Declined = Declined;
                return outcome;
              }
              const done = yield* carryOutAssets({
                checked: held,
                read,
                agreed: answer === "agreed",
              });
              const outcome: AssetsOutcome | Declined = {
                kind: "synced",
                done,
              };
              return outcome;
            }
          }
        }),
    });
    if (assetsDone === Declined) return Declined;
    const synced = assetsDone.kind === "synced";

    // A script the project's file names and the API does not have is said with the file that names it.
    yield* onNamedScript(resolved)(
      Progress.step("Uploading code...")(uploadCode(id, code)),
    ).pipe(
      Effect.tapError((failure) =>
        synced
          ? output.warn(
              `The assets are synced; no code was uploaded.${unreached(failure) ? " Deploy again." : ""}`,
            )
          : Effect.void,
      ),
    );
    yield* output.success("Code uploaded.");

    const published = !args[ARG_SKIP_PUBLISH];
    if (published) {
      yield* Progress.step("Publishing...")(publishLatest(id)).pipe(
        Effect.tapError((failure) =>
          synced
            ? output.warn(
                `The assets are synced and the code is uploaded.${unreached(failure) ? " Deploy again." : ""}`,
              )
            : Effect.void,
        ),
        // After a sync the remedy is to deploy again, which the failure then says; without assets the failure is the publish's own, as it was.
        Effect.mapError((cause) =>
          synced ? new PublishFailedAfterSync({ cause }) : cause,
        ),
      );
      yield* output.success("Deployment published.");
    } else if (Option.isSome(assetsOf)) {
      yield* output.warn("Assets not synced: --skip-publish.");
    }
    // Built once, from the one value that says what became of the assets.
    const result: DeployResult = {
      id,
      file,
      published,
      ...Option.match(created, {
        onNone: () => ({}),
        onSome: (script) => ({ created: script }),
      }),
      ...assetsPart(assetsDone),
    };
    switch (assetsDone.kind) {
      case "synced": {
        // With assets the script is not read again: where it is live is where the zones set up answer, all of it on stderr. Under JSON it is not said, as for a deploy without assets: the document's PullZones holds each address.
        const { pullZones, notRemoved, zoneName } = assetsDone.done;
        if (args.output !== "json") {
          for (const zone of pullZones) {
            yield* output.info(`Live at: ${shownAddress(zone.hostname)}`);
          }
        }
        // Last, in every format: everything else was done, and the command exits 1.
        if (notRemoved.length > 0) {
          yield* output.error(
            `${files(notRemoved.length)} could not be removed from storage zone ${printableKey(zoneName)}:`,
          );
          for (const line of listed(notRemoved)) yield* output.dim(line);
          yield* output.info(
            `Deploy again to remove ${notRemoved.length === 1 ? "it" : "them"}.`,
          );
        }
        return result;
      }
      case "none":
      case "not-synced":
        break;
    }
    if (args.output === "json" || !published) return result;

    // Where it is live, for a person: the script is read for its pull zones only now, after the publish.
    const script = yield* Effect.flatMap(ScriptRepository, (repository) =>
      repository.get(id),
    );
    yield* printLiveAt(script, yield* zonesOf(script), args.verbose);
    return result;
  });

/** What a run of `deploy` can fail with, and the services it runs on: the program's own, as inferred. */
type Deploying = ReturnType<typeof deploying>;

/**
 * `scripts deploy`: what the command runs, and what its test runs on
 * in-memory services. It answers the document, or `Declined` for a run the
 * person said no to: `Cancelled.` is printed by then, nothing was done,
 * and the bridge prints no document and exits 0.
 *
 * `environment` is where `BUNNYNET_STORAGE_URL` is read, for a deploy
 * with assets: the process's own, unless a test hands in another.
 */
export const runDeploy = (
  args: DeployArgs & Pick<GlobalArgs, "output" | "verbose">,
  environment: () => Readonly<Record<string, string | undefined>> = () =>
    process.env,
): Effect.Effect<
  DeployResult | Declined,
  Effect.Effect.Error<Deploying>,
  Effect.Effect.Context<Deploying>
> => deploying(args, environment);

/** 1 when a removal failed: everything else was done and the result is printed in full. */
export const deployExitCode = (result: DeployResult): 0 | 1 =>
  result.assets?.synced === true && result.assets.notRemoved.length > 0 ? 1 : 0;

/** A sentence and its cause as one: the sentence's full stop gives way to a colon, and the cause follows as it reads. */
const becauseOf = (sentence: string, cause: string): string =>
  `${sentence.endsWith(".") ? sentence.slice(0, -1) : sentence}: ${cause}`;

/** A failure of the kit's inside a failure of the deploy's: the kit's own presentation (its status, its field, its exit code, its detail), with the deploy's sentence before the kit's, joined by a colon, and the deploy's hint before the kit's. */
const around = (
  sentence: string,
  cause: KitFailure | ScriptNotFound | PullZoneNotFound,
  hint?: string,
): ErrorPresentation => {
  const presented = failurePresentation(cause);
  const hints = [hint, presented.hint].filter((one) => one !== undefined);
  return {
    ...presented,
    message: becauseOf(sentence, presented.message),
    ...(hints.length === 0 ? {} : { hint: hints.join(" ") }),
  };
};

/** What gave the API another address, as a sentence names it. */
const movedBy = (
  by: Extract<EndpointRefusal, { kind: "api-elsewhere" }>["by"],
): string => {
  switch (by) {
    case "variable":
      return "BUNNYNET_API_URL";
    case "profile":
      return "the profile";
  }
};

/** Why no storage host may be reached, as the person reads it. */
const endpointRefused = (reason: EndpointRefusal): ErrorPresentation => {
  switch (reason.kind) {
    case "api-elsewhere":
      return {
        message: `Assets cannot be deployed while the API address is not the default (set by ${movedBy(reason.by)}).`,
        hint: "Deploy with the default API address.",
      };
    case "override-refused":
      return {
        message: `${STORAGE_URL_VARIABLE} must be http://127.0.0.1:<port> or http://[::1]:<port>, with nothing after the port.`,
        hint: "Unset it to use the storage hosts.",
      };
    case "profile-not-found":
      return failurePresentation(profileNotFound(reason.profile));
  }
};

/** Why a text is not an assets directory's, as the words after "must be a relative path inside the project". */
const directoryTextRefused = (what: DirectoryTextRefusal): string => {
  switch (what) {
    case "empty":
      return "it is empty";
    case "invisible-character":
      return "it holds an invisible or control character";
    case "ill-formed":
      return "it is not well-formed text";
    case "backslash":
      return 'it holds a "\\"; write "/" between directories';
    case "absolute":
      return "it starts with /";
    case "drive":
      return "it names a drive";
    case "parent":
      return 'it holds ".."';
    case "project-directory":
      return "it names the project's own directory";
    case "trailing-dot-or-space":
      return "a name in it ends with a dot or a space";
  }
};

/** What a storage zone the API answered lacks, as the words after a colon. */
const storageLack = (missing: ZoneLack): string => {
  switch (missing) {
    case "deleted":
      return "it is deleted";
    case "id":
    case "name":
    case "region":
    case "password":
      return `the API answered it without its ${missing}`;
  }
};

/** A storage zone the API answered that cannot be used, as a sentence. */
const storageZoneUnread = (zone: ZoneName, missing: ZoneLack): string => {
  switch (missing) {
    case "deleted":
      return `Storage zone ${printableKey(zone)} is deleted.`;
    case "id":
    case "name":
    case "region":
    case "password":
      return `Storage zone ${printableKey(zone)} could not be used: ${storageLack(missing)}.`;
  }
};

/** A failure of storage, for the zone it is about. The switch is whole: a failure added to the storage context does not compile until it has a sentence. */
const storageFailed = (
  failure: StorageFailure,
  zone: ZoneName,
): ErrorPresentation => {
  const name = printableKey(zone);
  switch (failure._tag) {
    case "ZonePasswordRefused":
      return { message: `Storage zone ${name} refused its password.` };
    case "StorageRefused":
      return {
        message: `Storage answered ${failure.status} for zone ${name}.`,
      };
    case "StorageUnreachable":
      return {
        message: `Storage could not be reached for zone ${name} (${failure.code}).`,
      };
    case "StorageAnswerUnread":
      return {
        message: `Storage's answer for zone ${name} could not be read.`,
      };
    case "StorageRegionUnsupported":
      return {
        message: `Storage zone ${name} is in a region this version cannot reach (${failure.region}).`,
      };
    case "StoredListingTooLarge":
      return {
        message: `Storage zone ${name} holds more files or directories than a sync can list.`,
      };
    case "StoredNameRefused":
      return {
        message: `Storage zone ${name} holds a name the sync cannot handle, in ${Option.match(
          failure.directory,
          { onNone: () => "its root", onSome: shown },
        )}: ${failure.name}.`,
        hint: "Remove it from the zone.",
      };
    case "StorageEndpointRefused":
      return endpointRefused(failure.reason);
  }
};

/** A path below the assets directory, as a sentence names it: the directory, then the path, shown as one. */
const below = (directory: string, path: Option.Option<AssetPath>): string =>
  Option.match(path, {
    onNone: () => directory,
    onSome: (held) => shownName(`${directory}/${held}`),
  });

/** A failure of the walk of the assets directory. The switch is whole. */
const assetsFailed = (
  failure: AssetsFailure,
  directory: string,
): ErrorPresentation => {
  switch (failure._tag) {
    case "AssetsTooMany":
      return {
        message: `${directory} holds more than ${LOCAL_FILES_LIMIT} files.`,
      };
    case "AssetNameRefused":
      return {
        message: `${failure.name} in ${below(directory, failure.directory)} has a name storage cannot hold.`,
      };
    case "AssetLinkRefused":
      return {
        message: `${below(directory, failure.path)} is a symbolic link.`,
        hint: "Assets are not followed through links.",
      };
    case "AssetNotAFile":
      return {
        message: `${below(directory, Option.some(failure.path))} is not a file.`,
      };
    case "AssetsUnreadable":
      return {
        message: `${below(directory, failure.path)} could not be read (${failure.code}).`,
      };
    case "AssetChanged":
      return {
        message: `${below(directory, Option.some(failure.path))} changed while it was being read.`,
      };
  }
};

/** Why one upload failed, in a few words and without the zone's name: what follows the path on its line. The switch is whole. */
const uploadFailure = ({ failure }: FailedUpload): string => {
  switch (failure._tag) {
    case "StorageRefused":
      return `refused by storage (${failure.status})`;
    case "StorageUnreachable":
      return "storage could not be reached";
    case "ZonePasswordRefused":
      return "the zone's password was refused";
    case "AssetChanged":
      return "changed while it was being uploaded";
    case "AssetsUnreadable":
      return failure.code === "ENOENT"
        ? "no longer there"
        : `could not be read (${failure.code})`;
    case "AssetLinkRefused":
      return "a symbolic link";
    case "AssetNotAFile":
      return "not a file";
    case "AssetNameRefused":
      return "its name is one storage cannot hold";
    case "AssetsTooMany":
      return "the directory holds too many files";
    case "StorageAnswerUnread":
      return "storage's answer could not be read";
    case "StorageRegionUnsupported":
      return "the zone's region cannot be reached";
    case "StoredListingTooLarge":
      return "the zone holds more than a sync can list";
    case "StoredNameRefused":
      return "the zone holds a name the sync cannot handle";
    case "StorageEndpointRefused":
      return "storage may not be reached in this run";
  }
};

/** What of a sync was not consented to, in words. */
const syncReason = (reason: ConsentReason): string => {
  switch (reason) {
    case "unmarked-zone-with-files":
      return "it is not marked for this script and holds files";
    case "removes-everything":
      return "the sync would remove every file and upload none";
  }
};

/** What of a pull zone's plan was not consented to, in words. */
const zoneReason = (reason: PullZoneConsentReason): string => {
  switch (reason.reason) {
    case "repoints":
      return "its origin would be replaced";
    case "replaces-rule":
      return `its ${reason.kind} rule runs script ${reason.otherScript}`;
  }
};

/** A pull zone as a sentence names it: its id and the API's name, or the name alone for one that has no id yet. */
const zoneNamed = (zone: AssetsStopped["zone"]): string =>
  Option.match(zone.id, {
    onNone: () => printableKey(zone.name),
    onSome: (id) => `${id} (${printableKey(zone.name)})`,
  });

/** A listed pull zone as a sentence names it: its id, and the entry of the configuration that lists it. */
const entryNamed = (failure: EntryFailed): string =>
  `Pull zone ${failure.id} (${Option.match(failure.index, {
    onNone: () => "linked to the new script",
    onSome: (index) => `scripts.pullZones[${index}] in ${failure.path}`,
  })})`;

/** A pull zone created and not read, as the person reads it. The context's own failures have their own words and no status; the kit's keeps its presentation. */
const createdUnread = (
  failure: PullZoneCreatedUnread,
  path: string,
): ErrorPresentation => {
  const sentence = pullZoneCreatedUnread(failure);
  const hint = findOnDashboard(path);
  if (Option.isNone(failure.cause)) return { message: sentence, hint };
  const cause = failure.cause.value;
  switch (cause._tag) {
    case "PullZoneUnread":
      return {
        message: becauseOf(sentence, `${zoneLack(cause.missing)}.`),
        hint,
      };
    case "RuleUnreadable":
      return {
        message: becauseOf(
          sentence,
          "one of its edge rules could not be read.",
        ),
        hint,
      };
    case "NotLoggedIn":
    case "ProfileNotFound":
    case "ApiInputRejected":
    case "ApiRejected":
    case "ApiGarbled":
    case "ApiDrift":
    case "ApiUnreachable":
      return around(sentence, cause, hint);
  }
};

/** How the failures of `deploy` read, beside the family's. */
export const deployErrors = {
  ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
    message: failure.message,
    hint: failure.hint,
  }),
  // The question is a gate: left without an answer, the deploy did nothing.
  PromptUnanswered: {
    message: "This deploy needs a confirmation.",
    hint: "Pass --force to go ahead.",
  },
  AssetsDirectoryUnusable: (
    failure: AssetsDirectoryUnusable,
  ): ErrorPresentation => {
    const { path, reason } = failure;
    const key = `scripts.assets.directory in ${path}`;
    switch (reason.kind) {
      case "grammar":
        return {
          message: `${key} must be a relative path inside the project: ${directoryTextRefused(reason.what)}.`,
        };
      case "unreadable":
        return {
          message: `${reason.directory} (${key}) could not be read (${reason.code}).`,
        };
      case "judged": {
        const named = `${reason.directory} (${key})`;
        const { refusal } = reason;
        switch (refusal.kind) {
          case "holds-main":
            return {
              message: `${key} holds the script's own file (${reason.main}).`,
              hint: "Point it at a directory that holds only what is to be public.",
            };
          case "main-not-placed":
            return {
              message: `Could not tell whether ${key} holds the script's own file (${reason.main}).`,
              hint: "Deploy a file whose path has no backslash, from inside the project.",
            };
          case "link":
            return {
              message: `${named} is reached through a symbolic link: ${
                refusal.at.length === 0
                  ? "the project's directory"
                  : refusal.at.join("/")
              }.`,
              hint: "Name the directory itself.",
            };
          case "not-a-directory":
            return { message: `${named} is not a directory.` };
          case "absent":
            return {
              message: `${named} was not found.`,
              hint: "Build the project first, or correct the path.",
            };
        }
      }
    }
  },
  StorageEndpointRefused: (failure: StorageEndpointRefused) =>
    endpointRefused(failure.reason),
  // Only for a zone the deploy itself would create for its assets. The zone linked to a script the run creates never refuses: its failure is kept, and said as a warning.
  PullZoneNotRecordable: (
    failure: PullZoneNotRecordable,
  ): ErrorPresentation => {
    const { reason } = failure;
    const message = `${failure.path} cannot take a pull zone's id (${notRecordableReason(reason)}); nothing was created.`;
    switch (reason.kind) {
      case "unavailable":
        return {
          message,
          hint: "Make the file writable, or list a pull zone by its id in scripts.pullZones.",
        };
      case "edit":
        return {
          message,
          hint: "Move the comment that follows the last key of the scripts section, or list a pull zone by its id in scripts.pullZones.",
        };
    }
  },
  AssetsNameNotDerived: (failure: AssetsNameNotDerived): ErrorPresentation => {
    const name = printableKey(failure.script);
    switch (failure.what) {
      case "storage zone":
        return {
          message: `No storage zone name can be made from the script's name ${name}.`,
          hint: `Set scripts.assets.binding in ${failure.path}.`,
        };
      case "pull zone":
        return {
          message: `No pull zone name can be made from the script's name ${name}.`,
          hint: `Add an entry with a name to scripts.pullZones in ${failure.path}.`,
        };
    }
  },
  DeployAccountIdMissing: (failure: DeployAccountIdMissing) => ({
    message:
      "The account's id could not be read, and the storage zone's default name needs it.",
    hint: `Set scripts.assets.binding in ${failure.path}.`,
  }),
  StorageZoneUnusable: (failure: StorageZoneUnusable) => ({
    message: storageZoneUnread(failure.zone, failure.missing),
    hint: `Set scripts.assets.binding in ${failure.path} to another name.`,
  }),
  EntryFailed: (failure: EntryFailed): ErrorPresentation => {
    const { cause } = failure;
    const notSetUp = (why: string) => ({
      message: `${entryNamed(failure)} could not be set up: ${why}.`,
    });
    switch (cause._tag) {
      case "PullZoneNotFound":
        return {
          ...failurePresentation(cause),
          message: `${entryNamed(failure)} was not found.`,
          hint: "Remove the entry, or correct its id.",
        };
      case "PullZoneUnread":
        return notSetUp(zoneLack(cause.missing));
      case "RuleUnreadable":
        return notSetUp("one of its edge rules could not be read");
      case "RuleReadOnly":
        return notSetUp("an edge rule that would change is read-only");
      case "NotLoggedIn":
      case "ProfileNotFound":
      case "ApiInputRejected":
      case "ApiRejected":
      case "ApiGarbled":
      case "ApiDrift":
      case "ApiUnreachable":
        return around(`${entryNamed(failure)} could not be read.`, cause);
    }
  },
  AssetsPlanFailed: (failure: AssetsPlanFailed): ErrorPresentation => {
    const { cause, zone, directory, path, typedId, created } = failure;
    switch (cause._tag) {
      case "ZoneMarkedForAnother":
        // With an id typed that is not the file's, the sentence says what is known and no more: the zone is marked for a script that is not the typed one. Whose assets it holds is not said, since the marker's script is not kept: it may be the file's script or a third. Deleting the marker is not a remedy to offer to someone who may have typed the wrong id. How the id was typed, as `[id]` or as `--id`, does not reach the command, so the words fit both.
        return Option.match(typedId, {
          onSome: (typed) => ({
            message: `Storage zone ${printableKey(zone)} is marked for a script other than ${typed}, the id given.`,
            hint: "Deploy without that id: the storage zone a project names serves one script.",
          }),
          onNone: () => ({
            message: `Storage zone ${printableKey(zone)} holds the assets of another script.`,
            hint: `Set scripts.assets.binding in ${path} to another name. If the zone is meant for this script, delete .bunny/assets.json from it.`,
          }),
        });
      case "ZoneMarkerUnreadable":
        return {
          message: `Storage zone ${printableKey(zone)} has a marker (.bunny/assets.json) that could not be read.`,
          hint: "If the zone is meant for this script, delete that file from it.",
        };
      case "AssetsTooMany":
      case "AssetNameRefused":
      case "AssetLinkRefused":
      case "AssetNotAFile":
      case "AssetsUnreadable":
      case "AssetChanged":
        return assetsFailed(cause, directory);
      // Deploying again gets past these four on a zone this run created: the zone is found by name and read again.
      case "ZonePasswordRefused":
      case "StorageRefused":
      case "StorageUnreachable":
      case "StorageAnswerUnread": {
        const failed = storageFailed(cause, zone);
        if (!created) return failed;
        return {
          ...failed,
          hint:
            failed.hint === undefined
              ? STORAGE_FOUND_AGAIN
              : `${STORAGE_FOUND_AGAIN} ${failed.hint}`,
        };
      }
      case "StorageRegionUnsupported":
      case "StoredListingTooLarge":
      case "StoredNameRefused":
      case "StorageEndpointRefused":
        return storageFailed(cause, zone);
    }
  },
  StorageZoneNotCreated: (
    failure: StorageZoneNotCreated,
  ): ErrorPresentation => {
    const name = printableKey(failure.zone);
    switch (writeFate(failure.cause).kind) {
      case "not-sent":
        return around(`Storage zone ${name} was not created.`, failure.cause);
      case "refused":
        return around(
          `Storage zone ${name} was not created.`,
          failure.cause,
          `Set scripts.assets.binding in ${failure.path} to another name: that one is taken, or was by a zone since deleted.`,
        );
      case "unknown":
        return around(
          `Storage zone ${name} may have been created.`,
          failure.cause,
          STORAGE_FOUND_AGAIN,
        );
    }
  },
  StorageZoneCreatedUnread: (
    failure: StorageZoneCreatedUnread,
  ): ErrorPresentation => {
    const sentence = storageCreatedUnread(failure);
    if (Option.isNone(failure.cause)) {
      return { message: sentence, hint: STORAGE_FOUND_AGAIN };
    }
    const cause = failure.cause.value;
    // The context's own failure has its own sentence, and no status; the kit's keeps its presentation.
    switch (cause._tag) {
      case "StorageZoneUnread":
        return {
          // The zone is named once: what it lacks follows the colon, as for a pull zone.
          message: becauseOf(sentence, `${storageLack(cause.missing)}.`),
          hint: STORAGE_FOUND_AGAIN,
        };
      case "NotLoggedIn":
      case "ProfileNotFound":
      case "ApiInputRejected":
      case "ApiRejected":
      case "ApiGarbled":
      case "ApiDrift":
      case "ApiUnreachable":
        return around(sentence, cause, STORAGE_FOUND_AGAIN);
    }
  },
  AssetsSyncFailed: (failure: AssetsSyncFailed): ErrorPresentation => {
    const { cause, zone } = failure;
    switch (cause._tag) {
      case "SyncNotConsented":
        return {
          message: `Storage zone ${printableKey(zone)} is not as it was when the deploy was confirmed: ${cause.reasons.map(syncReason).join("; ")}.`,
          hint: "Deploy again.",
        };
      case "SyncStopped": {
        const stopped = storageFailed(cause.cause, zone);
        const again = "Deploy again: only what differs is uploaded.";
        return {
          message: becauseOf("The assets were not synced.", stopped.message),
          hint: stopped.hint === undefined ? again : `${again} ${stopped.hint}`,
        };
      }
    }
  },
  AssetsNotUploaded: (failure: AssetsNotUploaded) => ({
    message: `${failure.failed} of ${files(failure.planned)} ${failure.failed === 1 ? "was" : "were"} not uploaded; nothing was removed.`,
    hint: "Deploy again.",
  }),
  AssetsNotVerified: (failure: AssetsNotVerified) => ({
    message: `${failure.count === 1 ? "1 uploaded file is" : `${failure.count} uploaded files are`} not in storage zone ${printableKey(failure.zone)} as sent; nothing was removed.`,
    hint: "Deploy again.",
  }),
  AssetsStopped: (failure: AssetsStopped): ErrorPresentation => {
    const { cause, zone, path } = failure;
    const named = zoneNamed(zone);
    switch (cause._tag) {
      case "PullZoneStopped":
        return around(
          `Pull zone ${named} was not fully set up.`,
          cause.cause,
          "Deploy again.",
        );
      case "PullZoneNotConsented":
        return {
          message: `Pull zone ${named} is not as it was when the deploy was confirmed: ${cause.reasons.map(zoneReason).join("; ")}.`,
          hint: "Deploy again.",
        };
      case "RuleReadOnly":
        return {
          message: `Pull zone ${named} could not be set up: an edge rule that would change is read-only.`,
        };
      case "PullZoneCreatedUnread":
        return createdUnread(cause, path);
      case "NotLoggedIn":
      case "ProfileNotFound":
      case "ApiInputRejected":
      case "ApiRejected":
      case "ApiGarbled":
      case "ApiDrift":
      case "ApiUnreachable":
        switch (writeFate(cause).kind) {
          case "not-sent":
            return around(`Pull zone ${named} was not created.`, cause);
          case "refused":
            return around(
              `Pull zone ${named} was not created.`,
              cause,
              `If a pull zone of the account has that name, list it by its id in scripts.pullZones in ${path}; otherwise set "pullZones": [{ "name": "<another name>" }] there.`,
            );
          case "unknown":
            return around(
              `Pull zone ${named} may have been created.`,
              cause,
              lookOnDashboard(path),
            );
        }
    }
  },
  PublishFailedAfterSync: (failure: PublishFailedAfterSync) => {
    const presented = failurePresentation(failure.cause);
    return {
      ...presented,
      hint:
        presented.hint === undefined
          ? "Deploy again."
          : `Deploy again. ${presented.hint}`,
    };
  },
  DeployFileMissing: (failure: DeployFileMissing) => ({
    message: `File not found: ${failure.file}`,
    ...(failure.looksLikeId
      ? {
          hint: `To deploy to script ${failure.file}, pass it as --id ${failure.file}.`,
        }
      : Option.match(failure.namedBy, {
          onNone: () => ({}),
          onSome: (path) => ({ hint: `Named by scripts.main in ${path}.` }),
        })),
  }),
  ScriptsMainNotAFile: (failure: ScriptsMainNotAFile) => ({
    message: `scripts.main in ${failure.path} names ${failure.what}: ${failure.main}`,
    hint: "Name the built file.",
  }),
  ScriptsMainUnreadable: (failure: ScriptsMainUnreadable) => ({
    message: `Could not read ${failure.main} (${failure.code}).`,
    hint: `Named by scripts.main in ${failure.path}.`,
  }),
  DeployFileNotGiven: (failure: DeployFileNotGiven) => ({
    message: "No file to deploy.",
    hint: `Pass the built file, or name it as scripts.main in ${shownConfig(failure.config, "bunny.jsonc")}.`,
  }),
  ScriptCreationNeedsForce: (failure: ScriptCreationNeedsForce) => ({
    message: `${failure.path} names script ${printableKey(failure.name)}, which has no id: deploying would create a new ${failure.kind} script and a pull zone.`,
    hint: "Pass --force to create them, or set scripts.id to deploy to an existing script.",
  }),
  ScriptIdNotRecordable: (
    failure: DeployIdNotRecordable,
  ): ErrorPresentation => {
    const { reason } = failure;
    // The one remedy of a run given its file that does not carry `--config`, on purpose: `create --config` would judge this same file and refuse it for the same reason, so the script is created unrecorded (`--no-link`) and its id set by hand in the file named.
    const create = Option.isSome(failure.config)
      ? `create the script with \`bunny scripts create --no-link\` and set scripts.id in ${failure.path} by hand.`
      : "create the script with `bunny scripts create` and set scripts.id by hand.";
    switch (reason.kind) {
      case "unavailable":
        return {
          message: `${failure.path} cannot be written to (${reason.code}), and the id of the script to create has to be written there. Nothing was created.`,
          hint: `Make the file writable, or ${create}`,
        };
      case "edit":
        return {
          message: `Could not work out where to add scripts.id in ${failure.path}, so nothing was created.`,
          hint: `Put the opening brace of "scripts" on a line with no comment that continues below it, or ${create}`,
        };
    }
  },
  ScriptCreatedNotRecorded: (
    failure: DeployScriptNotRecorded,
  ): ErrorPresentation => {
    const made = `Created script ${printableKey(failure.name)} (${failure.id})`;
    // With a linked zone that was to follow the id, both are to be added by hand: the zone was not attempted, and a deploy with assets would create another beside it. Which zone that is, is the use case's word.
    const { reason } = failure;
    const keys = Option.match(failure.linkedZone, {
      onNone: () => `"id": ${failure.id}`,
      onSome: (zone) =>
        `"id": ${failure.id} and "pullZones": [{ "id": ${zone} }]`,
    });
    const without = Option.match(failure.linkedZone, {
      onNone: () => "Without it, deploy --force creates another script.",
      onSome: () => "Without the id, deploy --force creates another script.",
    });
    const add = `Add ${keys} to the scripts section of ${failure.path}, then deploy again. ${without}`;
    switch (reason.kind) {
      case "unavailable":
        return {
          message: `${made}, but could not write its id to ${failure.path} (${reason.code}).`,
          hint: `Check ${failure.path} first: a write that failed midway can leave it damaged. ${add}`,
        };
      case "gone":
        return {
          message: `${made}, but could not write its id to ${failure.path}: the file is no longer there.`,
          hint: `${putBackWithKeys(failure.path, keys)}, then deploy again. ${without}`,
        };
      case "changed":
        return {
          message: `${made}, but could not write its id to ${failure.path}: the file changed during the deploy.`,
          hint: add,
        };
      case "has-id":
        return {
          message: `${made}, and ${failure.path} now names script ${reason.found}.`,
          // Under --config the command names the file, and a placeholder for the id: which script is kept is the person's to say.
          hint: Option.isSome(failure.config)
            ? `Two scripts may exist. Keep the id you want in ${failure.path}; \`bunny scripts delete <other id>${configSuffix(failure.config)}\` removes the other script; look for its pull zone too.`
            : `Two scripts may exist. Keep the id you want in ${failure.path}; \`bunny scripts delete\` removes the other script; look for its pull zone too.`,
        };
      // A preparation that had failed and was kept. `deploy` never has one: it creates only with a file found fit (`createRecorded` takes the recordable itself). The arm is here because the reason is the use case's, and is said as the write that was not made.
      case "not-recordable":
        return {
          message: `${made}, but could not write its id to ${failure.path} (${notRecordableReason(reason.why)}).`,
          hint: add,
        };
    }
  },
  // `create`'s own entry for the port's failure speaks of creating again; here the remedy is the id in the file, which is named as the person reads it.
  DeployCreationUnread: (failure: DeployCreationUnread) => ({
    message: `bunny.net answered the creation of ${printableKey(failure.name)} with success, in a form this version of the CLI cannot read: the script may exist.`,
    hint: `Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in ${failure.path} to its id.`,
  }),
  ScriptsMainMissing: (failure: ScriptsMainMissing) => ({
    message: `${failure.path} names no file to deploy.`,
    hint: "Set scripts.main in it, or pass the built file.",
  }),
  // An unexpected error: the fixed sentence in text, the system's reason under JSON and --verbose, exit 2.
  DeployFileUnreadable: (failure: DeployFileUnreadable) => ({
    message: failure.reason,
    unexpected: true as const,
  }),
};

/**
 * Deploy code to an Edge Script.
 *
 * Reads the specified file and uploads it as the script code. Publishes
 * the deployment as a live release by default. Use `--skip-publish` to
 * upload code without publishing.
 *
 * A project whose `bunny.jsonc` has a `scripts` section is deployed from
 * it alone: the script is `scripts.id` and the file `scripts.main`, an
 * argument winning over each, and nothing under `.bunny/` is read. Any
 * other project is deployed from its link, and needs the file.
 *
 * A section with a `name` and no `id` names a script to create. With
 * `--force` it is created with a pull zone, its id is written into that
 * `bunny.jsonc`, and the code is deployed to it; without, nothing is
 * created and the command says so.
 *
 * A section with `assets` also has a directory synced to a storage zone
 * and the script's pull zones set up to serve it, before the code is
 * uploaded. What would create or change a zone is asked about once;
 * `--force` answers yes.
 *
 * @example
 * ```bash
 * # Deploy and publish
 * bunny scripts deploy dist/index.js
 *
 * # Deploy the script and the file bunny.jsonc names
 * bunny scripts deploy
 *
 * # The same file, to another script
 * bunny scripts deploy --id 12345
 *
 * # Create the script bunny.jsonc names (a name, no id), then deploy
 * bunny scripts deploy --force
 *
 * # Deploy without publishing
 * bunny scripts deploy dist/index.js --skip-publish
 *
 * # Deploy to a specific script
 * bunny scripts deploy dist/index.js 12345
 * ```
 */
export const scriptsDeployCommand = scripts.flow<DeployArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts deploy dist/index.js", "Deploy and publish"],
    ["$0 scripts deploy", "Deploy what bunny.jsonc names"],
    ["$0 scripts deploy --id 12345", "The same file, to another script"],
    [
      "$0 scripts deploy --force",
      "Create the script bunny.jsonc names, then deploy",
    ],
    [
      "$0 scripts deploy dist/index.js --skip-publish",
      "Deploy without publishing",
    ],
    ["$0 scripts deploy dist/index.js 12345", "Deploy to a specific script"],
  ],

  builder: (yargs) =>
    configOption(
      yargs
        .positional(ARG_FILE, {
          type: "string",
          describe: ARG_FILE_DESCRIPTION,
        })
        .positional(ARG_ID, {
          type: "number",
          describe: ARG_ID_DESCRIPTION,
        })
        .option(ARG_SKIP_PUBLISH, {
          type: "boolean",
          describe: ARG_SKIP_PUBLISH_DESCRIPTION,
        })
        .option(ARG_FORCE, {
          alias: ARG_FORCE_ALIAS,
          type: "boolean",
          describe: ARG_FORCE_DESCRIPTION,
        }),
      "use",
    ),

  run: runDeploy,

  // A run the person declined never reaches this: `flow` prints no document for `Declined`.
  json: (result: DeployResult) => result,

  exitCode: deployExitCode,

  errors: deployErrors,
});
