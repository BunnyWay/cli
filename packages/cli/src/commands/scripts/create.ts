import { basename, relative, resolve } from "node:path";
import { decodeScriptsConfig } from "@bunny.net/config";
import {
  Progress,
  ProjectConfig,
  type ProjectConfigFile,
} from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreationPrepared,
  type CreationRecorded,
  type LinkedInFile,
  linkDirectory,
  linkedElsewhere,
  linkedZoneOf,
  linkFileText,
  type PullZoneNotRecorded,
  prepareRecording,
  prepareZoneRecording,
  pullZoneNamed,
  recordableLinkedZone,
  recordCreation,
  rememberedKind,
  type ScriptCreatedNotRecorded,
  type ScriptCreationUnread,
  ScriptRepository,
  zonesOfRun,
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
import { askKind, kindNamed } from "./kind-question.ts";
import { printableKey } from "./project-config.ts";
import { ENTRY_RECORDING, idIn, recordId } from "./project-script.ts";
import {
  idNotRecordedReason,
  linkedZoneNotAddedLine,
  wroteIdLine,
  wroteZoneLine,
  zoneNotRecordedReason,
} from "./recording-lines.ts";
import {
  type FlagGivenTwice,
  flagGivenTwiceError,
  type TextFlag,
  textFlag,
} from "./text-flag.ts";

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

