import { basename, resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  codeOfKind,
  linkDirectory,
  linkedElsewhere,
  linkFileText,
  pullZoneNamed,
  rememberedKind,
  type ScriptCreationUnread,
  ScriptRepository,
} from "@bunny.net/scripting";
import {
  addHostname,
  type DomainName,
  domainNameFrom,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { formatKeyValue } from "@/core/format.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { offerToOpen } from "./browser-offer.ts";
import { createdDocument, kindLabel } from "./documents.ts";
import {
  addedButUnreadMessage,
  setupFailureMessage,
  setupHostname,
} from "./domains/flow.ts";
import { failureMessage, scripts } from "./family.ts";

const COMMAND = "create [name]";
const DESCRIPTION = "Create a new Edge Script on bunny.net.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION = "Script name (defaults to current directory name)";
const ARG_TYPE = "type";
const ARG_TYPE_DESCRIPTION = "Script type: standalone or middleware";
const ARG_PULL_ZONE = "pull-zone";
const ARG_PULL_ZONE_DESCRIPTION =
  "Create a linked pull zone (default: true). Use --no-pull-zone to skip.";
const ARG_PULL_ZONE_NAME = "pull-zone-name";
const ARG_PULL_ZONE_NAME_DESCRIPTION = "Name for the linked pull zone";
const ARG_LINK = "link";
const ARG_LINK_DESCRIPTION =
  "Link this directory to the new script (default: true). Use --no-link to skip.";
const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION =
  "Add a custom domain to the new script's pull zone (prompted when interactive)";

/** What the parser hands over for a flag that takes text: the text, `false` for its negation (`--no-domain`), or a list when it was given more than once. */
type TextFlag = string | boolean | ReadonlyArray<string | boolean>;

export interface CreateArgs {
  [ARG_NAME]?: TextFlag;
  [ARG_TYPE]?: string;
  [ARG_PULL_ZONE]?: boolean;
  [ARG_PULL_ZONE_NAME]?: TextFlag;
  [ARG_LINK]?: boolean;
  [ARG_DOMAIN]?: TextFlag;
}

/** The script has no name: none was given and the directory's is empty. */
export class ScriptNameRequired extends Data.TaggedError(
  "ScriptNameRequired",
) {}

/** `--domain` was given with `--no-pull-zone`: a custom domain is a hostname of the script's pull zone. */
export class DomainNeedsPullZone extends Data.TaggedError(
  "DomainNeedsPullZone",
) {}

/** No flag, no link file and no answer says which kind of script to create. */
export class ScriptTypeRequired extends Data.TaggedError(
  "ScriptTypeRequired",
) {}

/** The script was created, and the directory was not linked to it: the link file would have been written outside the project. */
export class ScriptCreatedNotLinked extends Data.TaggedError(
  "ScriptCreatedNotLinked",
)<{
  readonly id: number;
  readonly name: string;
  readonly path: string;
}> {}

/** A flag that takes one text was given more than once. Nothing was sent. */
export class FlagGivenTwice extends Data.TaggedError("FlagGivenTwice")<{
  readonly flag: string;
}> {}

/**
 * A text flag as the parser hands it over: its text; none when it is
 * absent or negated (`--no-domain` arrives as `false`); refused when it
 * was given more than once, which arrives as a list.
 */
const textFlag = (
  flag: string,
  given: TextFlag | undefined,
): Effect.Effect<Option.Option<string>, FlagGivenTwice> =>
  Array.isArray(given)
    ? Effect.fail(new FlagGivenTwice({ flag }))
    : Effect.succeed(
        typeof given === "string" ? Option.some(given) : Option.none(),
      );

const KIND_TITLES: Readonly<Record<CreatableKind, string>> = {
  standalone: "Standalone — handles requests independently",
  middleware: "Middleware — processes requests before/after origin",
};

/** The kind `--type` names; none for a word that names no kind, which the parser refuses before this is asked. */
const kindNamed = (word: string | undefined): Option.Option<CreatableKind> =>
  Option.fromNullable(CREATABLE_KINDS.find((kind) => kind === word));

/**
 * The kind a person picks. A cancelled question, nobody to answer, or an
 * answer that is no kind, leaves none.
 *
 * The question's values are the API's numbers for the kinds, as the link
 * file holds them: `create/type-asked` answers `2`, and the snapshot
 * records the answer.
 */
const askKind = Effect.flatMap(Prompt, (prompt) =>
  prompt.select({
    message: "Script type:",
    choices: CREATABLE_KINDS.map((kind) => ({
      title: KIND_TITLES[kind],
      value: codeOfKind(kind),
    })),
  }),
).pipe(
  Effect.map((code) =>
    Option.fromNullable(
      CREATABLE_KINDS.find((kind) => codeOfKind(kind) === code),
    ),
  ),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<CreatableKind>()),
  ),
);

