import { Progress } from "@bunny.net/effect-kit";
import {
  findAttached,
  removable,
  removeHostname,
} from "@bunny.net/scripting/pullzone";
import { Effect } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  TARGET_FLAGS,
  TARGET_POSITIONALS,
  targetErrors,
  targetZone,
} from "./target.ts";

const COMMAND = "remove <domain> [id]";
const ALIASES = ["rm"] as const;
const DESCRIPTION = "Remove a custom domain from a pull zone.";

const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION = "Custom domain to remove";
const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION = "Skip confirmation prompt";

interface RemoveArgs extends DomainTargetArgs {
  [ARG_DOMAIN]: string;
  [ARG_FORCE]?: boolean;
}

/**
 * Remove a custom domain from an Edge Script's pull zone. The zone is read
 * first: a domain that is not on it, or that is the zone's own hostname, is
 * refused before anything is asked or sent.
 *
 * @example
 * ```bash
 * bunny scripts domains remove shop.example.com
 * bunny scripts domains rm shop.example.com -f
 * ```
 */
export const scriptsDomainsRemoveLeaf = toLeaf(
  scripts.native<RemoveArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts domains remove shop.example.com", "Remove a custom domain"],
      [
        "$0 scripts domains remove shop.example.com --force",
        "Skip confirmation",
      ],
    ],

    prepare: (args) =>
      Effect.gen(function* () {
        const name = yield* domainGiven(args[ARG_DOMAIN]);
        const { zone } = yield* targetZone(args);
        const attached = yield* Progress.step("Fetching hostnames...")(
          findAttached(zone, name),
        );
        const hostname = yield* removable(attached);
        yield* requireConfirmable(args, {
          message: `Removing ${name} needs a confirmation prompt.`,
          hint: "Re-run with --force to remove it non-interactively.",
        });
        const sure = yield* gateUnlessForced(
          args[ARG_FORCE],
          `Remove ${name}?`,
        );
        if (!sure) return Declined;
        return { zone, name, hostname };
      }),

    program: ({ zone, name, hostname }) =>
      Effect.as(
        Progress.step(`Removing ${name}...`)(removeHostname(hostname)),
        {
          zone,
          name,
        },
      ),

    render: ({ name }) =>
      Effect.flatMap(Output, (output) => output.success(`Removed ${name}.`)),

    json: ({ zone, name }) => ({
      hostname: name,
      pullZoneId: zone,
      removed: true,
    }),

    errors: {
      ...targetErrors,
      HostnameNotOnZone: (failure) => ({
        message: `Domain "${failure.name}" is not on pull zone ${failure.zone}.`,
      }),
      SystemHostnameNotRemovable: (failure) => ({
        message: `"${failure.name}" is a bunny.net system hostname and cannot be removed.`,
      }),
      ConfirmationNeedsForce: (failure) => ({
        message: failure.message,
        hint: failure.hint,
      }),
      PromptUnanswered: {
        message:
          "Confirmation required, but stdin is not an interactive terminal.",
        hint: "Re-run with --force to skip the confirmation.",
      },
    },
  }),
  {
    positionals: {
      [ARG_DOMAIN]: {
        ...positional.string(ARG_DOMAIN, ARG_DOMAIN_DESCRIPTION),
        required: true,
      },
      ...TARGET_POSITIONALS,
    },
    flags: {
      [ARG_FORCE]: {
        ...flag.boolean(ARG_FORCE, ARG_FORCE_DESCRIPTION, {
          alias: ARG_FORCE_ALIAS,
        }),
        default: false,
      },
      ...TARGET_FLAGS,
    },
  },
);
