import { basename, join, relative, resolve } from "node:path";
import { CURRENT_VERSION } from "@bunny.net/config";
import {
  PROJECT_CONFIG_FILE,
  type ProcessNotStarted,
  Progress,
} from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  type CreationRefused,
  CUSTOM_TEMPLATE_KIND,
  catalogueConsent,
  chooseManager,
  configuredNameFrom,
  customTemplate,
  defaultTemplate,
  type EditDefect,
  type FetchedProject,
  fetchTemplate,
  givenConsent,
  initialiseGit,
  install,
  type KindGiven,
  keptOfAnother,
  linkedZoneOf,
  NESTED_BUDGET,
  type NestedRecord,
  NewScriptNotRecorded,
  namesAccountKey,
  nestedRecords,
  ProjectFiles,
  type ProjectKind,
  type ProjectRecordHow,
  type ProjectRefusalReason,
  type ProjectRefused,
  type ProjectRemovals,
  prepareCreationRecord,
  pullZoneNamed,
  type RecordedProject,
  type RemovalsFate,
  recordCreatedHere,
  recordProject,
  removalsFailedCode,
  removalsWritten,
  type Script,
  type ScriptCreationUnread,
  type ScriptId,
  type Template,
  TemplateConflict,
  type TemplateFetchFailed,
  type TemplateNotFound,
  type TemplateRecords,
  type TemplateRecordsBlock,
  templateNamed,
  templatesFor,
} from "@bunny.net/scripting";
import {
  type DomainName,
  domainNameFrom,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import type { SharedFailure } from "@/core/effect/api-failures.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { offerToOpen } from "./browser-offer.ts";
import { initDocument } from "./documents.ts";
import { setupFailureMessage, setupHostname } from "./domains/flow.ts";
import { failureMessage, scripts } from "./family.ts";
import { askKind, kindNamed } from "./kind-question.ts";
import {
  issueLine,
  printableKey,
  printablePath,
  scriptsConfigErrors,
} from "./project-config.ts";
import { linkNotRemovedLine } from "./project-script.ts";
import {
  type ConfigUnusable,
  CREATION_RECORD,
  fromNewerCli,
  linkUnusableHint,
  linkUnusableMessage,
  NO_READ_PERMISSION_CODES,
  projectRecordHow,
  READ_ONLY_CODES,
  textHere,
} from "./project-text.ts";
import {
  newScriptNotRecordedError,
  notRecordedLine,
  shownFrom,
  wroteCreatedLine,
} from "./recording-lines.ts";
import {
  type FlagGivenTwice,
  flagGivenTwiceError,
  type TextFlag,
  textFlag,
} from "./text-flag.ts";

const COMMAND = "init";
const DESCRIPTION = "Create a new Edge Script project.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION = "Project directory name";
const ARG_TYPE = "type";
const ARG_TYPE_DESCRIPTION = "Script type";
const ARG_TEMPLATE = "template";
const ARG_TEMPLATE_DESCRIPTION = "Template name";
const ARG_TEMPLATE_REPO = "template-repo";
const ARG_TEMPLATE_REPO_ALIAS = "repo";
const ARG_TEMPLATE_REPO_DESCRIPTION =
  "Git repository URL or GitHub owner/repo shorthand to use as template";
const ARG_DEPLOY = "deploy";
const ARG_DEPLOY_DESCRIPTION = "Deploy after creation";
const ARG_GITHUB_ACTIONS = "github-actions";
const ARG_GITHUB_ACTIONS_DESCRIPTION =
  "Keep the template's GitHub Actions workflow for CI deploys (use --no-github-actions to remove it)";
const ARG_SKIP_GIT = "skip-git";
const ARG_SKIP_GIT_DESCRIPTION = "Skip git initialization";
const ARG_SKIP_INSTALL = "skip-install";
const ARG_SKIP_INSTALL_DESCRIPTION = "Skip dependency installation";
const ARG_INSTALL = "install";
const ARG_INSTALL_DESCRIPTION =
  "Install the template's dependencies without asking, which runs its install scripts (use --no-install to skip, as --skip-install)";

export interface InitArgs {
  [ARG_NAME]?: TextFlag;
  [ARG_TYPE]?: TextFlag;
  [ARG_TEMPLATE]?: TextFlag;
  [ARG_TEMPLATE_REPO]?: TextFlag;
  [ARG_DEPLOY]?: boolean;
  [ARG_GITHUB_ACTIONS]?: boolean;
  [ARG_SKIP_GIT]?: boolean;
  [ARG_SKIP_INSTALL]?: boolean;
  [ARG_INSTALL]?: boolean;
}

/** `--install` was given with `--skip-install`. Nothing was fetched. */
export class InstallFlagsConflict extends Data.TaggedError(
  "InstallFlagsConflict",
) {}

/** The project has no directory name. `json` says the run was under `--output json`, where nothing is asked, so the hint names the flag. */
export class DirectoryNameRequired extends Data.TaggedError(
  "DirectoryNameRequired",
)<{
  readonly json: boolean;
}> {}

/** The directory the project was to be made in is already there. `name` is as the person gave it. */
export class ProjectDirectoryTaken extends Data.TaggedError(
  "ProjectDirectoryTaken",
)<{
  readonly name: string;
}> {}

/** Nothing says which kind of script the project is for. `json` says the run was under `--output json`, where nothing is asked, so the hint names the flag. */
export class InitTypeRequired extends Data.TaggedError("InitTypeRequired")<{
  readonly json: boolean;
}> {}

/** The template question was cancelled, or nobody could answer it. */
export class TemplateSelectionRequired extends Data.TaggedError(
  "TemplateSelectionRequired",
) {}

/** Whether to install a fetched project's dependencies: at once, after asking, or not at all. */
export type InstallQuestion = "install" | "ask" | "skip";

/**
 * What `init` does about a fetched project's dependencies, before anyone
 * is asked. `--install` is consent and asks nothing. A custom repository
 * is installed only when a person says yes, and under JSON nobody is
 * asked, so it is not installed. A catalogue template is asked about in
 * the wizard only: a scripted run installs it without asking.
 */
export const installQuestion = (run: {
  readonly installFlag: boolean;
  readonly custom: boolean;
  readonly wizard: boolean;
  readonly json: boolean;
}): InstallQuestion => {
  if (run.installFlag) return "install";
  if (run.json) return run.custom ? "skip" : "install";
  return run.custom || run.wizard ? "ask" : "install";
};

/** What `init` leaves: the document `--output json` prints. */
export interface InitResult {
  readonly document: ReturnType<typeof initDocument>;
}

type Created = {
  readonly id: number;
  readonly name: string;
  readonly hostname: Option.Option<string>;
};

/** Why `init` records nothing in its project, at step 7 (`record`) or step 9 (`creation`): step 7's reasons, and one of step 9's own, a file that names a script by then. */
export type InitRefusalReason =
  | ProjectRefusalReason<ConfigUnusable>
  | { readonly kind: "names-a-script"; readonly id: ScriptId };

/**
 * `init` cannot record its project in the project's `bunny.jsonc`, at step
 * 7 or at step 9 (before anything is created): exit 1, with the project
 * kept, and at step 7 with git not run. Every fact its sentence needs is
 * here, decided by the model: the command compares nothing.
 */
export class InitRefused extends Data.TaggedError("InitRefused")<{
  readonly step: "record" | "creation";
  /** The project's directory, as the person reads it. */
  readonly directory: string;
  /** The directory's name as the section holds it: none when it cannot hold it. */
  readonly name: Option.Option<string>;
  readonly reason: InitRefusalReason;
  /** The removals planned to be written before the refusal. */
  readonly strip: Option.Option<ProjectRemovals>;
  /** The template's records as read; none when the file was not read. */
  readonly held: Option.Option<TemplateRecords>;
  /** What became of the removals written first. */
  readonly removed: RemovalsFate;
  /** The kind, as the file the refusal leaves says it: the run hint names `--type` where it does not name it. */
  readonly projectKind: ProjectKind;
  /** Whether the file as left holds a `scripts.name` other than the directory's; none when that cannot be known. */
  readonly nameStays: Option.Option<boolean>;
}> {}

/** A template's id as printed: its digits when it is a safe positive whole number, which is all an id can be; anything else is not printed. */
const idShown = (id: unknown): Option.Option<string> =>
  typeof id === "number" && Number.isSafeInteger(id) && id > 0
    ? Option.some(String(id))
    : Option.none();

/** A template's text value as printed: escaped when it is text, never printed otherwise. */
const textShown = (value: unknown): Option.Option<string> =>
  typeof value === "string" ? Option.some(printableKey(value)) : Option.none();

/** A removed value in brackets after its key, as a removal line prints it; nothing where it is not printed. */
const shownBeside = (shown: Option.Option<string>): string =>
  Option.match(shown, { onNone: () => "", onSome: (value) => ` (${value})` });

/** Items as a list read aloud: `a`, `a and b`, `a, b and c`. */
const listed = (items: ReadonlyArray<string>): string =>
  items.length <= 1
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** How many zones, as a count with its noun. */
const zonesCounted = (zones: number): string =>
  zones === 1 ? "1 pull zone" : `${zones} pull zones`;

/** How many of a file's records a line lists before it counts the rest: a file of 1 MiB can name some 47,000 ids. */
const RECORDS_LISTED = 10;

/** The records of the template's account the file holds, as a list of what they name, the first `RECORDS_LISTED` and then how many more: never the template's name. */
const heldRecords = (held: TemplateRecords): string => {
  const ids = [
    ...new Set(
      held.ids.map((id) =>
        Option.match(idShown(id), {
          onNone: () => "an id",
          onSome: (digits) => `script ${digits}`,
        }),
      ),
    ),
  ];
  const bindings = [
    ...new Set(
      held.bindings.map((binding) =>
        Option.match(textShown(binding), {
          onNone: () => "a binding",
          onSome: (shown) => `storage zone ${shown}`,
        }),
      ),
    ),
  ];
  const items = [
    ...ids,
    ...(held.zones > 0 ? [zonesCounted(held.zones)] : []),
    ...bindings,
  ];
  return listed(
    items.length > RECORDS_LISTED
      ? [
          ...items.slice(0, RECORDS_LISTED),
          `${items.length - RECORDS_LISTED} more`,
        ]
      : items,
  );
};

/** The keys of the template's account the file holds, by their path, for a remedy that names them. */
const heldKeys = (held: TemplateRecords): string =>
  listed([
    ...(held.ids.length > 0 ? ["scripts.id"] : []),
    ...(held.zones > 0 ? ["scripts.pullZones"] : []),
    ...(held.bindings.length > 0 ? ["scripts.assets.binding"] : []),
  ]);

/** The link file of a project, under its directory: the only one `init` looks at. */
const LINK_FILE = join(".bunny", "script.json");

/** The three account keys, named in a remedy where the file was not read. */
const ANY_RECORD =
  "scripts.id, scripts.pullZones or scripts.assets.binding of the template's";

/** The remedy of a file that stays and of which nothing could be read: any key of the template's account it holds is to go. Nothing where the records were read: the row or the suffix that names the template's records the refusal left names them. */
const unreadRecords = (failure: InitRefused): ReadonlyArray<string> =>
  Option.isNone(failure.held) ? [`remove any ${ANY_RECORD}`] : [];

/** Whether a path the decoder reports is inside one of the account's keys, which the remedy removes anyway. */
const inAccountKey = (path: string): boolean =>
  path === "scripts.id" ||
  path === "scripts.pullZones" ||
  path.startsWith("scripts.pullZones.") ||
  path.startsWith("scripts.pullZones[") ||
  path === "scripts.assets.binding";

/** The sentence's first letter in capitals, whichever fragment comes first. */
const capitalised = (text: string): string =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** A borrowed hint, without its full stop, so that the run hint can follow it. */
const withoutStop = (text: string): string =>
  text.endsWith(".") ? text.slice(0, -1) : text;

/** The kind's flag of the run hint: named whenever the file's `type` does not make the chosen kind. */
const createCommand = (kind: ProjectKind): string =>
  kind.names
    ? "bunny scripts create"
    : `bunny scripts create --type ${kind.chosen}`;

/** The run hint, lower case, for the end of a hint. */
const runHint = (failure: InitRefused): string =>
  `run \`${createCommand(failure.projectKind)}\` in ${failure.directory}.`;

/** The name clause: where the file as left holds another name than the directory's, or where that cannot be known. Nothing where the directory's name is not one the section can hold: there is no name to set. */
const nameClause = (failure: InitRefused): Option.Option<string> =>
  Option.flatMap(failure.name, (name) =>
    Option.match(failure.nameStays, {
      onNone: () =>
        Option.some(
          `set scripts.name to ${printableKey(name)} if it has another`,
        ),
      onSome: (stays) =>
        stays
          ? Option.some(`set scripts.name to ${printableKey(name)}`)
          : Option.none(),
    }),
  );

/** A hint of the remedies, in order, then the name clause, then the run hint: `Fix it and set scripts.name to "a", then run …`. */
const composed = (
  failure: InitRefused,
  remedies: ReadonlyArray<string>,
  withName = true,
): string => {
  const named = withName ? nameClause(failure) : Option.none<string>();
  const before = Option.match(named, {
    onNone: () => remedies.join(", "),
    onSome: (clause) =>
      remedies.length === 0 ? clause : `${remedies.join(", ")} and ${clause}`,
  });
  return capitalised(
    before === "" ? runHint(failure) : `${before}, then ${runHint(failure)}`,
  );
};

/** The defect's hint: the run hint alone, which does not blame the file. */
const defectHint = (failure: InitRefused): string =>
  capitalised(runHint(failure));

/** What a defect of the edit was, for `--verbose`. */
const defectLine = (file: string, defect: EditDefect): string => {
  switch (defect.kind) {
    case "threw":
      return `init: the edit of ${file} threw ${defect.name}`;
    case "nothing":
      return `init: the edit of ${file} answered nothing`;
  }
};

/** Why the template's records cannot be taken out, in words: the decoder's issue as the family words it. */
const blockedWords = (cause: TemplateRecordsBlock): string => {
  switch (cause.kind) {
    case "comment":
      return "a comment is beside a key to remove";
    case "key-twice":
      return issueLine({
        code: "duplicate-key",
        path: cause.path,
        ...Option.match(cause.key, {
          onNone: () => ({}),
          onSome: (key) => ({ key }),
        }),
      });
    case "scripts-twice":
      return issueLine({ code: "duplicate-key", path: "scripts" });
    case "too-deep":
      return "the section is nested too deep";
  }
};

/** The key written twice, to write once, when it is not one of the account's (whose remedy removes it anyway). */
const writeOnce = (cause: TemplateRecordsBlock): Option.Option<string> => {
  switch (cause.kind) {
    case "key-twice":
      return Option.match(cause.key, {
        onNone: () =>
          inAccountKey(cause.path)
            ? Option.none()
            : Option.some(`write ${cause.path} once`),
        onSome: (key) =>
          Option.some(`write key ${printableKey(key)} of ${cause.path} once`),
      });
    case "scripts-twice":
      return Option.some("write scripts once");
    case "comment":
    case "too-deep":
      return Option.none();
  }
};

/** The file of the project, as the person reads it. */
const fileOf = (failure: InitRefused): string =>
  join(failure.directory, PROJECT_CONFIG_FILE);

/** The row of a refusal: its message, and the remedy before the remedies of the suffix that names the template's records the refusal left and the run hint; or a whole hint of its own. `fileGoes` marks a remedy that removes or replaces the file itself: the file `create` then makes takes the directory's name, so no name clause is added. */
type Row =
  | {
      readonly message: string;
      readonly remedy: ReadonlyArray<string>;
      readonly fileGoes?: true;
    }
  | { readonly message: string; readonly hint: string };

/** Each reason's own sentence and remedy ("The refusals, worded"). */
const rowOf = (failure: InitRefused): Row => {
  const file = fileOf(failure);
  const link = join(failure.directory, LINK_FILE);
  const script =
    failure.step === "record" ? "the project's script" : "the new script";
  const { reason } = failure;
  switch (reason.kind) {
    case "unusable":
      switch (reason.why.kind) {
        case "unreadable": {
          const { code } = reason.why;
          const message = `Could not read ${file} (${code}).`;
          if (code === "EISDIR" || code === "EINVAL") {
            return { message, remedy: [`remove ${file}`], fileGoes: true };
          }
          // The file stays, and nothing of it was read: whatever of the template's account it holds is still there.
          return {
            message,
            remedy: [
              NO_READ_PERMISSION_CODES.includes(code)
                ? `make ${file} readable`
                : "fix it",
              ...unreadRecords(failure),
            ],
          };
        }
        case "blank":
          return {
            message: `${file} holds no configuration.`,
            remedy: ["remove it"],
            fileGoes: true,
          };
        case "invalid": {
          // The family's own sentence and its list of issues, then the remedy. A file that holds no object is replaced whole, so it gets no name clause.
          const { failure: invalidFailure } = reason.why;
          const invalid =
            scriptsConfigErrors.ScriptsConfigInvalid(invalidFailure);
          const replaced = invalidFailure.issues.includes(
            issueLine({ code: "root-not-object" }),
          );
          // A file fixed in place keeps whatever of the template's account a reader that could not read it did not see.
          return {
            message: invalid.message,
            hint: `${invalid.hint}\n${hintWith(
              failure,
              ["fix it", ...(replaced ? [] : unreadRecords(failure))],
              !replaced,
            )}`,
          };
        }
      }
      break;
    case "version":
      return {
        message: `${file} has no version this CLI can add a scripts section under (${Option.match(
          reason.found,
          {
            onNone: () => "none",
            // The file's own value: escaped when it is text, and never printed when it is anything else.
            onSome: (found) =>
              typeof found === "string" ? printableKey(found) : "not text",
          },
        )}).`,
        remedy: [
          Option.exists(reason.found, fromNewerCli)
            ? "update the CLI"
            : `set "version": "${CURRENT_VERSION}" in it`,
        ],
      };
    case "cannot-take":
      switch (reason.why.kind) {
        case "unavailable":
          return {
            message: `${file} cannot take ${script} (${
              READ_ONLY_CODES.includes(reason.why.code)
                ? "the file is read-only"
                : reason.why.code
            }).`,
            remedy: ["make the file writable"],
          };
        case "edit":
          return {
            message: `${file} cannot take ${script} (a comment is where it would go).`,
            remedy: ["move the comment"],
          };
      }
      break;
    case "cannot-create":
      return {
        message: `bunny.jsonc cannot be created in ${failure.directory} (${reason.code}).`,
        remedy: [
          READ_ONLY_CODES.includes(reason.code)
            ? `make ${failure.directory} writable`
            : "fix it",
        ],
      };
    case "not-plain":
      switch (reason.why) {
        case "link": {
          // The name is in the remedy itself: the file that replaces the link is the one whose name counts.
          const named = Option.match(failure.name, {
            onNone: () => "no scripts.name",
            onSome: (name) =>
              `whose scripts.name, if it has one, is ${printableKey(name)}`,
          });
          return {
            message: `${file} is a symbolic link: init records only in a plain file.`,
            remedy: [
              `remove it, or replace it with a plain file that holds no ${ANY_RECORD} and ${named}`,
            ],
            fileGoes: true,
          };
        }
        case "too-long":
          return {
            message: `${file} is over 1 MiB, the most init reads.`,
            remedy: [`shorten it, remove any ${ANY_RECORD}`],
          };
      }
      break;
    case "link-unusable":
      return {
        message: linkUnusableMessage(link, reason.reason),
        remedy: [
          reason.reason.kind === "not-plain" &&
          reason.reason.why === "directory-link"
            ? `make ${join(failure.directory, ".bunny")} a directory`
            : withoutStop(linkUnusableHint(link, reason.reason)),
        ],
      };
    case "linked-elsewhere":
      return {
        message: `${failure.directory} is linked to script ${reason.id} (${link}): the next \`bunny scripts\` command that needs a script writes that id into bunny.jsonc.`,
        remedy: [`remove ${link}`],
      };
    case "name-held":
      return {
        message: Option.match(reason.name, {
          onSome: (name) =>
            `scripts.name (${nameShown(reason.old)}) in ${file} cannot be replaced with ${printableKey(name)}: a comment is beside it.`,
          onNone: () =>
            `scripts.name (${nameShown(reason.old)}) in ${file} cannot be removed: a comment is beside it.`,
        }),
        // Where the directory's name cannot be held, the template's is to go: left there, it would name the script.
        remedy: [
          Option.isSome(reason.name)
            ? "move the comment"
            : "move the comment and remove scripts.name",
        ],
      };
    case "records-held": {
      const { cause } = reason;
      if (cause.kind === "too-deep") {
        return {
          message: `The scripts section of ${file} is nested too deep for init to find the template's records in it.`,
          remedy: [`remove the deep nesting and any ${ANY_RECORD}`],
        };
      }
      const held = Option.filter(failure.held, namesAccountKey);
      return Option.match(held, {
        onSome: (records) => ({
          message: `${file} names ${heldRecords(records)} of the template's, which cannot be taken out (${blockedWords(cause)}).`,
          remedy: [
            `remove every ${heldKeys(records)} (the template's)`,
            ...Option.toArray(writeOnce(cause)),
          ],
        }),
        // Only a file changed since the gather can block the strip with no account key in it: said by its cause alone.
        onNone: () => ({
          message: `${file} cannot be changed by init (${blockedWords(cause)}).`,
          remedy: [...Option.toArray(writeOnce(cause)), "check it"],
        }),
      });
    }
    case "records-not-taken":
      return Option.match(Option.filter(failure.held, namesAccountKey), {
        onSome: (records) => ({
          message: `${file} names ${heldRecords(records)} of the template's, which init could not take out.`,
          remedy: [`remove every ${heldKeys(records)} (the template's)`],
        }),
        onNone: () => ({
          message: `init could not change ${file}.`,
          hint: defectHint(failure),
        }),
      });
    case "unchangeable":
      return {
        message: `init could not change ${file}.`,
        hint: defectHint(failure),
      };
    case "changed":
      return {
        message: `${file} changed while init was recording in it.`,
        remedy: ["check it"],
      };
    case "names-a-script":
      return {
        message: `${file} names script ${reason.id} already (scripts.id).`,
        hint: `If script ${reason.id} is not the project's, remove scripts.id from ${file}, then ${runHint(failure)}`,
      };
  }
};

/** A name of the template's as printed. */
const nameShown = (name: unknown): string =>
  Option.getOrElse(textShown(name), () => "a name");

/** Whether the suffix that names the template's records the refusal left is added: the removals were not written, the file names a key of the account, and the row does not name them already. */
const suffixed = (failure: InitRefused): Option.Option<TemplateRecords> => {
  if (Option.isSome(removalsWritten(failure.removed))) return Option.none();
  switch (failure.reason.kind) {
    case "records-held":
    case "records-not-taken":
    case "unchangeable":
      return Option.none();
    case "not-plain":
    case "unusable":
    case "link-unusable":
    case "linked-elsewhere":
    case "name-held":
    case "version":
    case "cannot-take":
    case "cannot-create":
    case "changed":
    case "names-a-script":
      return Option.filter(failure.held, namesAccountKey);
  }
};

/** The hint of a row's remedies, with the suffix that names the template's records the refusal left where it is added, in its order: the write to make possible, the row's remedy, the removals, the name, the run. */
const hintWith = (
  failure: InitRefused,
  remedy: ReadonlyArray<string>,
  withName = true,
): string =>
  Option.match(suffixed(failure), {
    onNone: () => composed(failure, remedy, withName),
    onSome: (held) =>
      composed(
        failure,
        [
          ...Option.match(removalsFailedCode(failure.removed), {
            onNone: () => [],
            onSome: (code) => [`make ${fileOf(failure)} writable (${code})`],
          }),
          ...remedy,
          `remove every ${heldKeys(held)} (the template's)`,
        ],
        withName,
      ),
  });

/** How `InitRefused` reads: the row's sentence, the suffix that names the template's records the refusal left where it is added, and a hint that ends with the run hint. */
export const initRefusedPresentation = (
  failure: InitRefused,
): { readonly message: string; readonly hint: string } => {
  const row = rowOf(failure);
  const suffix = Option.match(suffixed(failure), {
    onNone: () => "",
    onSome: (held) => ` It names ${heldRecords(held)} of the template's.`,
  });
  return {
    message: `${row.message}${suffix}`,
    hint:
      "hint" in row
        ? row.hint
        : hintWith(failure, row.remedy, row.fileGoes !== true),
  };
};

/** The lines of what a write took out of the template's file, in order: each id, the zones, each binding. */
const removalLines = (
  removed: ProjectRemovals,
  file: string,
): ReadonlyArray<string> => [
  ...removed.ids.map(
    (id) =>
      `Removed scripts.id${shownBeside(idShown(id))} from ${file}: it named the template's script.`,
  ),
  // An empty list names no zone of the template's: it goes with the others, and nothing is said of it.
  ...(removed.zones > 0
    ? [
        `Removed scripts.pullZones from ${file}: it listed ${zonesCounted(removed.zones)} of the template's.`,
      ]
    : []),
  ...removed.bindings.map(
    (binding) =>
      `Removed scripts.assets.binding${shownBeside(textShown(binding))} from ${file}: it named the template's storage zone; \`bunny scripts deploy\` derives one from the script's name.`,
  ),
];

/** The lines of step 7's success, in order, each with its level. A file made new is silent. */
const recordedLines = (
  recorded: RecordedProject,
  directory: string,
  shown: (path: string) => string,
): ReadonlyArray<readonly ["warn" | "success", string]> => {
  const file = shown(recorded.path);
  const nameLines = (): ReadonlyArray<string> => {
    switch (recorded.name.kind) {
      case "replaced":
        return [
          `Replaced scripts.name in ${file} with ${printableKey(recorded.name.value)} (the template's was ${nameShown(recorded.name.old)}).`,
        ];
      case "removed":
        return [
          `Removed scripts.name (${nameShown(recorded.name.old)}) from ${file}: the directory's name (${printableKey(recorded.name.asked)}) is not one bunny.jsonc can hold; left there, the template's would name the script.`,
        ];
      case "written":
      case "kept":
      case "left-out":
        return [];
    }
  };
  const linkLines = (): ReadonlyArray<
    readonly ["warn" | "success", string]
  > => {
    switch (recorded.link.kind) {
      case "removed":
        return [
          [
            "success",
            `Removed ${shown(recorded.link.path)}: it named no script, and ${file} now records the project.`,
          ],
        ];
      case "not-removed":
        return [
          [
            "warn",
            linkNotRemovedLine(shown(recorded.link.path), recorded.link.reason),
          ],
        ];
      case "none-seen":
        return [];
    }
  };
  return [
    ...[...removalLines(recorded.removed, file), ...nameLines()].map(
      (line) => ["warn", line] as const,
    ),
    ...Option.match(recorded.above, {
      onNone: () => [],
      onSome: (above) => [
        [
          "warn",
          `${shown(above)} is not used in ${directory}: ${directory} now has its own bunny.jsonc.`,
        ] as const,
      ],
    }),
    ...linkLines(),
  ];
};

/**
 * The line for a file below the project that names something of an
 * account: what it names, that `init` left it, and the remedy, which is
 * both: removing the records keeps the template's from being used, and
 * the project's script is reached only from its own directory.
 * The paths are the template's names, printed through `printablePath`;
 * every value of the file is printed as the removal lines print it.
 */
const nestedLine = (
  record: NestedRecord,
  directory: string,
  shown: (path: string) => string,
): string => {
  const file = printablePath(shown(record.path));
  const below = printablePath(shown(record.directory));
  const where = `and run \`bunny scripts\` commands from ${directory}, not from inside ${below}.`;
  switch (record.kind) {
    case "config":
      return `${file} names ${heldRecords(record.records)} of the template's, and init did not change it: remove ${heldKeys(record.records)} from it, ${where}`;
    case "link":
      return `${file} names script ${record.id} of the template's, and init did not change it: remove it, ${where}`;
  }
};

/** The last line of the files below when the walk stopped at its budget: files further down were not read, so a file there that names something of an account is not named. */
const nestedCutLine = (directory: string): string =>
  `Files below ${directory} were not all checked: init reads at most ${NESTED_BUDGET / (1024 * 1024)} MiB of them. Before running \`bunny scripts\` commands from inside a subdirectory, check that its bunny.jsonc and .bunny/script.json name nothing of the template's.`;

/** The line said when the file keeps a `type` of the template's that is not the kind made: in its form without a creation, or with one. */
const keptTypeLine = (
  recorded: RecordedProject,
  file: string,
  created: Option.Option<number>,
): Option.Option<string> => {
  const chosen = recorded.projectKind.chosen;
  return Option.map(keptOfAnother(recorded.type), (template) =>
    Option.match(created, {
      onNone: () =>
        `${file} keeps "type": "${template}" from the template: \`bunny scripts create\` and \`bunny scripts deploy --force\` create a ${template} script from it. Set "type": "${chosen}" there to create a ${chosen} one.`,
      onSome: (id) =>
        `${file} keeps "type": "${template}" from the template, though script ${id} was created as ${chosen}. Set "type": "${chosen}" there so that the file says what the script is.`,
    }),
  );
};

/** A refusal of step 9's rule or preparation, as `init`'s reason: the link and the file are always the project's own, so no path is carried. */
const creationReason = (
  refused: CreationRefused<ConfigUnusable>,
): InitRefusalReason => {
  switch (refused.kind) {
    case "not-plain":
    case "unusable":
    case "version":
      return refused;
    case "names-a-script":
      return { kind: "names-a-script", id: refused.id };
    case "link-unusable":
      return { kind: "link-unusable", reason: refused.reason };
    case "linked-elsewhere":
      return { kind: "linked-elsewhere", id: refused.id };
    case "cannot-take":
      return { kind: "cannot-take", why: refused.why };
    case "cannot-create":
      return { kind: "cannot-create", code: refused.code };
  }
};

/**
 * Step 9's failures, by tag. Every failure of the request and of the
 * login is a warning with exit 0, as is an answer that cannot be read
 * (with its own sentence and hint): the project is made, and the script is
 * created later. A refusal, and a script created and not recorded, fail
 * the command (exit 1). A tag added to the union does not compile until it
 * has a case.
 */
export type CreationStepFailure =
  | Exclude<SharedFailure, LegacyFailure>
  | ScriptCreationUnread
  | NewScriptNotRecorded
  | InitRefused;

export type CreationStepOutcome =
  | {
      readonly kind: "warning";
      readonly message: string;
      readonly hint: string;
    }
  | {
      readonly kind: "fails";
      readonly failure: NewScriptNotRecorded | InitRefused;
    };

export const creationStepOutcome = (
  failure: CreationStepFailure,
): CreationStepOutcome => {
  switch (failure._tag) {
    case "NotLoggedIn":
    case "ProfileNotFound":
    case "ApiRejected":
    case "ApiDrift":
    case "ApiGarbled":
    case "ApiUnreachable":
    case "ApiInputRejected":
      return {
        kind: "warning",
        message: `Could not create script on bunny.net: ${failureMessage(failure)}`,
        hint: "  Run `bunny scripts create` from the project directory to retry.",
      };
    // An answer that cannot be read is no refusal: the script may have been created, and creating again may make a second one.
    case "ScriptCreationUnread":
      return {
        kind: "warning",
        message: `Could not confirm the script on bunny.net: bunny.net answered the creation of "${failure.name}" with success, in a form this version of the CLI cannot read: the script may exist.`,
        hint: "  Run `bunny scripts list` before creating it again: a second script of that name may be made.",
      };
    case "NewScriptNotRecorded":
    case "InitRefused":
      return { kind: "fails", failure };
  }
};

/**
 * What step 9's outcome does: a warning and its hint, and `init` goes on;
 * or the command's failure. The answer is declared, so an outcome with no
 * case does not compile.
 */
const creationStepTaken = (
  outcome: CreationStepOutcome,
): Effect.Effect<void, NewScriptNotRecorded | InitRefused, Output> => {
  switch (outcome.kind) {
    case "warning":
      return Effect.gen(function* () {
        const output = yield* Output;
        yield* output.warn(outcome.message);
        yield* output.dim(outcome.hint);
      });
    case "fails":
      return Effect.fail(outcome.failure);
  }
};

/** The custom domain a person types; a blank answer, a cancelled question and nobody to answer are all none. */
const askDomain = Effect.flatMap(Prompt, (prompt) =>
  prompt.text({ message: "Custom domain (leave blank to skip):" }),
).pipe(
  Effect.map(domainNameFrom),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<DomainName>()),
  ),
);

