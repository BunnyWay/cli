import { Progress } from "@bunny.net/effect-kit";
import { findPublishable, publishRelease } from "@bunny.net/scripting";
import { Effect } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { printLiveAt, zonesOf } from "@/commands/scripts/live-at.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  LINK_FLAG,
  type ScriptSelectorArgs,
  SELECTOR_POSITIONALS,
} from "@/commands/scripts/selector-flags.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

const COMMAND = "publish <release> [id]";
const DESCRIPTION = "Publish (roll back to) a past Edge Script deployment.";

const ARG_RELEASE = "release";
const ARG_RELEASE_DESCRIPTION =
  "Release ID to publish (see `deployments list`)";
const ARG_FORCE = "force";
const ARG_FORCE_DESCRIPTION = "Skip the confirmation prompt";

interface PublishArgs extends ScriptSelectorArgs {
  [ARG_RELEASE]: number;
  [ARG_FORCE]?: boolean;
}

/**
 * Publish a past release as the live deployment — i.e. roll back.
 *
 * `scripts deploy` already uploads and publishes in one step; this command
 * re-publishes an earlier release (by the ID shown in `deployments list`)
 * without touching the current code. When no ID is given it falls back to the
 * linked script from the local manifest, then to an interactive picker
 * (offering to link the directory for next time).
 *
 * @example
 * ```bash
 * # Roll back the linked script to release 42
 * bunny scripts deployments publish 42
 *
 * # Roll back a specific script
 * bunny scripts deployments publish 42 12345
 *
 * # Skip the confirmation prompt
 * bunny scripts deployments publish 42 --force
 * ```
 */
export const scriptsDeploymentsPublishLeaf = toLeaf(
  scripts.native<PublishArgs>()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [
      [
        "$0 scripts deployments publish 42",
        "Roll back linked script to a release",
      ],
      [
        "$0 scripts deployments publish 42 12345",
        "Roll back a specific script",
      ],
      [
        "$0 scripts deployments publish 42 --force",
        "Skip the confirmation prompt",
      ],
    ],

    prepare: (args) =>
      Effect.gen(function* () {
        const selected = yield* selectScript(args);
        const { script } = selected;
        const given = args[ARG_RELEASE];
        const release = yield* Progress.step("Fetching deployments...")(
          findPublishable(script.id, given),
        );
        yield* requireConfirmable(args, {
          message: `Publishing release ${release.id} needs a confirmation prompt.`,
          hint: "Re-run with --force to publish non-interactively.",
        });
        const sure = yield* gateUnlessForced(
          args[ARG_FORCE],
          `Publish release ${release.id} as the live deployment?`,
        );
        if (!sure) return Declined;
        return { selected, release };
      }),

    program: ({ selected, release }) =>
      Effect.as(
        Progress.step("Publishing...")(
          publishRelease(selected.script.id, release),
        ),
        { script: selected.script, release },
      ),

    render: ({ release }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Release ${release.id} published.`),
      ),

    json: ({ script, release }) => ({
      id: script.id,
      release: release.id,
      uuid: release.uuid,
      published: true,
    }),

    // In text only, and after the success line: a zone that is slow to read does not hold back the news of the publish.
    after: ({ script }, { selected }, args) =>
      Effect.gen(function* () {
        yield* printLiveAt(script, yield* zonesOf(script), args.verbose);
        yield* offerLink(selected, args.link);
      }),

    errors: {
      ReleaseNotFound: (failure) => ({
        message: `Release ${failure.release} not found for script ${failure.script}.`,
        hint: "Run `bunny scripts deployments list` to see available releases.",
      }),
      ReleaseNotPublishable: (failure) => ({
        message: `Release ${failure.release} cannot be published.`,
      }),
      ReleaseSearchIncomplete: (failure) => ({
        message: `Release ${failure.release} was not found among the first ${failure.searched} deployments of script ${failure.script}, and the API says there are more.`,
        hint: "Check the release ID with `bunny scripts deployments list --limit <n>`.",
      }),
      ConfirmationNeedsForce: (failure) => ({
        message: failure.message,
        hint: failure.hint,
      }),
      PromptUnanswered: (failure) =>
        failure.operation === "select"
          ? { message: "A script is required." }
          : {
              message:
                "Confirmation required, but stdin is not an interactive terminal.",
              hint: "Re-run with --force to skip the confirmation.",
            },
    },
  }),
  {
    positionals: {
      [ARG_RELEASE]: {
        ...positional.number(ARG_RELEASE, ARG_RELEASE_DESCRIPTION),
        required: true,
      },
      ...SELECTOR_POSITIONALS,
    },
    flags: {
      ...LINK_FLAG,
      [ARG_FORCE]: flag.boolean(ARG_FORCE, ARG_FORCE_DESCRIPTION, {
        alias: "f",
      }),
    },
  },
);
