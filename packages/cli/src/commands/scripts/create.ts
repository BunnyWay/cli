import { basename } from "node:path";
import { CURRENT_VERSION } from "@bunny.net/config";
import {
  PROJECT_CONFIG_FILE,
  Progress,
  ProjectConfig,
} from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  type CreationJudge,
  type CreationRefused,
  type CreationUnpreparable,
  type LinkRefusal,
  linkedZoneOf,
  linkFileText,
  type NewScript,
  NewScriptNotRecorded,
  prepareCreationRecord,
  pullZoneNamed,
  recordCreatedHere,
  rememberedKind,
  type Script,
  type ScriptCreationUnread,
  type ScriptId,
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
import {
  boundConfig,
  configSuffix,
  rerun,
  shownConfig,
} from "./config-flag.ts";
import { creationMayHaveHappened } from "./deploy.ts";
import { createdDocument, kindLabel } from "./documents.ts";
import {
  addedButUnreadMessage,
  setupFailureMessage,
  setupHostname,
} from "./domains/flow.ts";
import { failureMessage, scripts } from "./family.ts";
import { askKind, kindNamed } from "./kind-question.ts";
import { cannotCreateGiven } from "./link-record.ts";
import {
  printableKey,
  printablePath,
  scriptsConfigErrors,
} from "./project-config.ts";
import {
  type ConfigUnusable,
  CREATION_RECORD,
  fromNewerCli,
  linkUnusableHint,
  linkUnusableMessage,
  NO_READ_PERMISSION_CODES,
  READ_ONLY_CODES,
  textHere,
} from "./project-text.ts";
import {
  newScriptNotRecordedError,
  notRecordedLine,
  recordedWarnings,
  shownFrom,
  wroteCreatedLine,
} from "./recording-lines.ts";
import { type ConfigArgs, configOption } from "./selector-flags.ts";
import { type TextFlag, textFlag } from "./text-flag.ts";

const COMMAND = "create [name]";
const DESCRIPTION = "Create a new Edge Script on bunny.net.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION =
  "Script name (default: scripts.name of bunny.jsonc, else the directory's name)";
const ARG_TYPE = "type";
const ARG_TYPE_DESCRIPTION =
  "Script type: standalone or middleware (default: scripts.type of bunny.jsonc, else the type .bunny/script.json remembers; asked in a terminal)";
const ARG_PULL_ZONE = "pull-zone";
const ARG_PULL_ZONE_DESCRIPTION =
  "Create a linked pull zone (default: true). Use --no-pull-zone to skip.";
const ARG_PULL_ZONE_NAME = "pull-zone-name";
const ARG_PULL_ZONE_NAME_DESCRIPTION = "Name for the linked pull zone";
const ARG_LINK = "link";
const ARG_LINK_DESCRIPTION =
  "Record the new script in this directory's bunny.jsonc (default: true). Use --no-link to skip.";
const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION =
  "Add a custom domain to the new script's pull zone (prompted when interactive)";