export interface CreateArgs {
  [ARG_NAME]?: TextFlag;
  [ARG_TYPE]?: TextFlag;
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

/**
 * The script was created, and the directory was not linked to it: the link
 * file would have been written outside the project, or the system refused
 * the write, and then `code` is its code for that.
 *
 * `beside` is there when the working directory's `bunny.jsonc` has a
 * `scripts` section: the file as the person reads it, and what the section
 * says of the new script once the link was tried. Its id was written
 * there, or was not, or the section names another script and was left as
 * it is. One field for both, so that neither is there without the other.
 */
export class ScriptCreatedNotLinked extends Data.TaggedError(
  "ScriptCreatedNotLinked",
)<{
  readonly id: number;
  readonly name: string;
  readonly path: string;
  readonly code?: string;
  readonly beside?: SectionSaid;
}> {}

/** A `scripts` section beside a link that could not be written: its file, and what it says of the new script. */
interface SectionSaid {
  readonly config: string;
  readonly section: "id-written" | "id-not-written" | "names-another";
}

/** What a section says of the new script, by what became of the id's write. A file that came to name a script between the read and the write is one that names another script. */
const sectionSaidOf = (id: CreationRecorded["id"]): SectionSaid["section"] => {
  if (id === "written") return "id-written";
  switch (id.not.kind) {
    case "has-id":
      return "names-another";
    case "unavailable":
    case "gone":
    case "changed":
    case "not-recordable":
      return "id-not-written";
  }
};

/** The working directory's `bunny.jsonc`, when it has a `scripts` section. One that names no script is what `create` writes the new script's id to; one that names a script is left as it is. */
interface SectionHere {
  /** The file as the service handed it out. */
  readonly file: ProjectConfigFile;
  /** The file as the person reads it, from the working directory. */
  readonly path: string;
  /** What becomes of the new script's linked zone in this file, by the model's rule (`zonesOfRun`): recorded in a section that lists no zone, left alone beside a list that has entries. */
  readonly linked: LinkedInFile;
  /** Whether the section has an `id`: then nothing is written to the file. */
  readonly namesScript: boolean;
}

/**
 * The working directory's own `bunny.jsonc`, when it has a `scripts`
 * section. That one name, never a file further up, since the link is
 * written here too. `create` writes to a section with no `id`; of one that
 * has an `id` it only keeps the path, for the hint after a link that could
 * not be written.
 *
 * Everything else is nothing to do, and none: no file, one that cannot be
 * read, one that does not decode, one with no section. The error channel
 * is `never` on purpose: `create` does not fail because of a
 * `bunny.jsonc`, and a failure let through here would not compile. The
 * section's `name` and `type` are not looked at.
 */
const sectionHere: Effect.Effect<
  Option.Option<SectionHere>,
  never,
  ProjectConfig
> = Effect.gen(function* () {
  const config = yield* ProjectConfig;
  const found = yield* Effect.orElseSucceed(config.readHere(), () =>
    Option.none<ProjectConfigFile>(),
  );
  if (Option.isNone(found)) return Option.none();
  const file = found.value;
  const decoded = decodeScriptsConfig(file.text);
  if (decoded.kind !== "config") return Option.none();
  const from = yield* config.directory();
  return Option.some({
    file,
    path: relative(from, file.path),
    // `create` creates the script and deploys no assets: of the rule's answer, the linked zone's part is all it reads.
    linked: zonesOfRun({
      creates: true,
      assets: Option.none(),
      listed: decoded.value.pullZones ?? [],
    }).linked,
    namesScript: decoded.value.id !== undefined,
  });
});

/**
 * What `create` found fit, before it creates, for the two writes to the
 * section: each preparation's answer or its failure, kept. Nothing here
 * refuses the creation: a file that cannot take the id is a warning once
 * the script exists.
 */
const prepareSection = (
  section: SectionHere,
  wantsZone: boolean,
): Effect.Effect<CreationPrepared, never, ProjectConfig> =>
  Effect.gen(function* () {
    const id = yield* Effect.either(
      prepareRecording(section.file, { edit: recordId, idIn }),
    );
    let zone: CreationPrepared["zone"];
    switch (section.linked.kind) {
      case "record":
        // With `--no-pull-zone` no linked zone is to come, and nothing is tried for one.
        zone = wantsZone
          ? Option.some(
              yield* Effect.either(
                prepareZoneRecording(section.file, ENTRY_RECORDING),
              ),
            )
          : Option.none();
        break;
      case "leave":
      case "no-creation":
        zone = Option.none();
        break;
    }
    return { id, zone };
  });

/** The warning for a script whose id is not in the section. The linked zone that would have been written after the id, which the failure names, is to be listed by hand with it. */
const idNotWrittenLine = (
  failure: ScriptCreatedNotRecorded,
  path: string,
): string => {
  const notWritten = `The id of script ${printableKey(failure.name)} (${failure.id}) was not written to ${path}`;
  if (failure.reason.kind === "has-id") {
    return `${notWritten}. ${path} names script ${failure.reason.found} now; it was left as it is.`;
  }
  const byHand = Option.match(failure.linkedZone, {
    onNone: () => `Set scripts.id to ${failure.id} there by hand.`,
    onSome: (zoneId) =>
      `Set scripts.id to ${failure.id} there by hand, and "pullZones": [{ "id": ${zoneId} }].`,
  });
  return `${notWritten} (${idNotRecordedReason(failure.reason, "the creation")}). ${byHand}`;
};

/** The warning for a linked zone that is not in the section though the id is. */
const zoneNotWrittenLine = (
  failure: PullZoneNotRecorded,
  path: string,
): string =>
  `Pull zone ${failure.id} (${printableKey(failure.zone)}) was not written to ${path} (${zoneNotRecordedReason(failure.reason, "the creation")}). List it in scripts.pullZones there as { "id": ${failure.id} }.`;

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
 *
 * In a directory whose own `bunny.jsonc` has a `scripts` section with no
 * id, a directory that is linked to the new script also gets the script's
 * id, then its linked zone, written to that section, before the link file.
 * Neither write can fail the command: what was not written is a warning
 * with what to write by hand.
 *
 * A limit: the id is first printed after the link is decided, so an
 * interrupt at the question on replacing a link leaves a script whose id
 * was never shown.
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
    // Given twice it arrives as a list, which names no kind. It is refused here, so the link's kind is not taken in its place in silence.
    const typeGiven = yield* textFlag(ARG_TYPE, args[ARG_TYPE]);
    const flagged = Option.orElse(Option.flatMap(typeGiven, kindNamed), () =>
      Option.flatMap(link, rememberedKind),
    );
    const kind = yield* Option.match(
      Option.isNone(flagged) && interactive ? yield* askKind : flagged,
      {
        onNone: () => Effect.fail(new ScriptTypeRequired()),
        onSome: (chosen) => Effect.succeed(chosen),
      },
    );

