import { Progress } from "@bunny.net/effect-kit";
import { listedUrl, PullZoneHostnames } from "@bunny.net/scripting/pullzone";
import { Effect } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { hostnameDocument } from "@/commands/scripts/documents.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  TARGET_FLAGS,
  TARGET_POSITIONALS,
  targetErrors,
  targetZone,
} from "./target.ts";

const COMMAND = "list [id]";
const ALIASES = ["ls"] as const;
const DESCRIPTION = "List the domains on a pull zone.";

/**
 * List the domains of an Edge Script's pull zone: its system hostname
 * first, then the custom ones by name.
 *
 * @example
 * ```bash
 * bunny scripts domains list
 * bunny scripts domains list 12345 --output json
 * ```
 */
export const scriptsDomainsListLeaf = toLeaf(
  scripts.native<DomainTargetArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts domains list", "List domains"],
      ["$0 scripts domains list --output json", "JSON output"],
    ],

    prepare: (args) => targetZone(args),

    program: ({ zone }) =>
      Progress.step("Fetching hostnames...")(
        Effect.flatMap(PullZoneHostnames, (port) => port.list(zone)),
      ),

    render: (hostnames, args) =>
      Effect.flatMap(Output, (output) =>
        hostnames.length === 0
          ? output.info("No domains found.")
          : output.log(
              formatTable(
                ["Domain", "Type", "SSL", "Force SSL"],
                hostnames.map((hostname) => [
                  listedUrl(hostname),
                  hostname.system ? "System" : "Custom",
                  hostname.certified ? "Yes" : "No",
                  hostname.forceSsl ? "Yes" : "No",
                ]),
                args.output,
              ),
            ),
      ),

    json: (hostnames) => hostnames.map(hostnameDocument),

    errors: {
      PullZoneNotLinked: targetErrors.PullZoneNotLinked,
      NoLinkedPullZone: targetErrors.NoLinkedPullZone,
      AmbiguousPullZone: targetErrors.AmbiguousPullZone,
    },
  }),
  { positionals: TARGET_POSITIONALS, flags: TARGET_FLAGS },
);
