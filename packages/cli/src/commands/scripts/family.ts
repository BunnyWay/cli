import type { UnsafeProjectPath } from "@bunny.net/effect-kit";
import {
  type NoLinkedScript,
  type ScriptNotFound,
  scriptingLayer,
} from "@bunny.net/scripting";
import { pullZoneLayer } from "@bunny.net/scripting/pullzone";
import { Data, Layer } from "effect";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import { accountAccess, BUNNY_API_URL } from "@/core/effect/credential.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";

/** The id given for a script is not one a script can have. Nothing was asked of the API. */
export class InvalidScriptId extends Data.TaggedError("InvalidScriptId")<{
  readonly given: number;
}> {}

/** The picker has nothing to offer: the account holds no script this family lists. */
export class NoScriptsToPick extends Data.TaggedError("NoScriptsToPick") {}

/**
 * `bunny scripts` on the Effect bridge: the services its commands run on,
 * and how the failures they share are worded. A command of the family that
 * has moved is defined with `scripts.staged` or `scripts.flow`.
 */
export const scripts = effectCommands({
  layer: (args) =>
    Layer.provideMerge(
      Layer.merge(
        scriptingLayer(accountAccess(BUNNY_API_URL)),
        pullZoneLayer(accountAccess(BUNNY_API_URL)),
      ),
      edgeLayer(args),
    ),
  errors: {
    ...sharedErrors,
    ScriptNotFound: (failure: ScriptNotFound) => ({
      message: `Edge Script ${failure.id} not found.`,
      status: 404,
      // The key the old commands printed from the API's error body.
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
  },
});