/** What `create` leaves: the document `--output json` prints, and whether a custom domain that was asked for could not be added. */
export interface CreateResult {
  readonly document: ReturnType<typeof createdDocument>;
  readonly exitCode: 0 | 1;
}

/**
 * `scripts create`, as a function a test can run on in-memory ports and
 * scripted services. `directoryName` is the working directory's name, the
 * script's when none is given.
 *
 * The flags are checked, and the kind asked, before anything is sent. Once
 * the script exists, a custom domain that cannot be set up is a warning in
 * text mode and not a failure, since the script is there. Two things
 * still fail the command after the creation: a link file that would be
 * written outside the project, and, under JSON, a custom domain that could
 * not be added (the document is printed, with exit code 1).
 */
export const runCreate = (
  args: CreateArgs & Pick<GlobalArgs, "output" | "verbose">,
  directoryName: string,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    // Whether someone reads the output: stdout alone decides, whatever stdin is.
    const interactive = yield* Effect.flatMap(Interactivity, (interactivity) =>
      interactivity.stdoutIsTerminal(args.output),
    );

    // The three flags that take text, read as what the parser really hands over.
    const nameGiven = yield* textFlag(ARG_NAME, args[ARG_NAME]);
    // `--no-name` gives no name and the name is then required; only with no name flag at all is the directory's used.
    const name =
      args[ARG_NAME] === undefined
        ? directoryName
        : Option.getOrElse(nameGiven, () => "");
    if (name === "") return yield* Effect.fail(new ScriptNameRequired());

    const domainFlag = Option.flatMap(
      yield* textFlag(ARG_DOMAIN, args[ARG_DOMAIN]),
      domainNameFrom,
    );
    const zoneName = yield* textFlag(
      ARG_PULL_ZONE_NAME,
      args[ARG_PULL_ZONE_NAME],
    );
    const wantsZone = args[ARG_PULL_ZONE] !== false;
    if (Option.isSome(domainFlag) && !wantsZone) {
      return yield* Effect.fail(new DomainNeedsPullZone());
    }

    const link = yield* linkFileText;

    // The kind: the flag, else the one the link file remembers, else asked.
    const flagged = Option.orElse(kindNamed(args[ARG_TYPE]), () =>
      Option.flatMap(link, rememberedKind),
    );
    const kind = yield* Option.match(
      Option.isNone(flagged) && interactive ? yield* askKind : flagged,
      {
        onNone: () => Effect.fail(new ScriptTypeRequired()),
        onSome: (chosen) => Effect.succeed(chosen),
      },
    );

    // A missing login is said before anything is shown to be under way.
    yield* requireLogin;
    const created = yield* Progress.step(`Creating script "${name}"...`)(
      Effect.flatMap(ScriptRepository, (repository) =>
        repository.create({
          name,
          kind,
          pullZone: wantsZone
            ? Option.some(pullZoneNamed(Option.getOrUndefined(zoneName)))
            : Option.none(),
        }),
      ),
    );

    // Link the directory: as the flag says; else, with someone there and a link to another script, as they answer; else yes.
    const linkFlag = args[ARG_LINK];
    const elsewhere = Option.flatMap(link, (text) =>
      linkedElsewhere(text, created.id),
    );
    const linked =
      linkFlag !== undefined
        ? linkFlag
        : interactive && Option.isSome(elsewhere)
          ? yield* Effect.flatMap(Prompt, (prompt) =>
              prompt.offer({
                message: `Replace existing link to ${elsewhere.value}?`,
              }),
            )
          : true;
    if (linked) {
      // The kind asked for, not the one answered. A link file that leads out of the project is not written: the script exists by now, and the error says so.
      yield* Effect.mapError(
        linkDirectory({ id: created.id, name: created.name, kind }),
        (refused) =>
          new ScriptCreatedNotLinked({
            id: created.id,
            name: created.name,
            path: refused.path,
          }),
      );
    }

    // A script just created has one pull zone at most. Should the API answer with more, the first is taken: `pullZoneOf` would call that ambiguous and leave none, and the command would then act as if the script had no zone.
    const zone = Option.fromNullable(created.pullZones[0]);
    // The address as sent, for the document; and, for a person, as an address only when it is not empty.
    const hostnameSent = Option.map(zone, (linkedZone) => linkedZone.hostname);
    const hostname = Option.filter(hostnameSent, (address) => address !== "");
    const document = (
      customDomain: Parameters<typeof createdDocument>[0]["customDomain"],
      customDomainError: Option.Option<string>,
    ): CreateResult => ({
      document: createdDocument({
        script: created,
        kind,
        hostname: hostnameSent,
        linked,
        customDomain,
        customDomainError,
      }),
      exitCode: Option.isSome(customDomainError) ? 1 : 0,
    });

    if (args.output === "json") {
      // --domain is added and nothing more: no certificate, no wait, no Bunny DNS. A failure still reports the script.
      if (Option.isNone(domainFlag) || Option.isNone(zone)) {
        return document(Option.none(), Option.none());
      }
      const added = yield* Effect.either(
        addHostname(PullZoneId.make(zone.value.id), domainFlag.value),
      );
      return Either.isRight(added)
        ? document(
            Option.some({
              hostname: domainFlag.value,
              cnameTarget: added.right.cnameTarget,
            }),
            Option.none(),
          )
        : document(Option.none(), Option.some(addFailureMessage(added.left)));
    }

    yield* output.success(`Created script "${created.name}" (${created.id}).`);
    yield* output.log();
    yield* output.log(
      formatKeyValue(
        [
          { key: "ID", value: String(created.id) },
          { key: "Name", value: created.name },
          { key: "Type", value: kindLabel(kind) },
          ...Option.match(hostname, {
            onNone: () => [],
            onSome: (value) => [{ key: "Hostname", value }],
          }),
        ],
        args.output,
      ),
    );
    if (linked) {
      yield* output.log();
      yield* output.success(`Linked .bunny/script.json → ${created.id}.`);
    }
    yield* output.log();

    // What the browser is offered: the script's own address, or the custom domain once its certificate is issued.
    let openTarget = hostname;
    if (Option.isSome(zone)) {
      const domain = Option.isSome(domainFlag)
        ? domainFlag
        : interactive
          ? yield* askDomain
          : Option.none<DomainName>();
      if (Option.isSome(domain)) {
        // Without a link the commands to run later name the script.
        const idSuffix = linked ? "" : ` --id ${created.id}`;
        const setUp = yield* Effect.either(
          setupHostname({
            zone: PullZoneId.make(zone.value.id),
            name: domain.value,
            sslHint: `bunny scripts domains ssl ${domain.value}${idSuffix}`,
            retryHint: `bunny scripts domains add ${domain.value}${idSuffix}`,
            interactive,
            verbose: args.verbose,
            // The DNS zone is linked only in a directory that is this script's project.
            linkDirectory: linked,
          }),
        );
        if (Either.isRight(setUp)) {
          if (setUp.right) openTarget = Option.some(domain.value);
        } else {
          // The script exists: a domain that could not be finished is a warning, never the command's failure.
          yield* output.warn(
            `Couldn't finish setting up ${domain.value}: ${setupFailureMessage(setUp.left)}`,
          );
          yield* output.dim(
            `  Retry later: bunny scripts domains add ${domain.value}${idSuffix} --wait`,
          );
        }
        yield* output.log();
      }
    } else if (Option.isSome(domainFlag)) {
      yield* output.warn("No linked pull zone — can't attach a custom domain.");
    }

    if (Option.isSome(openTarget) && interactive) {
      yield* offerToOpen(openTarget.value);
    } else {
      yield* output.dim("  Deploy:  bunny scripts deploy <file>");
    }
    return document(Option.none(), Option.none());
  });

