import { relative } from "node:path";
import { Progress, ProjectConfig } from "@bunny.net/effect-kit";
import {
  deleteScriptForgetting,
  type Forgotten,
  type ForgottenLink,
  type IdFate,
  type Script,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { InvalidScriptId, scripts } from "./family.ts";
import { printablePath, type ScriptsProjectFile } from "./project-config.ts";
import {
  idIn,
  linkRefusalText,
  noScript,
  onNamedScript,
  removeId,
  resolveProjectScript,
} from "./project-script.ts";
import { type ConfigArgs, configOption } from "./selector-flags.ts";

const COMMAND = "delete [id]";
const DESCRIPTION = "Delete an Edge Script.";

const ARG_ID = "id";
const ARG_FORCE = "force";

export interface DeleteArgs extends ConfigArgs {
  [ARG_ID]?: number;
  [ARG_FORCE]?: boolean;
}

/** What `delete` did: the script that is gone, and what the project still held of it, with the paths as the person reads them. */
interface Deleted {
  readonly script: Script;
  /** The paths unescaped, as the document carries them. */
  readonly forgotten: Option.Option<Forgotten>;
  /** The lines about the project's files, as the text says them: for a run given its file, each path escaped where it holds a character that is not seen or that changes how a line reads. Built where the binding is known, since `render` cannot read it. */
  readonly lines: ReadonlyArray<Line>;
}

type Line = readonly ["success" | "warn", string];

const idLine = (fate: IdFate, path: string): Line => {
  switch (fate.kind) {
    case "removed":
      return ["success", `Removed scripts.id from ${path}.`];
    case "held":
      return [
        "warn",
        `${path} still names the deleted script. Remove scripts.id from it.`,
      ];
    case "write-failed":
      return [
        "warn",
        `${path} could not be rewritten (${fate.code}); it may still name the deleted script. Check it.`,
      ];
  }
};

const linkLine = (fate: ForgottenLink, link: string): Line => {
  switch (fate.kind) {
    case "removed":
      return ["success", `Removed ${link}.`];
    case "not-removed":
      return [
        "warn",
        `${link} still names the deleted script and could not be removed (${linkRefusalText(fate.reason)}). Remove it.`,
      ];
    case "not-read":
      return [
        "warn",
        `${link} was not read (${linkRefusalText(fate.reason)}); if it names the deleted script, remove it.`,
      ];
  }
};

/** The lines about the project's own files, after the deletion's line. Every word is written here; `shown` is how a sentence names a path. */
export const forgottenLines = (
  forgotten: Forgotten,
  shown: (path: string) => string = (path) => path,
): ReadonlyArray<Line> => [
  ...Option.toArray(forgotten.id).map((fate) =>
    idLine(fate, shown(forgotten.path)),
  ),
  ...Option.toArray(forgotten.link).map((fate) =>
    linkLine(fate, shown(forgotten.linkPath)),
  ),
];

/** The lines about the project's files, said after the deletion's own line. Text mode only: under JSON nothing is rendered, and the document says it. */
const notes = (lines: ReadonlyArray<Line>) =>
  Effect.gen(function* () {
    const output = yield* Output;
    for (const [level, line] of lines) {
      yield* output[level](line);
    }
  });

/** What `delete` has once the person has agreed: the script, and the project's configuration when it has one. */
interface Prepared {
  readonly script: Script;
  readonly configuration: Option.Option<ScriptsProjectFile>;
}

/** The first stage of `delete`: which script, the login, the script itself, and the person's word. What the command runs, and what its test runs on in-memory services. */
export const prepareDelete = (args: DeleteArgs & Pick<GlobalArgs, "output">) =>
  Effect.gen(function* () {
    // The id is settled before the login is looked at, as it always was: a missing id is reported to someone logged out too.
    const given = args[ARG_ID];
    const asked =
      given === undefined
        ? Option.none()
        : Option.some(
            yield* Option.match(scriptIdFrom(given), {
              onSome: Effect.succeed,
              onNone: () => Effect.fail(new InvalidScriptId({ given })),
            }),
          );
    // A link beside the configuration is used and not written into it: the script is about to be deleted, and the link is removed after.
    const resolved = yield* resolveProjectScript(asked, { merge: false });
    if (resolved.script._tag === "unnamed") {
      // Nothing is offered to create: a script that does not exist is not one to delete.
      return yield* noScript(resolved.script, "positional", false);
    }
    const id = resolved.script.id;
    yield* requireLogin;
    const repository = yield* ScriptRepository;
    const script = yield* onNamedScript(resolved)(
      Progress.step("Fetching Edge Script...")(repository.get(id)),
    );
    yield* requireConfirmable(args, {
      message: `Deleting "${script.name}" needs a confirmation prompt.`,
      hint: "Re-run with --force to delete non-interactively.",
    });
    if (!args[ARG_FORCE]) {
      const prompt = yield* Prompt;
      const sure =
        (yield* prompt.gate({
          message: `Delete Edge Script "${script.name}" (${script.id})? This cannot be undone.`,
        })) && (yield* prompt.typedGate(script.name));
      if (!sure) return Declined;
    }
    return {
      script,
      configuration: resolved.configuration,
    } satisfies Prepared;
  });

/** The second stage: the deletion, then what the project still held of the script. */
export const deleteProgram = ({ script, configuration }: Prepared) =>
  Effect.gen(function* () {
    const progress = yield* Progress;
    const config = yield* ProjectConfig;
    const from = yield* config.directory();
    const { given } = yield* config.runFile();
    // The request can be interrupted as ever; once it has answered, taking the script out of the project is not cut.
    const forgotten = yield* deleteScriptForgetting(
      script.id,
      Option.map(configuration, ({ file }) => file),
      {
        remove: removeId,
        idIn,
        deleting: Effect.asVoid(progress.start("Deleting Edge Script...")),
      },
    );
    const read = Option.map(forgotten, (held) => ({
      ...held,
      path: relative(from, held.path),
      linkPath: relative(from, held.linkPath),
    }));
    return {
      script,
      forgotten: read,
      // For a run given its file the paths are under the person's argument, so the text escapes them; a file the search found is `..` segments and fixed names, printed as it always was.
      lines: Option.match(read, {
        onNone: () => [],
        onSome: (held) =>
          forgottenLines(held, given ? printablePath : (path) => path),
      }),
    } satisfies Deleted;
  });

/** A system's code as a document may carry it: a word of capitals and digits, or `UNKNOWN` for anything else. */
const bounded = (code: string): string =>
  /^E[A-Z0-9]{1,31}$/.test(code) ? code : "UNKNOWN";

/** What the document says of the configuration's file: nothing when it did not name the script; else whether the id is gone, and why not when it is not. */
type AboutTheFile =
  // Nothing to say. Written with its keys forbidden: an empty object type would accept every object, and the arms below would hold nothing.
  | { readonly configFile?: never; readonly idRemoved?: never }
  | { readonly configFile: string; readonly idRemoved: true }
  | {
      readonly configFile: string;
      readonly idRemoved: false;
      /** The id cannot be taken out of the text alone: a comment beside it, or a spelling of the number the edit does not take. */
      readonly idNotRemoved: "held";
    }
  | {
      readonly configFile: string;
      readonly idRemoved: false;
      /** The system refused the write, which may have left the file damaged. */
      readonly idNotRemoved: "write-failed";
      readonly idNotRemovedCode: string;
    };

/** The same of the link beside it: nothing when it did not name the script and could be read. */
type AboutTheLink =
  | { readonly linkFile?: never; readonly linkRemoved?: never }
  | { readonly linkFile: string; readonly linkRemoved: true }
  | {
      readonly linkFile: string;
      readonly linkRemoved: false;
      /** It names the script and is still there, or it could not be read, so that whether it names the script is not known. */
      readonly linkNotRemoved: "not-removed" | "not-read";
      /** The system's code, or which check of a plain file it failed. */
      readonly linkNotRemovedReason: string;
    };

const aboutTheFile = (fate: IdFate, configFile: string): AboutTheFile => {
  switch (fate.kind) {
    case "removed":
      return { configFile, idRemoved: true };
    case "held":
      return { configFile, idRemoved: false, idNotRemoved: "held" };
    case "write-failed":
      return {
        configFile,
        idRemoved: false,
        idNotRemoved: "write-failed",
        idNotRemovedCode: bounded(fate.code),
      };
  }
};

const aboutTheLink = (fate: ForgottenLink, linkFile: string): AboutTheLink => {
  switch (fate.kind) {
    case "removed":
      return { linkFile, linkRemoved: true };
    case "not-removed":
    case "not-read":
      return {
        linkFile,
        linkRemoved: false,
        linkNotRemoved: fate.kind,
        linkNotRemovedReason:
          fate.reason.kind === "unavailable"
            ? bounded(fate.reason.code)
            : fate.reason.why,
      };
  }
};

/** The document of a deletion. Under JSON nothing is printed beside it, as for every command of this form, so the document itself says whether the file that named the script still does, whether the link beside it is gone, and why not where one is not; it says nothing of a file that did not name the script. */
export const deletedDocument = ({
  script,
  forgotten,
}: Pick<Deleted, "script" | "forgotten">): {
  readonly id: number;
  readonly deleted: true;
} & AboutTheFile &
  AboutTheLink => {
  const held = Option.getOrUndefined(forgotten);
  const file: AboutTheFile =
    held === undefined
      ? {}
      : Option.match(held.id, {
          onNone: () => ({}),
          onSome: (fate) => aboutTheFile(fate, held.path),
        });
  const link: AboutTheLink =
    held === undefined
      ? {}
      : Option.match(held.link, {
          onNone: () => ({}),
          onSome: (fate) => aboutTheLink(fate, held.linkPath),
        });
  return { id: script.id, deleted: true, ...file, ...link };
};

/**
 * Permanently delete an Edge Script.
 *
 * This is a destructive, irreversible operation. The script and all its
 * deployments, environment variables, and secrets will be permanently removed.
 *
 * Requires two confirmations unless `--force` is passed:
 * 1. A yes/no confirmation prompt
 * 2. Typing the script name to verify
 *
 * Under `--output json` nobody is asked, so `--force` is required.
 *
 * In a project whose `bunny.jsonc` has a `scripts` section, the deleted
 * script is then taken out of the project: `scripts.id` when it names it,
 * and the link beside the file when it names it. Text mode says so on
 * stderr; under JSON the document does (`ConfigFile`, `IdRemoved`,
 * `LinkFile`, `LinkRemoved`, and a reason where one is `false`).
 *
 * @example
 * ```bash
 * # Interactive — double confirmation
 * bunny scripts delete 12345
 *
 * # Delete the project's script (scripts.id of bunny.jsonc, else the linked one)
 * bunny scripts delete
 *
 * # Skip confirmation prompts
 * bunny scripts delete 12345 --force
 *
 * # JSON output for scripting
 * bunny scripts delete 12345 --force --output json
 * ```
 */
export const scriptsDeleteCommand = scripts.staged<DeleteArgs>()({
  command: COMMAND,
  aliases: ["rm"],
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts delete 12345", "Interactive — double confirmation"],
    ["$0 scripts delete", "Delete the project's script"],
    ["$0 scripts delete 12345 --force", "Skip confirmation"],
  ],

  builder: (yargs) =>
    configOption(
      yargs
        .positional(ARG_ID, {
          type: "number",
          describe:
            "Edge Script ID (default: scripts.id of bunny.jsonc, else the linked script)",
        })
        .option(ARG_FORCE, {
          alias: "f",
          type: "boolean",
          default: false,
          describe: "Skip confirmation prompts",
        }),
      "use",
    ),

  prepare: prepareDelete,

  program: deleteProgram,

  render: ({ script, lines }: Deleted) =>
    Effect.gen(function* () {
      const output = yield* Output;
      yield* output.success(
        `Edge Script "${script.name}" (${script.id}) deleted.`,
      );
      yield* notes(lines);
    }),

  json: deletedDocument,

  errors: {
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
});