const offer = (message: string) =>
  Effect.flatMap(Prompt, (prompt) => prompt.offer({ message }));

/**
 * Step 9: the script, created and recorded in the project's `bunny.jsonc`.
 * The project is judged first, before the login is looked at: a
 * refusal is `InitRefused`. Then the login, then one region that creates
 * and writes (`recordCreatedHere`), with `init`'s own lines.
 */
const createAndRecord = (
  project: FetchedProject,
  kind: ProjectKind,
  paths: {
    readonly directory: string;
    readonly name: Option.Option<string>;
    readonly shown: (path: string) => string;
  },
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const name = basename(project.directory);
    const prepared = yield* prepareCreationRecord<ConfigUnusable>(
      project,
      {
        name: Option.some(name),
        kind: Option.some(kind.chosen),
        directoryName: name,
      },
      { wantsZone: true },
      {
        ...CREATION_RECORD,
        judge: (text) =>
          textHere(text, join(paths.directory, PROJECT_CONFIG_FILE)),
        unreadable: (code) => ({ kind: "unreadable", code }),
      },
    );
    if (Either.isLeft(prepared)) {
      const reason = creationReason(prepared.left.refused);
      return yield* Effect.fail(
        new InitRefused({
          step: "creation",
          directory: paths.directory,
          name: paths.name,
          reason,
          strip: Option.none(),
          held: Option.none(),
          removed: { kind: "none" },
          projectKind: kind,
          // Step 7 wrote the directory's name, or none: a name is known not to stay where the model read the section, and not known where it could not.
          nameStays: prepared.left.sectionRead
            ? Option.some(false)
            : Option.none(),
        }),
      );
    }
    // A missing login is said before anything is shown to be under way.
    yield* requireLogin;
    const progress = yield* Progress;
    const recorded = yield* recordCreatedHere(
      prepared.right.recordable,
      {
        name,
        kind: kind.chosen,
        pullZone: Option.some(pullZoneNamed(undefined)),
      },
      {
        creating: Effect.asVoid(progress.start(`Creating script "${name}"...`)),
        created: (script: Script) =>
          output.success(`Created script "${script.name}" (ID: ${script.id}).`),
        // What failed is said once, after the region, as a warning or as the command's failure.
        creationFailed: () => Effect.void,
        recorded: (script, file) =>
          output.success(wroteCreatedLine(script.id, file, paths.shown)),
        notRecorded: (failure) =>
          output.warn(notRecordedLine(failure, paths.shown(failure.path))),
      },
    ).pipe(
      // Worded from its own fields: the path the person reads is put in it here.
      Effect.catchTag("NewScriptNotRecorded", (failure) =>
        Effect.fail(
          new NewScriptNotRecorded({
            id: failure.id,
            scriptName: failure.scriptName,
            path: paths.shown(failure.path),
            reason: failure.reason,
            planned: failure.planned,
          }),
        ),
      ),
    );
    return recorded.script;
  });

