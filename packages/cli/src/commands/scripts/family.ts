import type {
  ProjectFileUnavailable,
  UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import {
  type NoLinkedScript,
  projectLayer,
  type ScriptNotFound,
  scriptingLayer,
} from "@bunny.net/scripting";
import {
  type PullZoneNotFound,
  pullZoneLayer,
} from "@bunny.net/scripting/pullzone";
import {
  localAssetsLayer,
  storageLayer,
  storageZonesLayer,
} from "@bunny.net/scripting/storage";
import { Data, Effect, Layer } from "effect";
import {
  DnsResolverLive,
  TlsProbeLive,
} from "@/commands/scripts/domains/live.ts";
import { bunnyDnsLive } from "@/commands/scripts/hostnames/index.ts";
import {
  type SharedFailure,
  sharedErrorsFor,
} from "@/core/effect/api-failures.ts";
import { accountAccess, BUNNY_API_URL } from "@/core/effect/credential.ts";
import {
  type ErrorPresentation,
  effectCommands,
  messageOf,
  presentedBy,
} from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";
import { configFlagErrors, projectConfigFlag } from "./config-flag.ts";
import { scriptsConfigErrors } from "./project-config.ts";
import {
  type ConfiguredScriptNotFound,
  projectScriptErrors,
} from "./project-script.ts";
import { storageEndpoint } from "./storage-endpoint.ts";
import { flagGivenTwiceError } from "./text-flag.ts";

/** The id given for a script is not one a script can have. Nothing was asked of the API. */
export class InvalidScriptId extends Data.TaggedError("InvalidScriptId")<{
  readonly given: number;
}> {}

/** The picker has nothing to offer: the account holds no script this family lists. */
export class NoScriptsToPick extends Data.TaggedError("NoScriptsToPick") {}

/** How the failures the family's commands share are worded. */
/**
 * What the family keeps out of `--verbose` besides secrets: a script's
 * source is no credential, and a debug log is what gets pasted into a ticket.
 * The code of an upload and of each release in a listing is left out of it.
 */
const WITHHELD = ["Code"] as const;

/** The one reading of a script that is not there: its sentence, its status, and the key of the API's error body. */
const scriptNotFound = (failure: ScriptNotFound) => ({
  message: `Edge Script ${failure.id} not found.`,
  status: 404,
  // The key the old commands printed from the API's error body.
  ...(failure.field === undefined ? {} : { field: failure.field }),
});

const familyErrors = {
  ...sharedErrorsFor(WITHHELD),
  ...scriptsConfigErrors,
  ...configFlagErrors,
  FlagGivenTwice: flagGivenTwiceError,
  ...projectScriptErrors,
  ScriptNotFound: scriptNotFound,
  // The same failure, for a script the project's file names: where the remedy is.
  ConfiguredScriptNotFound: (failure: ConfiguredScriptNotFound) => ({
    ...scriptNotFound(failure.cause),
    hint: `${failure.path} names it as scripts.id. Correct or remove it there.`,
  }),
  PullZoneNotFound: (failure: PullZoneNotFound) => ({
    message: `Pull zone ${failure.zone} not found.`,
    status: 404,
    ...(failure.field === undefined ? {} : { field: failure.field }),
  }),
  NoLinkedScript: (_: NoLinkedScript) => ({
    message: "No script ID provided and no linked script found.",
    hint: "Run `bunny scripts link` or pass an ID explicitly.",
  }),
  InvalidScriptId: (failure: InvalidScriptId) => ({
    message: `${failure.given} is not an Edge Script ID.`,
    hint: "An ID is a positive whole number; `bunny scripts list` shows them.",
  }),
  NoScriptsToPick: (_: NoScriptsToPick) => ({
    message: "No Edge Scripts found in your account.",
    hint: "Create one with `bunny scripts init`.",
  }),
  UnsafeProjectPath: (failure: UnsafeProjectPath) => ({
    message: `Refusing to write ${failure.path}: it leads outside the project.`,
  }),
  ProjectFileUnavailable: (failure: ProjectFileUnavailable) => ({
    message: `Could not ${failure.operation} ${failure.path} (${failure.code}).`,
  }),
};

/**
 * `bunny scripts` on the Effect bridge: the services its commands run on,
 * and how the failures they share are worded. A command of the family that
 * has moved is defined with `scripts.staged` or `scripts.flow`.
 */
export const scripts = effectCommands({
  // `--config` is read once, here, before every stage: a malformed one fails the run before the login is looked at. `ProjectConfig` is then bound to the absolute path it names.
  layer: (args) =>
    Layer.unwrapEffect(
      Effect.map(projectConfigFlag(args), (projectConfig) =>
        Layer.provideMerge(
          Layer.mergeAll(
            scriptingLayer(accountAccess(BUNNY_API_URL)),
            pullZoneLayer(accountAccess(BUNNY_API_URL)),
            // Storage, for a deploy with assets: the account's storage zones over the API, the zones' files over the storage hosts, and the project's directory. Where storage is reached is asked when a port is first used, and by no command that uses none.
            storageZonesLayer(accountAccess(BUNNY_API_URL)),
            storageLayer(storageEndpoint()),
            localAssetsLayer,
            // The manager that started the CLI (`bunx`, `npx`), which `init` prefers for a new project's install.
            projectLayer(process.env.npm_config_user_agent),
            TlsProbeLive,
            DnsResolverLive,
            bunnyDnsLive(args),
          ),
          edgeLayer(args, { withhold: WITHHELD, projectConfig }),
        ),
      ),
    ),
  errors: familyErrors,
  // Every document of the family has PascalCase keys (owner, 2026-11-27). Errors keep the CLI's lower-case keys (owner, 2026-12-01).
  documentKeys: "pascal",
});

/** A failure the family's table words, as a command may report one inside a result or inside a failure of its own. */
type FamilyWorded =
  | ScriptNotFound
  | PullZoneNotFound
  | UnsafeProjectPath
  | ProjectFileUnavailable
  | Exclude<SharedFailure, LegacyFailure>;

/**
 * The family's wording of a failed request, for a command that reports it
 * as part of its result and goes on, as a push does for each entry.
 */
export const failureMessage = (failure: FamilyWorded): string =>
  messageOf(familyErrors, failure);

/** The family's whole presentation of a failed request, for a command that adds to it. */
export const failurePresentation = (failure: FamilyWorded): ErrorPresentation =>
  presentedBy(familyErrors, failure);