/** The custom domain a person types; a blank answer, a cancelled question and nobody to answer are all none. */
const askDomain = Effect.flatMap(Prompt, (prompt) =>
  prompt.text({ message: "Custom domain (leave blank to skip):" }),
).pipe(
  Effect.map(domainNameFrom),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<DomainName>()),
  ),
);

type AddFailure = Effect.Effect.Error<ReturnType<typeof addHostname>>;

/** Why the custom domain is not in the document. A name that was added and whose zone could not be read afterwards is said as that. */
const addFailureMessage = (failure: AddFailure): string =>
  failure._tag === "HostnameAddedZoneUnread"
    ? addedButUnreadMessage(failure)
    : failureMessage(failure);

/** How the failures of `create` read, beside the family's. */
export const createErrors = {
  ScriptNameRequired: { message: "Script name is required." },
  FlagGivenTwice: (failure: FlagGivenTwice) => ({
    message: `--${failure.flag} was given more than once.`,
    hint: "Pass it once.",
  }),
  DomainNeedsPullZone: {
    message: "--domain requires a linked pull zone.",
    hint: "Drop --no-pull-zone to attach a custom domain.",
  },
  ScriptTypeRequired: {
    message: "Script type is required.",
    hint: "Pass --type standalone or --type middleware.",
  },
  ScriptCreatedNotLinked: (failure: ScriptCreatedNotLinked) => ({
    message: `Created script "${failure.name}" (${failure.id}), but did not link this directory: refusing to write ${failure.path}, which leads outside the project.`,
    hint: `The script exists: do not create it again. Run \`bunny scripts link --id ${failure.id}\` once the directory can be linked.`,
  }),
  ScriptCreationUnread: (failure: ScriptCreationUnread) => ({
    message: `bunny.net answered the creation of "${failure.name}" with success, in a form this version of the CLI cannot read: the script may exist.`,
    hint: "Run `bunny scripts list` before creating it again: a second script of that name may be made.",
  }),
};