/**
 * What follows a script created and recorded: with someone reading, a
 * custom domain and the browser; and the CI secret. The caller is still
 * outside the project, so every hint names the script by `--id`.
 */
const afterCreation = (
  created: Script,
  options: {
    readonly interactive: boolean;
    readonly verbose: boolean;
    readonly githubActions: boolean;
  },
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    // The zone of a script just created, by the model's one rule for it, as in `create`.
    const zone = linkedZoneOf(created);
    // The address as sent, for the document; and, for a person, as an address only when it is not empty. As in `create`.
    const hostnameSent = Option.map(zone, (linked) => linked.hostname);
    const hostname = Option.filter(hostnameSent, (address) => address !== "");
    const made: Created = {
      id: created.id,
      name: created.name,
      hostname: hostnameSent,
    };

    // What the browser is offered: the script's own address, or the custom domain once its certificate is issued.
    let openTarget = hostname;
    if (Option.isSome(zone) && options.interactive) {
      const domain = yield* askDomain;
      if (Option.isSome(domain)) {
        const idSuffix = ` --id ${created.id}`;
        const setUp = yield* Effect.either(
          setupHostname({
            zone: PullZoneId.make(zone.value.id),
            name: domain.value,
            sslHint: `bunny scripts domains ssl ${domain.value}${idSuffix}`,
            retryHint: `bunny scripts domains add ${domain.value}${idSuffix}`,
            interactive: true,
            verbose: options.verbose,
            // The working directory is not the project: its DNS zone is not linked from here.
            linkDirectory: false,
          }),
        );
        if (Either.isRight(setUp)) {
          if (setUp.right) openTarget = Option.some(domain.value);
        } else {
          yield* output.warn(
            `Couldn't finish setting up ${domain.value}: ${setupFailureMessage(setUp.left)}`,
          );
          yield* output.dim(
            `  Retry later: bunny scripts domains add ${domain.value}${idSuffix} --wait`,
          );
        }
        yield* output.log();
      }
    }

    if (Option.isSome(openTarget) && options.interactive) {
      yield* offerToOpen(openTarget.value);
    } else if (Option.isSome(hostname)) {
      yield* output.dim(`  URL: ${hostname.value}`);
    }

    if (options.githubActions) {
      yield* output.log();
      yield* output.info(
        "Before pushing to GitHub, add this secret to your repo:",
      );
      yield* output.dim(`  SCRIPT_ID = ${created.id}`);
    }
    return made;
  });

