import type { UnsafeProjectPath } from "@bunny.net/effect-kit";
import {
  type NoLinkedScript,
  type ScriptNotFound,
  scriptingLayer,
} from "@bunny.net/scripting";
import {
  type PullZoneNotFound,
  pullZoneLayer,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Layer } from "effect";
import { TlsProbe } from "@/commands/scripts/domains/tls-probe.ts";
import {
  type SharedFailure,
  sharedErrorsFor,
} from "@/core/effect/api-failures.ts";
import { accountAccess, BUNNY_API_URL } from "@/core/effect/credential.ts";
import {
  effectCommands,
  messageOf,
} from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";
// TODO(effect-migration): the handshake check is still the old stack's function; it is rewritten with `domains add`.
import { probeTlsCertificate } from "@/core/hostnames/client.ts";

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

const familyErrors = {
  ...sharedErrorsFor(WITHHELD),
  ScriptNotFound: (failure: ScriptNotFound) => ({
    message: `Edge Script ${failure.id} not found.`,
    status: 404,
    // The key the old commands printed from the API's error body.
    ...(failure.field === undefined ? {} : { field: failure.field }),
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
};

/** The HTTPS probe over the network. The old function catches what the handshake throws and answers with one of the three words, so this does not fail. */
export const TlsProbeLive: Layer.Layer<TlsProbe> = Layer.succeed(TlsProbe, {
  probe: (hostname) => Effect.promise(() => probeTlsCertificate(hostname)),
});

/**
 * `bunny scripts` on the Effect bridge: the services its commands run on,
 * and how the failures they share are worded. A command of the family that
 * has moved is defined with `scripts.staged` or `scripts.flow`.
 */
export const scripts = effectCommands({
  layer: (args) =>
    Layer.provideMerge(
      Layer.mergeAll(
        scriptingLayer(accountAccess(BUNNY_API_URL)),
        pullZoneLayer(accountAccess(BUNNY_API_URL)),
        TlsProbeLive,
      ),
      edgeLayer(args, { withhold: WITHHELD }),
    ),
  errors: familyErrors,
});

/**
 * The family's wording of a failed request, for a command that reports it
 * as part of its result and goes on, as a push does for each entry.
 */
export const failureMessage = (
  failure: ScriptNotFound | Exclude<SharedFailure, LegacyFailure>,
): string => messageOf(familyErrors, failure);
