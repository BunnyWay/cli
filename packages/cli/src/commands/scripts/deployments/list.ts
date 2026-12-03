import { Progress } from "@bunny.net/effect-kit";
import {
  listReleases,
  type Release,
  releaseLimitFrom,
  servesARelease,
} from "@bunny.net/scripting";
import {
  hostnamesOfZones,
  liveAddresses,
  PullZoneId,
  type ZonesHostnames,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Option } from "effect";
import {
  instant,
  orNull,
  warnUnreadable,
} from "@/commands/scripts/documents.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  type ScriptSelectorArgs,
  scriptSelectorBuilder,
} from "@/commands/scripts/selector-flags.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { formatDateTime, formatTable } from "@/core/format.ts";

const COMMAND = "list [id]";
const ALIASES = ["ls"] as const;
const DESCRIPTION = "List deployments for an Edge Script.";

interface ListArgs extends ScriptSelectorArgs {
  /** A list when the flag was given more than once: the parser does not refuse that. */
  limit?: number | ReadonlyArray<number>;
}

/** `--limit` was given something that is not a count. Nothing was asked of the API. */
class InvalidLimit extends Data.TaggedError("InvalidLimit")<{
  readonly given: number | ReadonlyArray<number>;
}> {}

const NO_HOSTNAMES: ZonesHostnames = { hostnames: [], unreadable: [] };

const releaseDocument = (release: Release) => ({
  id: release.id,
  uuid: orNull(release.uuid),
  status: release.status,
  author: orNull(release.author),
  authorEmail: orNull(release.authorEmail),
  note: orNull(release.note),
  commitSha: orNull(release.commitSha),
  releasedAt: instant(release.releasedAt),
  publishedAt: instant(release.publishedAt),
});

/**
 * List all deployments (releases) for an Edge Script.
 *
 * Shows each release's ID, status, author, release date, and publish date
 * in a table. Deleted releases are excluded. In text mode, if the script is
 * serving a release, the addresses it is live at are printed at the end.
 *
 * Without `--limit` it shows what the API returns in one request. With it,
 * it shows that many at most, newest first.
 *
 * When no ID is given it falls back to the linked script from the local
 * manifest, then to an interactive picker (offering to link the directory
 * for next time).
 *
 * @example
 * ```bash
 * # List deployments for linked script
 * bunny scripts deployments list
 *
 * # List by script ID
 * bunny scripts deployments list 12345
 *
 * # The ten most recent
 * bunny scripts deployments list --limit 10
 *
 * # Short alias
 * bunny scripts deployments ls
 *
 * # JSON output
 * bunny scripts deployments list --output json
 * ```
 */
export const scriptsDeploymentsListCommand = scripts.staged<ListArgs>()({
  command: COMMAND,
  aliases: ALIASES,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts deployments list", "List deployments for linked script"],
    ["$0 scripts deployments list 12345", "List by script ID"],
    ["$0 scripts deployments list --limit 10", "The ten most recent"],
    ["$0 scripts deployments list --output json", "JSON output"],
  ],

  builder: (yargs) =>
    scriptSelectorBuilder(yargs).option("limit", {
      type: "number",
      requiresArg: true,
      describe: "Show at most this many deployments, newest first",
    }),

  prepare: (args) =>
    Effect.gen(function* () {
      yield* requireLogin;
      const { limit } = args;
      // Before any request: a limit that is not a count is refused without asking the API anything.
      const most =
        limit === undefined
          ? Option.none()
          : Option.some(
              yield* Option.match(
                typeof limit === "number"
                  ? releaseLimitFrom(limit)
                  : Option.none(),
                {
                  onSome: Effect.succeed,
                  onNone: () => Effect.fail(new InvalidLimit({ given: limit })),
                },
              ),
            );
      return {
        selected: yield* selectScript(args),
        most,
        // Where the script is live is said in text only: a document is the releases and nothing else.
        addresses: args.output !== "json",
      };
    }),

  program: ({ selected, most, addresses }) =>
    Effect.gen(function* () {
      const { script } = selected;
      const releases = yield* Progress.step("Fetching deployments...")(
        listReleases(script.id, most),
      );
      const live = servesARelease(releases, script.currentRelease);
      const zones =
        addresses && live
          ? yield* hostnamesOfZones(
              script.pullZones.map((zone) => PullZoneId.make(zone.id)),
            )
          : NO_HOSTNAMES;
      return { script, releases, live, zones };
    }),

  render: ({ script, releases, live, zones }, args) =>
    Effect.gen(function* () {
      const output = yield* Output;
      if (releases.length === 0) {
        yield* output.info("No deployments found for this script.");
        return;
      }
      yield* output.info(`Deployments for ${script.name}:`);
      yield* output.log();
      yield* output.log(
        formatTable(
          ["ID", "Status", "Author", "Released", "Published"],
          releases.map((release) => [
            String(release.id),
            release.status === "live" ? "● Live" : "○ Archived",
            Option.getOrElse(release.author, () => ""),
            formatDateTime(Option.getOrNull(release.releasedAt)),
            formatDateTime(Option.getOrNull(release.publishedAt)),
          ]),
          args.output,
        ),
      );
      if (!live) return;
      yield* output.log();
      yield* warnUnreadable(zones.unreadable, args.verbose);
      const { primary, others } = liveAddresses(zones.hostnames);
      if (Option.isSome(primary)) {
        yield* output.info(`Live at: ${primary.value}`);
      }
      for (const url of others) yield* output.log(`  ${url}`);
      // Nothing read from the zones: fall back on the hostname the script itself names for its first zone.
      const fallback = script.pullZones[0];
      if (Option.isNone(primary) && fallback !== undefined) {
        yield* output.info(`Live at: ${fallback.hostname}`);
      }
    }),

  json: ({ releases }) => releases.map(releaseDocument),

  after: (_, { selected }, args) => offerLink(selected, args.link),

  errors: {
    PromptUnanswered: { message: "A script is required." },
    InvalidLimit: (failure: InvalidLimit) => ({
      message:
        typeof failure.given === "number"
          ? `--limit takes a positive whole number, not ${failure.given}.`
          : "--limit takes one positive whole number: it was given more than once.",
    }),
  },
});