/**
 * `scripts init`, as a function a test can run on in-memory ports and
 * scripted services. `cwd` is the directory the project is made in.
 *
 * Without `--name` it is a wizard: each choice a flag does not make is
 * asked. With `--name` it is scripted: nothing is asked but what cannot
 * be defaulted (the kind, and consent to install a custom repository).
 * Under `--output json` nothing is asked at all.
 *
 * In order: the flags, the directory, the kind, the template, CI; the
 * clone, which strips the template's history and its `.bunny`; the
 * install; then step 7, the record: the project's `bunny.jsonc` holds the
 * directory's `scripts.name` and the kind's `scripts.type`, with every
 * `scripts.id`, `pullZones` and `assets.binding` of the template's taken
 * out (`recordProject`, one write, its lines in one region). A refusal
 * there fails the command (`InitRefused`, exit 1): the project is kept and
 * git is not run. Then git; then step 9, the creation, when asked: judged
 * before the login, then created and recorded in one region
 * (`recordCreatedHere`). There, a failure of the request or of the login is
 * a warning and the project is made; a refusal, or a script created and not
 * recorded (`NewScriptNotRecorded`), fails the command, and nothing after
 * it runs. Last, the kept-type line when it applies, and the project.
 *
 * `how` is step 7's reader and edits, `projectRecordHow` unless a test
 * hands in a defect of its own.
 *
 * Limits. What is printed after a region from its answer is lost to an
 * interrupt that arrived during it. Step 9's region holds a request: if
 * the API never answers, an interrupt waits in silence.
 */