    // The section this directory's `bunny.jsonc` may have, and, when it names no script, whether it can take the two writes: tried before anything is created, and kept whatever it answers. Not looked at when the directory is not to be linked.
    const section =
      args[ARG_LINK] === false
        ? Option.none<SectionHere>()
        : yield* sectionHere;
    const prepared = yield* Effect.transposeMapOption(
      Option.filter(section, (here) => !here.namesScript),
      (here) =>
        Effect.map(prepareSection(here, wantsZone), (slots) => ({
          ...here,
          slots,
        })),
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
    // The zone of a script just created, by the model's one rule for it: the first, where `pullZoneOf` would call several ambiguous and leave none, and the command would then act as if the script had no zone.
    const zone = linkedZoneOf(created);
    const announce = output.success(
      `Created script "${created.name}" (${created.id}).`,
    );
    // For a person, that the script exists is said before what is written of it to the file, in the order `deploy --force` has. The writes stay where they are, before the link; only this line moves, and only when a line of the file follows. Under JSON it is not printed at all, as before.
    const announcedFirst =
      linked && args.output !== "json" && Option.isSome(prepared);
    if (announcedFirst) yield* announce;
    if (linked) {
      // The section first, then the link: the id, and the zone only once the id is written. A directory that is not linked to the new script leaves the file as it is.
      const recorded = yield* Effect.transposeMapOption(
        prepared,
        ({ path, slots, linked: inFile }) =>
          Effect.gen(function* () {
            // Every reason is the use case's own, a preparation that had failed included, and so is the zone that was to follow the id.
            const answer = yield* recordCreation(slots, created, {
              recorded: () => output.success(wroteIdLine(path)),
              notRecorded: (failure) =>
                output.warn(idNotWrittenLine(failure, path)),
              zoneRecorded: (written) =>
                output.success(wroteZoneLine(written.id, path)),
              zoneNotRecorded: (failure) =>
                output.warn(zoneNotWrittenLine(failure, path)),
            });
            // Beside a list that has entries the linked zone is left alone, as `deploy --force` leaves it, and said once the id is written.
            if (answer.id === "written") {
              switch (inFile.kind) {
                case "leave": {
                  const left = inFile.after(recordableLinkedZone(created));
                  switch (left.kind) {
                    case "left-alone":
                      yield* output.warn(
                        linkedZoneNotAddedLine(left.zone, path),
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
            }
            return {
              config: path,
              section: sectionSaidOf(answer.id),
            } satisfies SectionSaid;
          }),
      );
      // What the hint after a link that cannot be written says of the section: what was just done to it, or that it names a script already.
      const sectionSaid = Option.orElse(recorded, () =>
        Option.map(
          section,
          ({ path }): SectionSaid => ({
            config: path,
            section: "names-another",
          }),
        ),
      );
      // The kind asked for, not the one answered. A link file that leads out of the project, or that the system will not write, leaves no link: the script exists by now, and the error says so.
      yield* Effect.mapError(
        linkDirectory({ id: created.id, name: created.name, kind }),
        (refused) =>
          new ScriptCreatedNotLinked({
            id: created.id,
            name: created.name,
            path: refused.path,
            ...(refused._tag === "ProjectFileUnavailable"
              ? { code: refused.code }
              : {}),
            ...Option.match(sectionSaid, {
              onNone: () => ({}),
              onSome: (beside) => ({ beside }),
            }),
          }),
      );
    }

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

    if (!announcedFirst) yield* announce;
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

/**
 * What to do about a script that exists and a directory that is not linked
 * to it. Beside a `scripts` section the link is not what names the script,
 * and `scripts link --id` refuses there: the remedy speaks of the section.
 */
const notLinkedRemedy = (failure: ScriptCreatedNotLinked): string => {
  const { beside } = failure;
  if (beside === undefined) {
    return `Run \`bunny scripts link --id ${failure.id}\` once the directory can be linked.`;
  }
  switch (beside.section) {
    case "id-written":
      return `${beside.config} names it (scripts.id).`;
    case "id-not-written":
      return `Set scripts.id to ${failure.id} in ${beside.config}.`;
    case "names-another":
      return `${beside.config} names another script (scripts.id), and was left as it is.`;
  }
};

/** How the failures of `create` read, beside the family's. */
export const createErrors = {
  ScriptNameRequired: { message: "Script name is required." },
  FlagGivenTwice: (failure: FlagGivenTwice) => flagGivenTwiceError(failure),
  DomainNeedsPullZone: {
    message: "--domain requires a linked pull zone.",
    hint: "Drop --no-pull-zone to attach a custom domain.",
  },
  ScriptTypeRequired: {
    message: "Script type is required.",
    hint: "Pass --type standalone or --type middleware.",
  },
  ScriptCreatedNotLinked: (failure: ScriptCreatedNotLinked) => ({
    message:
      failure.code === undefined
        ? `Created script "${failure.name}" (${failure.id}), but did not link this directory: refusing to write ${failure.path}, which leads outside the project.`
        : `Created script "${failure.name}" (${failure.id}), but did not link this directory: could not write ${failure.path} (${failure.code}).`,
    hint: `The script exists: do not create it again. ${notLinkedRemedy(failure)}`,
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