export interface CreateArgs extends ConfigArgs {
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

/** No flag, no section, no link file and no answer says which kind of script to create. */
export class ScriptTypeRequired extends Data.TaggedError(
  "ScriptTypeRequired",
) {}

/** `--config` and `--no-link` were given together: the first names where the script is recorded, the second says to record it nowhere. Refused before anything else of `create`. */
export class CreateConfigWithoutLink extends Data.TaggedError(
  "CreateConfigWithoutLink",
)<{
  /** The file given to `--config`, from the working directory. */
  readonly path: string;
}> {}

/**
 * Why `create` records nothing in this directory, and so creates nothing:
 * the rule's refusals and the preparation's, each with the paths as the
 * person reads them from where they are.
 */
export type CreateRefusal =
  | {
      readonly kind: "link-unusable";
      readonly link: string;
      readonly reason: LinkRefusal;
    }
  | {
      readonly kind: "linked-elsewhere";
      readonly link: string;
      readonly id: ScriptId;
    }
  | {
      readonly kind: "unusable";
      readonly path: string;
      readonly why: ConfigUnusable;
    }
  | {
      readonly kind: "names-a-script";
      readonly path: string;
      readonly id: ScriptId;
    }
  | {
      readonly kind: "version";
      readonly path: string;
      /** The file's own value, none when it has no `version`: printed escaped when it is text, and as a fixed word otherwise. */
      readonly found: Option.Option<unknown>;
    }
  | {
      readonly kind: "cannot-take";
      readonly path: string;
      readonly why: Extract<
        CreationUnpreparable,
        { readonly kind: "cannot-take" }
      >["why"];
    }
  /** No file here, and none can be made in the working directory, with the system's code. The directory is never printed: it is the one the person is in. */
  | { readonly kind: "cannot-create"; readonly code: string };

/**
 * `create` would record the new script in this directory and cannot, or
 * the directory is another script's: found out before anything is asked,
 * before the login is looked at and before anything is sent. Nothing was
 * created. A tag of `create`'s own: the family words the failures it is
 * made from in its own way, with remedies `create` does not offer.
 */
export class CreateRefused extends Data.TaggedError("CreateRefused")<{
  readonly reason: CreateRefusal;
  /** The file given to `--config`, from the working directory: the remedies then name it, and none offers `--no-link`. */
  readonly config: Option.Option<string>;
}> {}

/** How `create` judges the run's file: by its text, worded at the name the person reads, and a read the system refused by its code. */
const creationJudge = (
  config: Option.Option<string>,
): CreationJudge<ConfigUnusable> => {
  const file = shownConfig(config, PROJECT_CONFIG_FILE);
  return {
    judge: (text) => textHere(text, file, file),
    unreadable: (code) => ({ kind: "unreadable", code }),
  };
};

/** A refusal of the rule or of the preparation, with the paths the person reads. `create`'s gather never answers `not-plain`: the run's file is read through a link, as every command reads it. `run` is the run's file: its path is the one the sentences name. */
const refusalOf = (
  refused: Exclude<CreationRefused<ConfigUnusable>, { kind: "not-plain" }>,
  from: string,
  run: { readonly path: string; readonly given: boolean },
): CreateRefusal => {
  const shown = shownFrom(from, run.path);
  const path = run.given ? printablePath(shown) : shown;
  switch (refused.kind) {
    case "link-unusable":
      return {
        kind: "link-unusable",
        link: shownFrom(from, refused.link),
        reason: refused.reason,
      };
    case "linked-elsewhere":
      return {
        kind: "linked-elsewhere",
        link: shownFrom(from, refused.link),
        id: refused.id,
      };
    case "unusable":
      return { kind: "unusable", path, why: refused.why };
    case "names-a-script":
      return { kind: "names-a-script", path, id: refused.id };
    case "version":
      return { kind: "version", path, found: refused.found };
    case "cannot-take":
      return {
        kind: "cannot-take",
        path: shownFrom(from, refused.path),
        why: refused.why,
      };
    case "cannot-create":
      return { kind: "cannot-create", code: refused.code };
  }
};

/** What `create` leaves: the document `--output json` prints, and whether a custom domain that was asked for could not be added. */
export interface CreateResult {
  readonly document: ReturnType<typeof createdDocument>;
  readonly exitCode: 0 | 1;
}

/**
 * `scripts create`, as a function a test can run on in-memory ports and
 * scripted services. The name of the run's file's directory is the
 * script's when nothing else names it.
 *
 * In order:
 *
 * 0. Given `--config`, `--no-link` is refused first.
 * 1. The flags are read. A flag given twice, a missing name and `--domain`
 *    with `--no-pull-zone` are refused here.
 * 2. Unless `--no-link`, the run's file is judged (the working directory's
 *    `bunny.jsonc`, or the file given to `--config`) and the link that
 *    counts (none, given a file), by the model's one rule
 *    (`creationRecord`), and whether the directory can take the write. A
 *    refusal fails the command here, as `CreateRefused`: before any
 *    question, before the login is looked at, with nothing sent.
 * 3. The name and the kind are the rule's: a flag, else the section's
 *    value, else the directory's name and the kind a link remembers. With
 *    no kind, it is asked, or required.
 * 4. The login.
 * 5. The script is created and recorded in `bunny.jsonc` in one region an
 *    interrupt does not cut (`recordCreatedHere`): one write holds the id,
 *    the name, the type and the linked pull zone, and a link file that
 *    was read beside the written file is removed. A write that fails once
 *    the script exists is `NewScriptNotRecorded`: exit 1, and nothing
 *    below runs.
 * 6. The custom domain, the browser offer, the closing hint. A custom
 *    domain that cannot be set up is a warning in text mode; under JSON
 *    one that could not be added is in the document, with exit code 1.
 *
 * With `--no-link` no `bunny.jsonc` is read or written and nothing of step
 * 2 applies. The nearest link file is still read, for the kind alone, and
 * one that cannot be read fails the command as it always did.
 *
 * Limits. The warnings printed from what the region answered (a kept
 * name or type, a name left out, a zone left alone, a link not removed, a
 * file above) are lost to an interrupt that arrived during the region.
 * The region holds a request: if the API never answers, an interrupt waits
 * in silence.
 */
export const runCreate = (
  args: CreateArgs & Pick<GlobalArgs, "output" | "verbose">,
) =>
  Effect.gen(function* () {
    // The run's file, asked once: whether the run was given one, and the directory whose name a script is named by when nothing else names it.
    const run = yield* Effect.flatMap(ProjectConfig, (config) =>
      config.runFile(),
    );
    const config = yield* boundConfig;
    // First: `--config` names where to record the script, and `--no-link` says to record it nowhere.
    if (Option.isSome(config) && args[ARG_LINK] === false) {
      return yield* Effect.fail(
        new CreateConfigWithoutLink({ path: config.value }),
      );
    }
    const directoryName = basename(run.directory);
    const output = yield* Output;
    // Whether someone reads the output: stdout alone decides, whatever stdin is.
    const interactive = yield* Effect.flatMap(Interactivity, (interactivity) =>
      interactivity.stdoutIsTerminal(args.output),
    );

    // The four flags that take text, read as what the parser really hands over.
    const nameGiven = yield* textFlag(ARG_NAME, args[ARG_NAME]);
    // `--no-name` gives no name and the name is then required; only with no name flag at all is another name looked for.
    const nameFlag =
      args[ARG_NAME] === undefined
        ? Option.none<string>()
        : Option.some(Option.getOrElse(nameGiven, () => ""));
    if (Option.contains(nameFlag, "")) {
      return yield* Effect.fail(new ScriptNameRequired());
    }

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
    // Given twice it arrives as a list, which names no kind. It is refused here, so no other kind is taken in its place in silence.
    const kindFlag = Option.flatMap(
      yield* textFlag(ARG_TYPE, args[ARG_TYPE]),
      kindNamed,
    );
    // Whether the directory becomes the script's project: its `bunny.jsonc` is written.
    const linked = args[ARG_LINK] !== false;

    // The directory is judged before anything is asked: gathered and judged in the project module, with the rule's answer and whether the write it plans can be made.
    const prepared = yield* Effect.transposeMapOption(
      linked ? Option.some({ kind: "here" } as const) : Option.none(),
      (where) =>
        Effect.flatMap(
          prepareCreationRecord(
            where,
            { name: nameFlag, kind: kindFlag, directoryName },
            { wantsZone },
            { ...CREATION_RECORD, ...creationJudge(config) },
          ),
          Either.match({
            onLeft: ({ directory, refused }) =>
              refused.kind === "not-plain"
                ? Effect.dieMessage(
                    "create's gather answered not-plain, which it never gathers.",
                  )
                : Effect.fail(
                    new CreateRefused({
                      reason: refusalOf(refused, directory, run),
                      config,
                    }),
                  ),
            onRight: (answer) =>
              Effect.succeed({
                ...answer,
                found: {
                  from: answer.directory,
                  above: Option.map(answer.above, (above) =>
                    shownFrom(answer.directory, above),
                  ),
                  file: shownConfig(config, PROJECT_CONFIG_FILE),
                },
              }),
          }),
        ),
    );

    // The name and the kind: the rule's answer in a directory that is recorded in; with `--no-link` the flag, else the directory's name, and the kind the nearest link file remembers.
    let name: string;
    let known: Option.Option<CreatableKind>;
    if (Option.isSome(prepared)) {
      const answer = prepared.value;
      name = answer.name.value;
      known = Option.map(answer.kind, (kind) => kind.value);
      // Which file gave a default, said before anything is asked or sent. Only the keys a value was taken from are named.
      const taken = [
        ...(answer.name.from === "section" ? ["scripts.name"] : []),
        ...(Option.exists(answer.kind, (kind) => kind.from === "section")
          ? ["scripts.type"]
          : []),
      ];
      if (taken.length > 0) {
        yield* output.info(
          `Using ${shownConfig(config, PROJECT_CONFIG_FILE)} (${taken.join(", ")})`,
        );
      }
    } else {
      name = Option.getOrElse(nameFlag, () => directoryName);
      const link = yield* linkFileText;
      known = Option.orElse(kindFlag, () =>
        Option.flatMap(link, rememberedKind),
      );
    }
    if (name === "") return yield* Effect.fail(new ScriptNameRequired());
    const kind = yield* Option.match(
      Option.isNone(known) && interactive ? yield* askKind : known,
      {
        onNone: () => Effect.fail(new ScriptTypeRequired()),
        onSome: (chosen) => Effect.succeed(chosen),
      },
    );

    // A missing login is said before anything is shown to be under way.
    yield* requireLogin;
    const request: NewScript = {
      name,
      kind,
      pullZone: wantsZone
        ? Option.some(pullZoneNamed(Option.getOrUndefined(zoneName)))
        : Option.none(),
    };
    const creating = `Creating script ${printableKey(name)}...`;
    // A creation that failed and may have created the script all the same is said as that, in both forms of the command: the failure that follows is the creation's own.
    const creationFailed = (
      failure: Parameters<typeof creationMayHaveHappened>[0],
    ) =>
      Option.match(creationMayHaveHappened(failure), {
        onNone: () => Effect.void,
        onSome: (why) =>
          output.warn(
            `Script ${printableKey(name)} may have been created: ${why}. Run \`bunny scripts list\` before creating it again.`,
          ),
      });
    // For a person, that the script exists is said as soon as it does. Under JSON it is not printed at all, as before.
    const announce = (script: Script) =>
      args.output === "json"
        ? Effect.void
        : output.success(
            `Created script ${printableKey(script.name)} (${script.id}).`,
          );

    let created: Script;
    if (Option.isSome(prepared)) {
      const { recordable, found } = prepared.value;
      const progress = yield* Progress;
      const recorded = yield* recordCreatedHere(recordable, request, {
        // The step is shown over the creation alone: it is gone when a line below is printed.
        creating: Effect.asVoid(progress.start(creating)),
        created: announce,
        creationFailed,
        recorded: (script, file) =>
          output.success(
            wroteCreatedLine(script.id, file, (path) =>
              shownFrom(found.from, path),
            ),
          ),
        notRecorded: (failure) =>
          output.warn(
            notRecordedLine(
              failure,
              shownFrom(found.from, failure.path),
              config,
            ),
          ),
      }).pipe(
        // Worded from its own fields: the path the person reads is put in it here.
        Effect.catchTag("NewScriptNotRecorded", (failure) =>
          Effect.fail(
            new NewScriptNotRecorded({
              id: failure.id,
              scriptName: failure.scriptName,
              path: shownFrom(found.from, failure.path),
              reason: failure.reason,
              planned: failure.planned,
            }),
          ),
        ),
      );
      created = recorded.script;
      for (const line of recordedWarnings(recorded, kind, found)) {
        yield* output.warn(line);
      }
    } else {
      created = yield* Progress.step(creating)(
        Effect.flatMap(ScriptRepository, (repository) =>
          repository.create(request),
        ),
      ).pipe(Effect.tapError(creationFailed));
      yield* announce(created);
    }

    // The zone of a script just created, by the model's one rule for it: the first, where `pullZoneOf` would call several ambiguous and leave none, and the command would then act as if the script had no zone.
    const zone = linkedZoneOf(created);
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
        // In a directory that is not the script's project the commands to run later name the script; a run given its file names that file.
        const idSuffix = `${linked ? "" : ` --id ${created.id}`}${configSuffix(config)}`;
        const setUp = yield* Effect.either(
          setupHostname({
            zone: PullZoneId.make(zone.value.id),
            name: domain.value,
            sslHint: `bunny scripts domains ssl ${domain.value}${idSuffix}`,
            retryHint: `bunny scripts domains add ${domain.value}${idSuffix}`,
            interactive,
            verbose: args.verbose,
            // The DNS zone is linked only in a directory that is this script's project; never for a run given its file, which records nothing of the zone (owner, 2026-12-08).
            linkDirectory: linked && !run.given,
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
      yield* output.dim(`  Deploy:  ${rerun("deploy <file>", config)}`);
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

/** The remedy both refusals of a directory that is another script's give; for a run given its file, another file. */
const elsewhereHint = (bound: boolean): string =>
  bound
    ? "Pass --config with another file to record the script there."
    : "Pass --no-link to create a script without recording it here, or run create in another directory.";

/** A remedy, with `, or pass --no-link` where `--no-link` may be passed: never for a run given its file. */
const orNoLink = (remedy: string, bound: boolean): string =>
  bound ? `${remedy}.` : `${remedy}, or pass --no-link.`;

/** The remedy for a configuration file that could not be read, by its code: one the process may not read is to be made readable, and a directory of that name removed, or, given to `--config`, named again. */
const configUnreadableHint = (
  path: string,
  code: string,
  bound: boolean,
): string => {
  if (NO_READ_PERMISSION_CODES.includes(code)) {
    return orNoLink(`Make ${path} readable`, bound);
  }
  if (code === "EISDIR") {
    return bound
      ? "Pass the path of a file to --config."
      : `Remove ${path}, or pass --no-link.`;
  }
  return orNoLink("Fix it", bound);
};

/**
 * How each refusal reads, with a remedy that works.
 *
 * A link that cannot be read is to be removed, or, where the process may
 * not read it, made readable first (it may name a script, and a removal
 * would pass the refusal that script is owed). `--no-link` is not offered
 * for it: that form still reads the nearest link, for the kind, and fails
 * on the same file. A `.bunny` that is a symbolic link is the
 * exception: removing the link file changes nothing there, and `--no-link`
 * does not read through the family's check of a plain file. (Under
 * `--no-link` itself a link that cannot be read fails with the family's
 * `ProjectFileUnavailable`, as it always did, in the family's sentence and
 * with no hint: a hint there would need a second wording under the
 * family's tag.)
 */
const refusedPresentation = (
  reason: CreateRefusal,
  config: Option.Option<string>,
): { readonly message: string; readonly hint?: string } => {
  const bound = Option.isSome(config);
  switch (reason.kind) {
    case "link-unusable":
      return {
        message: linkUnusableMessage(reason.link, reason.reason),
        hint: linkUnusableHint(reason.link, reason.reason),
      };
    case "linked-elsewhere":
      return {
        message: `This directory is linked to script ${reason.id} (${reason.link}).`,
        hint: elsewhereHint(bound),
      };
    case "names-a-script":
      return {
        message: `${reason.path} names script ${reason.id} already (scripts.id).`,
        hint: elsewhereHint(bound),
      };
    case "version":
      return {
        message: `${reason.path} has no version this CLI can add a scripts section under (${Option.match(
          reason.found,
          {
            onNone: () => "none",
            // The file's own value: escaped when it is text, and never printed when it is anything else.
            onSome: (found) =>
              typeof found === "string" ? printableKey(found) : "not text",
          },
        )}).`,
        // Only a version a newer CLI could have written is one an update brings: no version, or anything else, is to be set in the file.
        hint: Option.exists(reason.found, fromNewerCli)
          ? orNoLink("Update the CLI", bound)
          : orNoLink(`Set "version": "${CURRENT_VERSION}" in it`, bound),
      };
    case "unusable":
      switch (reason.why.kind) {
        case "unreadable":
          return {
            message:
              bound && reason.why.code === "EISDIR"
                ? `${reason.path} is a directory, not a configuration file.`
                : `Could not read ${reason.path} (${reason.why.code}).`,
            hint: configUnreadableHint(reason.path, reason.why.code, bound),
          };
        case "blank":
          return {
            message: `${reason.path} holds no configuration.`,
            hint: orNoLink("Remove it", bound),
          };
        case "invalid": {
          // The family's own sentence and its list of issues, then what `create` offers.
          const invalid = scriptsConfigErrors.ScriptsConfigInvalid(
            reason.why.failure,
          );
          return {
            message: invalid.message,
            hint: `${invalid.hint}\n${orNoLink("Fix it", bound)}`,
          };
        }
      }
      break;
    case "cannot-take":
      switch (reason.why.kind) {
        case "unavailable":
          return {
            message: `${reason.path} cannot take the new script (${
              READ_ONLY_CODES.includes(reason.why.code)
                ? "the file is read-only"
                : reason.why.code
            }).`,
            hint: orNoLink("Make the file writable", bound),
          };
        case "edit":
          return {
            message: `${reason.path} cannot take the new script (a comment is where it would go).`,
            hint: orNoLink("Move the comment", bound),
          };
      }
      break;
    case "cannot-create":
      if (Option.isSome(config)) {
        return cannotCreateGiven(config.value, reason.code);
      }
      return {
        message: `bunny.jsonc cannot be created in this directory (${reason.code}).`,
        hint: READ_ONLY_CODES.includes(reason.code)
          ? "Make the directory writable, or pass --no-link."
          : "Pass --no-link.",
      };
  }
};

/** How the failures of `create` read, beside the family's. */
export const createErrors = {
  ScriptNameRequired: { message: "Script name is required." },
  DomainNeedsPullZone: {
    message: "--domain requires a linked pull zone.",
    hint: "Drop --no-pull-zone to attach a custom domain.",
  },
  ScriptTypeRequired: {
    message: "Script type is required.",
    hint: "Pass --type standalone or --type middleware.",
  },
  CreateRefused: (failure: CreateRefused) =>
    refusedPresentation(failure.reason, failure.config),
  CreateConfigWithoutLink: (failure: CreateConfigWithoutLink) => ({
    message: "--config and --no-link cannot be used together.",
    hint: `Leave out --no-link to record the script in ${printablePath(failure.path)}, or leave out --config.`,
  }),
  NewScriptNotRecorded: newScriptNotRecordedError,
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
 * By default the script name is the `scripts.name` of the directory's
 * `bunny.jsonc`, else the current directory name; a linked pull zone is
 * created; and the script is recorded in the directory's `bunny.jsonc`
 * (its id, name, type and linked pull zone), which is made when there is
 * none.
 *
 * @example
 * ```bash
 * # Create, named by scripts.name of bunny.jsonc, else by the directory; recorded in bunny.jsonc
 * bunny scripts create
 *
 * # Explicit name, middleware type, no pull zone
 * bunny scripts create my-script --type middleware --no-pull-zone
 *
 * # Create without recording it here (bunny.jsonc untouched)
 * bunny scripts create my-script --no-link
 * ```
 */
export const scriptsCreateCommand = scripts.flow<CreateArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    [
      "$0 scripts create",
      "Create, named by scripts.name of bunny.jsonc, else by the directory",
    ],
    [
      "$0 scripts create my-script --type middleware",
      "Create a middleware script with an explicit name",
    ],
    [
      "$0 scripts create my-script --no-pull-zone --no-link",
      "Skip the pull zone and leave bunny.jsonc untouched",
    ],
    [
      "$0 scripts create my-script --domain shop.example.com",
      "Create and attach a custom domain",
    ],
  ],

  builder: (yargs) =>
    configOption(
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
      "record",
    ),

  run: (args) => runCreate(args),

  json: (result) => result.document,
  exitCode: (result) => result.exitCode,

  errors: createErrors,
});