export const runInit = (
  args: InitArgs & Pick<GlobalArgs, "output" | "verbose">,
  cwd: string,
  how: (file: string) => ProjectRecordHow<ConfigUnusable> = projectRecordHow,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const files = yield* ProjectFiles;
    const json = args.output === "json";

    const installFlag = args[ARG_INSTALL] === true;
    // `--no-install` is `--skip-install`.
    const skipInstall =
      args[ARG_SKIP_INSTALL] === true || args[ARG_INSTALL] === false;
    if (installFlag && args[ARG_SKIP_INSTALL] === true) {
      return yield* Effect.fail(new InstallFlagsConflict());
    }

    // Step 1: the directory. With no name given it is asked, and so is everything after it.
    const nameGiven = yield* textFlag(ARG_NAME, args[ARG_NAME]);
    const wizard = Option.isNone(nameGiven) || nameGiven.value === "";
    if (wizard && json) {
      return yield* Effect.fail(new DirectoryNameRequired({ json: true }));
    }
    const directoryName = wizard
      ? yield* Effect.flatMap(Prompt, (prompt) =>
          prompt.text({
            message: "Project directory name:",
            initial: "my-edge-script",
          }),
        ).pipe(Effect.catchTag("PromptUnanswered", () => Effect.succeed("")))
      : nameGiven.value;
    if (directoryName === "") {
      return yield* Effect.fail(new DirectoryNameRequired({ json: false }));
    }
    const directory = resolve(cwd, directoryName);
    if (yield* files.exists(directory)) {
      return yield* Effect.fail(
        new ProjectDirectoryTaken({ name: directoryName }),
      );
    }

    // Step 2: the kind. Whoever names a repository knows what is in it: without `--type` its kind is settled at step 7, from its `bunny.jsonc`.
    const repository = yield* textFlag(
      ARG_TEMPLATE_REPO,
      args[ARG_TEMPLATE_REPO],
    ).pipe(Effect.map(Option.filter((given) => given !== "")));
    const templateName = yield* textFlag(ARG_TEMPLATE, args[ARG_TEMPLATE]).pipe(
      Effect.map(Option.filter((given) => given !== "")),
    );
    // Given twice it arrives as a list, which names no kind. It is refused here, so a repository's default kind is not taken in silence.
    const flagged = Option.flatMap(
      yield* textFlag(ARG_TYPE, args[ARG_TYPE]),
      kindNamed,
    );
    const given: KindGiven = Option.isSome(repository)
      ? { origin: "custom", kind: flagged }
      : {
          origin: "catalogue",
          kind: yield* Option.match(
            Option.isSome(flagged)
              ? flagged
              : json
                ? Option.none<CreatableKind>()
                : yield* askKind,
            {
              onNone: () => Effect.fail(new InitTypeRequired({ json })),
              onSome: (chosen) => Effect.succeed(chosen),
            },
          ),
        };
    // The kind the template is looked for under; for a custom repository, the guess made before the fetch.
    const guessed = Option.getOrElse(
      given.origin === "catalogue" ? Option.some(given.kind) : given.kind,
      () => CUSTOM_TEMPLATE_KIND,
    );

    // Step 3: the template.
    const template: Template = yield* Effect.gen(function* () {
      if (Option.isSome(repository)) {
        if (Option.isSome(templateName)) {
          return yield* Effect.fail(new TemplateConflict());
        }
        return customTemplate(repository.value, guessed);
      }
      if (Option.isSome(templateName)) {
        return yield* templateNamed(guessed, templateName.value);
      }
      if (!wizard) return defaultTemplate(guessed);
      // The question's values are the templates' names, which are what `--template` takes.
      const picked = yield* Effect.flatMap(Prompt, (prompt) =>
        prompt.select<string>({
          message: "Select a template:",
          choices: templatesFor(guessed).map((offered) => ({
            title: `${offered.name} — ${offered.description}`,
            value: offered.name,
          })),
        }),
      ).pipe(
        Effect.catchTag("PromptUnanswered", () =>
          Effect.fail(new TemplateSelectionRequired()),
        ),
      );
      return yield* templateNamed(guessed, picked);
    });

    // Step 4: whether the template's CI workflow stays. Deploying from the CLI works either way.
    const githubActions =
      args[ARG_GITHUB_ACTIONS] !== undefined
        ? args[ARG_GITHUB_ACTIONS]
        : wizard
          ? yield* offer("Enable continuous integration with GitHub Actions?")
          : false;

    // Step 5: the project's files.
    const project = yield* Progress.step(
      `Cloning template "${template.name}"...`,
    )(fetchTemplate(template, directory, githubActions)).pipe(
      Effect.catchTag("DirectoryExists", () =>
        Effect.fail(new ProjectDirectoryTaken({ name: directoryName })),
      ),
    );
    yield* output.success(`Created project from "${template.name}" template.`);

    // Step 6: its dependencies. Installing runs the template's scripts, so a custom repository needs a yes.
    let dependenciesInstalled = false;
    if (!skipInstall && (yield* files.hasPackageJson(project))) {
      const question = installQuestion({
        installFlag,
        custom: template.origin === "custom",
        wizard,
        json,
      });
      const consent =
        question === "skip"
          ? Option.none()
          : question === "ask"
            ? (yield* offer("Install dependencies?"))
              ? Option.some(givenConsent(project))
              : Option.none()
            : installFlag
              ? Option.some(givenConsent(project))
              : catalogueConsent(project);
      if (Option.isSome(consent)) {
        const choice = yield* chooseManager(consent.value);
        if (Option.isNone(choice)) {
          yield* output.warn(
            "No package manager found on PATH. Install bun, npm, pnpm, or yarn, then install dependencies in the new project.",
          );
        } else {
          const { manager, lockfile } = choice.value;
          if (Option.isSome(lockfile)) {
            yield* output.warn(
              `Template ships a ${lockfile.value} lockfile but ${lockfile.value} isn't installed — using ${manager}. Lockfile will be regenerated.`,
            );
          }
          const outcome = yield* Progress.step(
            `Installing dependencies (${manager})...`,
          )(install(choice.value));
          dependenciesInstalled = outcome === "installed";
          if (dependenciesInstalled) {
            yield* output.success("Dependencies installed.");
          } else {
            yield* output.warn(
              `Failed to install dependencies. Run \`${manager} install\` manually.`,
            );
          }
        }
      }
    }

    // Step 7: the record, in the project's own `bunny.jsonc`. The paths are said as the person reads them from where they ran the command.
    const shown = (path: string) => shownFrom(cwd, path);
    const shownDirectory = relative(cwd, project.directory);
    const file = join(shownDirectory, PROJECT_CONFIG_FILE);
    const projectName = basename(project.directory);
    const configured = Option.getRight(configuredNameFrom(projectName));
    const skipGit = args[ARG_SKIP_GIT] === true;
    const refusalOf = (answer: ProjectRefused<ConfigUnusable>): InitRefused =>
      new InitRefused({
        step: "record",
        directory: shownDirectory,
        name: configured,
        reason: answer.refused.reason,
        strip: answer.refused.strip,
        held: answer.refused.held,
        removed: answer.removed,
        projectKind: answer.refused.projectKind,
        nameStays: answer.refused.nameStays,
      });
    const stepSeven = yield* recordProject(
      project,
      { kind: given, directoryName: projectName },
      how(file),
      {
        recorded: (answer) =>
          Effect.forEach(
            recordedLines(answer, shownDirectory, shown),
            ([level, line]) => output[level](line),
            { discard: true },
          ),
        refused: (answer) =>
          Effect.gen(function* () {
            const written = removalsWritten(answer.removed);
            if (Option.isSome(written)) {
              const what = written.value;
              for (const line of removalLines(what, file)) {
                yield* output.warn(line);
              }
              if (Option.isSome(what.name)) {
                yield* output.warn(
                  `Removed scripts.name (${nameShown(what.name.value)}) from ${file}: left there, the template's would name the script.`,
                );
              }
            }
            if (!skipGit) {
              yield* output.warn(
                `Git was not initialized in ${shownDirectory}.`,
              );
            }
            const { reason } = answer.refused;
            if (
              args.verbose &&
              (reason.kind === "records-not-taken" ||
                reason.kind === "unchangeable")
            ) {
              yield* output.debug(defectLine(file, reason.defect));
            }
          }),
      },
    );
    // The files below: a configuration or a link file below the project that names something of an account is named, one line each, and left as it is. Whether step 7 recorded or refused, and with no effect on the exit.
    const below = yield* nestedRecords(project, how(file).recordsIn);
    for (const record of below.found) {
      yield* output.warn(nestedLine(record, shownDirectory, shown));
    }
    if (below.cut) yield* output.warn(nestedCutLine(shownDirectory));
    if (stepSeven.kind === "refused") {
      return yield* Effect.fail(refusalOf(stepSeven));
    }
    // The kind as the file now says it, as the model answers it: step 9 creates it, and its refusals name `--type` from it.
    const kind = stepSeven.projectKind;

    // Step 8: git. CI implies it; `--skip-git` still wins.
    if (!skipGit) {
      const wantsGit =
        githubActions ||
        (wizard ? yield* offer("Initialize git repository?") : true);
      if (wantsGit) {
        yield* initialiseGit(project);
        yield* output.success("Initialized git repository.");
      }
    }

    // Step 9: the script on bunny.net. A request that fails is a warning, the project being made; a refusal, or a script not recorded, fails the command.
    const deploy =
      args[ARG_DEPLOY] !== undefined
        ? args[ARG_DEPLOY]
        : wizard
          ? yield* offer("Create script on bunny.net?")
          : false;
    let script = Option.none<Created>();
    if (deploy) {
      const interactive = yield* Effect.flatMap(
        Interactivity,
        (interactivity) => interactivity.stdoutIsTerminal(args.output),
      );
      const created = yield* Effect.either(
        createAndRecord(project, kind, {
          directory: shownDirectory,
          name: configured,
          shown,
        }),
      );
      if (Either.isRight(created)) {
        script = Option.some(
          yield* afterCreation(created.right, {
            interactive,
            verbose: args.verbose,
            githubActions,
          }),
        );
      } else {
        yield* creationStepTaken(creationStepOutcome(created.left));
      }
    }

    // Step 10: the kept type, once, then the project.
    const keptType = keptTypeLine(
      stepSeven,
      shown(stepSeven.path),
      Option.map(script, (made) => made.id),
    );
    if (Option.isSome(keptType)) yield* output.warn(keptType.value);
    yield* output.log();
    yield* output.success(`Project created in ${directoryName}`);
    yield* output.dim(`  cd ${directoryName}`);

    return {
      document: initDocument({
        directory: directoryName,
        kind: kind.chosen,
        template: template.name,
        githubActions,
        dependenciesInstalled,
        script,
      }),
    } satisfies InitResult;
  });

