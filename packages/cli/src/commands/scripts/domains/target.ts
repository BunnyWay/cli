import { Progress } from "@bunny.net/effect-kit";
import {
  type AmbiguousPullZone,
  type NoLinkedPullZone,
  type PullZoneNotLinked,
  pullZoneOf,
  resolveScript,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import {
  type DomainName,
  domainNameFrom,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import { InvalidScriptId } from "@/commands/scripts/define.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireLogin } from "@/core/effect/credential.ts";

/**
 * What the `domains` commands share: the flags that say which script and
 * which of its pull zones, the reading of those into a zone, and the
 * wording of what can go wrong on the way.
 */

const ARG_ID_DESCRIPTION = "Edge Script ID (uses linked script if omitted)";
const ARG_PULL_ZONE = "pull-zone";
const ARG_PULL_ZONE_DESCRIPTION =
  "Pull zone ID (required if the script has multiple linked zones)";

export interface DomainTargetArgs {
  id?: number;
  [ARG_PULL_ZONE]?: number;
}

/** The trailing `[id]` positional; pair it with `[id]` at the end of the command string. */
export const TARGET_POSITIONALS = {
  id: positional.number("id", ARG_ID_DESCRIPTION),
};

/** `--pull-zone`, for a script with more than one linked zone. */
export const TARGET_FLAGS = {
  [ARG_PULL_ZONE]: flag.number(ARG_PULL_ZONE, ARG_PULL_ZONE_DESCRIPTION),
};

/** The targeting a person gave, to repeat in a command they are told to run next: the script id when it was given, and `--pull-zone`. */
export const targetSuffix = (args: DomainTargetArgs): string =>
  [
    ...(args.id == null ? [] : [String(args.id)]),
    ...(args[ARG_PULL_ZONE] == null
      ? []
      : [`--pull-zone ${args[ARG_PULL_ZONE]}`]),
  ]
    .map((part) => ` ${part}`)
    .join("");

/** Nothing is left of the domain given once the spaces, a scheme and trailing slashes are taken off. */
export class DomainRequired extends Data.TaggedError("DomainRequired") {}

/** The domain a command was given, before anything else is looked at: an empty one is refused ahead of the login check. */
export const domainGiven = (
  typed: string | undefined,
): Effect.Effect<DomainName, DomainRequired> =>
  Option.match(domainNameFrom(typed ?? ""), {
    onSome: Effect.succeed,
    onNone: () => Effect.fail(new DomainRequired()),
  });

/**
 * The pull zone a `domains` command acts on: the script named, else the
 * linked one, and of its zones the one chosen with `--pull-zone`, else its
 * only one. The login is checked first. Nobody is asked to pick a script
 * here, in any format.
 */
export const targetZone = (args: DomainTargetArgs) =>
  Effect.gen(function* () {
    yield* requireLogin;
    const scripts = yield* ScriptRepository;
    const given = args.id;
    const id =
      given === undefined
        ? Option.none()
        : Option.some(
            yield* Option.match(scriptIdFrom(given), {
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new InvalidScriptId({ given })),
            }),
          );
    const known = yield* resolveScript(id);
    const script = yield* Progress.step("Fetching Edge Script...")(
      scripts.get(known),
    );
    const linked = yield* Either.match(
      pullZoneOf(script, Option.fromNullable(args[ARG_PULL_ZONE])),
      {
        onLeft: (failure) => Effect.fail(failure),
        onRight: (zone) => Effect.succeed(zone),
      },
    );
    // The script's zone and the pull-zone context's are two brands for one number; a command joins them.
    return { script, zone: PullZoneId.make(linked.id) };
  });

/** How the failures of choosing the zone read, the same in every `domains` command. */
export const targetErrors = {
  DomainRequired: { message: "A domain is required." },
  PullZoneNotLinked: (failure: PullZoneNotLinked) => ({
    message: `Pull zone ${failure.chosen} is not linked to script ${failure.script}.`,
  }),
  NoLinkedPullZone: (failure: NoLinkedPullZone) => ({
    message: `Script ${failure.script} has no linked pull zone.`,
    hint: "Custom hostnames require a linked pull zone.",
  }),
  AmbiguousPullZone: (failure: AmbiguousPullZone) => ({
    message: "Script has multiple linked pull zones.",
    hint: `Pass --pull-zone <id> to choose one: ${failure.zones
      .map((zone) => `${zone.id} (${zone.name})`)
      .join(", ")}`,
  }),
};