/**
 * Create a new Edge Script on bunny.net (without scaffolding a project).
 *
 * Use this when you already have a project (e.g. you ran `init` without
 * `--deploy`, or you're working in a custom directory) and need a remote
 * script before running `bunny scripts deploy`.
 *
 * By default the script name is the current directory name, a linked
 * pull zone is created, and the directory is linked via
 * `.bunny/script.json`.
 *
 * @example
 * ```bash
 * # Create using current directory name + linked manifest
 * bunny scripts create
 *
 * # Explicit name, middleware type, no pull zone
 * bunny scripts create my-script --type middleware --no-pull-zone
 *
 * # Create without linking (.bunny/script.json untouched)
 * bunny scripts create my-script --no-link
 * ```
 */
export const scriptsCreateCommand = scripts.flow<CreateArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts create", "Create using current directory name"],
    [
      "$0 scripts create my-script --type middleware",
      "Create a middleware script with an explicit name",
    ],
    [
      "$0 scripts create my-script --no-pull-zone --no-link",
      "Skip pull zone creation and directory linking",
    ],
    [
      "$0 scripts create my-script --domain shop.example.com",
      "Create and attach a custom domain",
    ],
  ],

  builder: (yargs) =>
    yargs
      .positional(ARG_NAME, {
        type: "string",
        describe: ARG_NAME_DESCRIPTION,
      })
      .option(ARG_TYPE, {
        type: "string",
        choices: CREATABLE_KINDS,
        describe: ARG_TYPE_DESCRIPTION,
      })
      .option(ARG_PULL_ZONE, {
        type: "boolean",
        describe: ARG_PULL_ZONE_DESCRIPTION,
      })
      .option(ARG_PULL_ZONE_NAME, {
        type: "string",
        describe: ARG_PULL_ZONE_NAME_DESCRIPTION,
      })
      .option(ARG_LINK, {
        type: "boolean",
        describe: ARG_LINK_DESCRIPTION,
      })
      .option(ARG_DOMAIN, {
        type: "string",
        describe: ARG_DOMAIN_DESCRIPTION,
      }),

  run: (args) => runCreate(args, basename(resolve(process.cwd()))),

  json: (result) => result.document,
  exitCode: (result) => result.exitCode,

  errors: createErrors,
});