/** How the failures of `init` read, beside the family's. */
export const initErrors = {
  FlagGivenTwice: (failure: FlagGivenTwice) => flagGivenTwiceError(failure),
  InstallFlagsConflict: {
    message: "Cannot use both --install and --skip-install.",
  },
  DirectoryNameRequired: (failure: DirectoryNameRequired) => ({
    message: "Directory name is required.",
    ...(failure.json ? { hint: "Pass --name <directory>." } : {}),
  }),
  ProjectDirectoryTaken: (failure: ProjectDirectoryTaken) => ({
    message: `Directory "${failure.name}" already exists.`,
  }),
  InitTypeRequired: (failure: InitTypeRequired) => ({
    message: "Script type is required.",
    ...(failure.json
      ? { hint: "Pass --type standalone or --type middleware." }
      : {}),
  }),
  TemplateConflict: (_: TemplateConflict) => ({
    message: "Cannot use both --template and --template-repo.",
  }),
  TemplateNotFound: (failure: TemplateNotFound) => ({
    message: `Template "${failure.name}" not found.`,
    hint: `Available templates: ${failure.available.join(", ")}`,
  }),
  TemplateSelectionRequired: { message: "Template selection is required." },
  TemplateFetchFailed: (failure: TemplateFetchFailed) => ({
    message: "Could not clone template.",
    // Git's own words, redacted by the adapter.
    hint: failure.words || "Make sure git is installed.",
  }),
  ProcessNotStarted: (_: ProcessNotStarted) => ({
    message: "Could not clone template.",
    hint: "Make sure git is installed.",
  }),
  InitRefused: initRefusedPresentation,
  NewScriptNotRecorded: newScriptNotRecordedError,
};

/**
 * Create a new Edge Script project from a template.
 *
 * Walks through an interactive wizard to select a script type
 * (standalone or middleware), clone a starter template, install
 * dependencies, and optionally deploy the script to bunny.net.
 *
 * @example
 * ```bash
 * # Interactive wizard
 * bunny scripts init
 *
 * # Non-interactive, no GitHub Actions
 * bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy
 *
 * # Non-interactive, keep the GitHub Actions workflow
 * bunny scripts init --name my-script --type standalone --template Empty --github-actions --deploy
 *
 * # Skip dependency installation
 * bunny scripts init --name my-script --skip-install
 *
 * # Use a custom template repo (full URL), installing its dependencies without the question
 * bunny scripts init --name my-script --type standalone --template-repo https://github.com/user/my-template --install
 *
 * # Use a custom template repo (GitHub owner/repo shorthand)
 * bunny scripts init --repo user/my-template
 * ```
 */
export const scriptsInitCommand = scripts.flow<InitArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts init", "Interactive wizard"],
    [
      "$0 scripts init --name my-script --type standalone --template Empty --no-github-actions",
      "Non-interactive",
    ],
  ],

  builder: (yargs) =>
    yargs
      .option(ARG_NAME, {
        type: "string",
        describe: ARG_NAME_DESCRIPTION,
      })
      .option(ARG_TYPE, {
        type: "string",
        choices: CREATABLE_KINDS,
        describe: ARG_TYPE_DESCRIPTION,
      })
      .option(ARG_TEMPLATE, {
        type: "string",
        describe: ARG_TEMPLATE_DESCRIPTION,
      })
      .option(ARG_TEMPLATE_REPO, {
        type: "string",
        alias: ARG_TEMPLATE_REPO_ALIAS,
        describe: ARG_TEMPLATE_REPO_DESCRIPTION,
      })
      .option(ARG_DEPLOY, {
        type: "boolean",
        describe: ARG_DEPLOY_DESCRIPTION,
      })
      .option(ARG_GITHUB_ACTIONS, {
        type: "boolean",
        describe: ARG_GITHUB_ACTIONS_DESCRIPTION,
      })
      .option(ARG_SKIP_GIT, {
        type: "boolean",
        describe: ARG_SKIP_GIT_DESCRIPTION,
      })
      .option(ARG_SKIP_INSTALL, {
        type: "boolean",
        describe: ARG_SKIP_INSTALL_DESCRIPTION,
      })
      .option(ARG_INSTALL, {
        type: "boolean",
        describe: ARG_INSTALL_DESCRIPTION,
      }),

  run: (args) => runInit(args, process.cwd()),

  json: (result) => result.document,

  errors: initErrors,
});
