import { dirname } from "node:path";
import { CURRENT_VERSION } from "@bunny.net/config";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfig,
  type ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  type CreationJudge,
  type CreationUnpreparable,
  type ExistingNotPrepared,
  type ExistingRecordPrepared,
  type ExistingRecordRefusal,
  prepareExistingRecord,
  type RecordedExisting,
  type RecordedExistingSaid,
  type ScriptId,
  type ScriptSummary,
} from "@bunny.net/scripting";
import { Data, Effect, Either, Option } from "effect";
import type { OutputService } from "@/core/effect/output.ts";
import { boundConfig, rerun, shownConfig, whereFrom } from "./config-flag.ts";
import {
  printableKey,
  printablePath,
  scriptsConfigErrors,
} from "./project-config.ts";
import { linkNotRemovedLine } from "./project-script.ts";
import {
  type ConfigUnusable,
  CREATION_RECORD,
  fromNewerCli,
  NO_READ_PERMISSION_CODES,
  READ_ONLY_CODES,
  textHere,
} from "./project-text.ts";
import { removedLinkWords, shownFrom } from "./recording-lines.ts";

/**
 * How `link` and the picker's offer record an existing script in the run's
 * file, in words: the failures `link` has of its own, the judgement of the
 * file before the login, and every line the write says. Unbound the file
 * is the working directory's `bunny.jsonc`, and every sentence names it so;
 * given `--config`, each names the file given (`config`, from the working
 * directory), and each remedy that names a command carries `--config`.
 */

/** The run's file as a sentence names it. */
const fileNamed = (config: Option.Option<string>): string =>
  shownConfig(config, PROJECT_CONFIG_FILE);

/** Why `link` records nothing in this directory, and so sends nothing: the rule's refusals and the preparation's, with the id given, which the remedy of a section that names a script names. */
export type LinkRefusedReason =
  | {
      readonly kind: "names-a-script";
      readonly found: ScriptId;
      readonly given: Option.Option<ScriptId>;
    }
  | {
      readonly kind: "version";
      /** The file's own value, none when it has no `version`: printed escaped when it is text, and as a fixed word otherwise. */
      readonly found: Option.Option<unknown>;
    }
  | { readonly kind: "unusable"; readonly why: ConfigUnusable }
  | {
      readonly kind: "cannot-take";
      readonly why: Extract<
        CreationUnpreparable,
        { readonly kind: "cannot-take" }
      >["why"];
    }
  | { readonly kind: "cannot-create"; readonly code: string };

/**
 * `link` would record the script in this directory and cannot: found out
 * before the login is looked at and before anything is sent. Nothing was
 * written. A tag of `link`'s own, as `create` has `CreateRefused`.
 */
export class LinkRefused extends Data.TaggedError("LinkRefused")<{
  readonly reason: LinkRefusedReason;
  /** The file given to `--config`, from the working directory. */
  readonly config: Option.Option<string>;
}> {}

/** The script was read, and could not be recorded in the run's file at the write: a warning printed before this failure says why. */
export class LinkNotRecorded extends Data.TaggedError("LinkNotRecorded")<{
  readonly id: ScriptId;
  /** The file given to `--config`, from the working directory. */
  readonly config: Option.Option<string>;
}> {}

/** The script is a DNS script, which a configuration file does not record: found out once it is read. Nothing was written or removed. */
export class DnsScriptNotLinked extends Data.TaggedError("DnsScriptNotLinked")<{
  readonly id: ScriptId;
  /** The file given to `--config`, from the working directory. */
  readonly config: Option.Option<string>;
}> {}

/** How `link` and the offer judge the run's file: by its text, worded at the name the person reads, and a read the system refused by its code. */
export const linkJudge = (
  config: Option.Option<string>,
): CreationJudge<ConfigUnusable> => ({
  judge: (text) => textHere(text, fileNamed(config), fileNamed(config)),
  unreadable: (code) => ({ kind: "unreadable", code }),
});

/** A refusal of the rule or of the preparation, in `link`'s terms. */
export const linkRefusedReasonOf = (
  refused: ExistingRecordRefusal<ConfigUnusable> | CreationUnpreparable,
  given: Option.Option<ScriptId>,
): LinkRefusedReason => {
  switch (refused.kind) {
    case "names-a-script":
      return { kind: "names-a-script", found: refused.id, given };
    case "version":
      return { kind: "version", found: refused.found };
    case "unusable":
      return { kind: "unusable", why: refused.why };
    case "cannot-take":
      return { kind: "cannot-take", why: refused.why };
    case "cannot-create":
      return { kind: "cannot-create", code: refused.code };
  }
};

/** The run's file judged for the record, with the id given: what was prepared and the file above on both arms. */
export const prepareHere = (
  given: Option.Option<ScriptId>,
): Effect.Effect<
  Either.Either<ExistingRecordPrepared, ExistingNotPrepared<ConfigUnusable>>,
  never,
  ProjectConfig | ProjectDirectory
> =>
  Effect.flatMap(boundConfig, (config) =>
    prepareExistingRecord(given, { ...CREATION_RECORD, ...linkJudge(config) }),
  );

/** `link`'s judgement of the run's file: a refusal fails it with `LinkRefused`. */
export const judgedHere = (
  given: Option.Option<ScriptId>,
): Effect.Effect<
  ExistingRecordPrepared,
  LinkRefused,
  ProjectConfig | ProjectDirectory
> =>
  Effect.flatMap(boundConfig, (config) =>
    Effect.flatMap(
      prepareHere(given),
      Either.match({
        onLeft: ({ refused }) =>
          Effect.fail(
            new LinkRefused({
              reason: linkRefusedReasonOf(refused, given),
              config,
            }),
          ),
        onRight: Effect.succeed,
      }),
    ),
  );

/** The remedy for a run's file that could not be read, by its code. */
const unreadableHint = (
  code: string,
  config: Option.Option<string>,
): string => {
  if (NO_READ_PERMISSION_CODES.includes(code)) {
    return `Make ${fileNamed(config)} readable.`;
  }
  if (code === "EISDIR") {
    return Option.isSome(config)
      ? "Pass the path of a file to --config."
      : `Remove ${PROJECT_CONFIG_FILE}.`;
  }
  return "Fix it.";
};

/**
 * A run's file that cannot be made, for a file given to `--config`: the
 * sentence and the remedy, by the system's code. `path` is the file as the
 * person reads it, from the working directory.
 */
export const cannotCreateGiven = (
  path: string,
  code: string,
): { readonly message: string; readonly hint?: string } => {
  const here = dirname(path) === ".";
  if (code === "ENOENT") {
    return here
      ? { message: "This directory is no longer there; nothing was written." }
      : {
          message: `${printablePath(path)} cannot be created (${code}).`,
          hint: `Make the directory ${whereFrom(path)} first: no directory is made for --config.`,
        };
  }
  return READ_ONLY_CODES.includes(code)
    ? {
        message: `${printablePath(path)} cannot be created (${code}).`,
        hint: `Make ${whereFrom(path)} writable.`,
      }
    : { message: `${printablePath(path)} cannot be created (${code}).` };
};

/** The sentence of a run's file that is gone, for a file given to `--config`. */
export const goneGiven = (path: string): string =>
  dirname(path) === "."
    ? "This directory is no longer there; nothing was written."
    : `${whereFrom(path)} is no longer there; nothing was written.`;

/** How each refusal reads: `create`'s sentence where the situation is the same, with a remedy that works for `link`. `config` is the file given to `--config`. */
export const linkRefusedPresentation = (
  reason: LinkRefusedReason,
  config: Option.Option<string>,
): { readonly message: string; readonly hint?: string } => {
  const path = fileNamed(config);
  switch (reason.kind) {
    case "names-a-script":
      return {
        message: `${path} names script ${reason.found} already (scripts.id).`,
        hint: Option.match(reason.given, {
          onSome: (id) =>
            `To link script ${id} instead, change scripts.id in ${path} by hand.`,
          onNone: () =>
            `Change scripts.id in ${path} by hand to link another script.`,
        }),
      };
    case "version":
      return {
        message: `${path} has no version this CLI can add a scripts section under (${Option.match(
          reason.found,
          {
            onNone: () => "none",
            // The file's own value: escaped when it is text, and never printed when it is anything else.
            onSome: (found) =>
              typeof found === "string" ? printableKey(found) : "not text",
          },
        )}).`,
        // Only a version a newer CLI could have written is one an update brings.
        hint: Option.exists(reason.found, fromNewerCli)
          ? "Update the CLI."
          : `Set "version": "${CURRENT_VERSION}" in it.`,
      };
    case "unusable":
      switch (reason.why.kind) {
        case "unreadable":
          return Option.isSome(config) && reason.why.code === "EISDIR"
            ? {
                message: `${path} is a directory, not a configuration file.`,
                hint: unreadableHint(reason.why.code, config),
              }
            : {
                message: `Could not read ${path} (${reason.why.code}).`,
                hint: unreadableHint(reason.why.code, config),
              };
        case "blank":
          return {
            message: `${path} holds no configuration.`,
            hint: "Remove it.",
          };
        case "invalid": {
          // The family's own sentence and its list of issues, then the remedy.
          const invalid = scriptsConfigErrors.ScriptsConfigInvalid(
            reason.why.failure,
          );
          return { message: invalid.message, hint: `${invalid.hint}\nFix it.` };
        }
      }
      break;
    case "cannot-take":
      switch (reason.why.kind) {
        case "unavailable":
          return {
            message: `${path} cannot take scripts.id (${
              READ_ONLY_CODES.includes(reason.why.code)
                ? "the file is read-only"
                : reason.why.code
            }).`,
            hint: "Make the file writable.",
          };
        case "edit":
          return {
            message: `${path} cannot take scripts.id (a comment is where it would go).`,
            hint: "Move the comment.",
          };
      }
      break;
    case "cannot-create":
      if (Option.isSome(config)) {
        return cannotCreateGiven(config.value, reason.code);
      }
      return READ_ONLY_CODES.includes(reason.code)
        ? {
            message: `${path} cannot be created in this directory (${reason.code}).`,
            hint: "Make the directory writable.",
          }
        : {
            message: `${path} cannot be created in this directory (${reason.code}).`,
          };
  }
};

/** Who says a write that did not happen: `link`, which then fails and whose remedy is to run it again, or the offer, whose remedy is to run `link`. */
export type LinkCaller = "link" | "offer";

/** A write that did not happen: the reason, and the remedy where there is one, as one warning. `config` is the file given to `--config`. */
export const notRecordedLine = (
  outcome: Extract<RecordedExisting, { kind: "not-written" }>,
  id: ScriptId,
  caller: LinkCaller,
  config: Option.Option<string>,
): string => {
  const path = fileNamed(config);
  const command = rerun(`link --id ${id}`, config);
  const run = `Run \`${command}\``;
  const again = caller === "link" ? `${run} again.` : `${run} to link it.`;
  const then = (first: string) =>
    caller === "link"
      ? `${first}, then run \`${command}\` again.`
      : `${first}, then run \`${command}\` to link it.`;
  const newFile = outcome.row === "new-file";
  const { reason } = outcome;
  switch (reason.kind) {
    case "other":
      return `${path} names script ${reason.found} now (scripts.id), and was left as it is. To link script ${id} instead, change scripts.id in ${path} by hand.`;
    case "changed":
      return `${path} changed during the link, and was left as it is. ${again}`;
    case "appeared":
      return Option.isSome(config)
        ? `${path} appeared during the link, and was left as it is. ${again}`
        : `A ${path} appeared in this directory during the link, and was left as it is. ${again}`;
    case "gone":
      if (!newFile) {
        return `${path} is no longer there; nothing was written. ${again}`;
      }
      return Option.isSome(config)
        ? goneGiven(config.value)
        : "This directory is no longer there; nothing was written.";
    case "unavailable":
      return newFile
        ? `${path} may be there, incomplete (${reason.code}). ${then("Remove it")}`
        : `Could not write ${path} (${reason.code}). ${then("Check the file")}`;
    case "answered-another":
      return `bunny.net answered with script ${reason.answered} when asked for script ${id}; ${path} was left as it is.`;
  }
};

/** The offer's opening, for every line that says why nothing was written: the directory unbound, the script when the run was given a file. */
const notLinked = (config: Option.Option<string>): string =>
  Option.isSome(config)
    ? "The script was not linked."
    : "This directory was not linked.";

/** The offer below a `bunny.jsonc` with no section, none here, and no `--link`: nothing is asked. Never under `--config`, where nothing above is looked for. */
export const notOfferedLine = (above: string, id: ScriptId): string =>
  `${notLinked(Option.none())} A bunny.jsonc made here would hide ${above}. Run \`bunny scripts link --id ${id}\` to link it anyway.`;

/** The sentence and the remedy of a DNS script, which a configuration file does not record. */
export const dnsNotLinkedPresentation = (
  id: ScriptId,
  config: Option.Option<string>,
) => ({
  message: `Script ${id} is a DNS script, which ${fileNamed(config)} does not record.`,
  hint: `Give its id to each \`bunny scripts\` command you run; \`bunny dns scripts link ${id}\` links it for \`bunny dns scripts\` only.`,
});

/** The offer after a DNS script was picked: nothing is read, asked or written. */
export const dnsNotLinkedLine = (
  id: ScriptId,
  config: Option.Option<string>,
): string => {
  const { message, hint } = dnsNotLinkedPresentation(id, config);
  return `${notLinked(config)} ${message} ${hint}`;
};

/** The offer refused before the question, or a write that did not happen: why, after the offer's opening. */
export const offerRefusedLine = (
  reason: LinkRefusedReason,
  config: Option.Option<string>,
): string => {
  const { message, hint } = linkRefusedPresentation(reason, config);
  return hint === undefined
    ? `${notLinked(config)} ${message}`
    : `${notLinked(config)} ${message} ${hint}`;
};

/** The offer's question, which names what a yes writes. `here` is whether the run's file is there. */
export const offerQuestion = (
  here: boolean,
  id: ScriptId,
  name: string,
  config: Option.Option<string>,
): string =>
  here
    ? `Write scripts.id ${id} (${printableKey(name)}) to ${fileNamed(config)}?`
    : `Create ${fileNamed(config)} with scripts.id ${id} (${printableKey(name)})?`;

/** The lines of a script recorded, in order: the write's success line, then each warning. `above` is the file above as the person reads it. */
const recordedLines = (
  script: ScriptSummary,
  outcome: Extract<RecordedExisting, { kind: "written" | "already" }>,
  shown: (path: string) => string,
  above: Option.Option<string>,
  config: Option.Option<string>,
): {
  readonly success: string;
  readonly warnings: ReadonlyArray<string>;
} => {
  const { id } = script;
  const path = shown(outcome.path);
  const linkLines =
    outcome.link.kind === "not-removed"
      ? [linkNotRemovedLine(shown(outcome.link.path), outcome.link.reason)]
      : [];
  const aboveLines = Option.match(above, {
    onNone: () => [],
    onSome: (file) => [
      `${file} is not used here: this directory now has its own bunny.jsonc.`,
    ],
  });
  if (outcome.kind === "already") {
    return {
      success:
        outcome.link.kind === "removed"
          ? `${path} already names script ${id}; removed ${shown(outcome.link.path)}.`
          : `${path} already names script ${id}; nothing was written.`,
      warnings: [...linkLines, ...aboveLines],
    };
  }
  const { removed, commit } = removedLinkWords(outcome.link, path, shown);
  const success =
    outcome.wrote === "file"
      ? `Wrote ${path} (script ${id})${removed}. ${commit}.`
      : `Wrote the scripts section of ${path} (script ${id})${removed}. ${commit}.`;
  // Each fate is read by a function with a declared answer, so a kind with no case does not compile.
  const nameLines = (): ReadonlyArray<string> => {
    switch (outcome.name.kind) {
      case "kept":
        return outcome.name.differs
          ? [
              `${path} keeps "name": ${printableKey(outcome.name.value)}; script ${id} is named ${printableKey(script.name)}.`,
            ]
          : [];
      case "left-out":
        return [
          `The script's name (${printableKey(outcome.name.answered)}) is not one ${fileNamed(config)} can hold; scripts.name was left out.`,
        ];
      case "written":
        return [];
    }
  };
  const typeLines = (): ReadonlyArray<string> => {
    switch (outcome.type.kind) {
      case "kept":
        return outcome.type.differs
          ? [
              `${path} keeps "type": "${outcome.type.value}"; script ${id} is of type "${script.kind}".`,
            ]
          : [];
      case "written":
        return [];
    }
  };
  return {
    success,
    warnings: [...nameLines(), ...typeLines(), ...linkLines, ...aboveLines],
  };
};

/**
 * What `link` and the offer print of the write, inside its region: on a
 * record, `Linked to` (text only), the `Wrote` line and every warning; on a
 * write that did not happen, its warning. `from` is the working directory
 * and `above` the file above, both absolute: they are made relative here.
 * `asked` is the id the directory was judged with, when one was: a write
 * that did not happen names it, whatever bunny.net answered. `config` is
 * the file given to `--config`, from the working directory.
 */
export const linkedSays = (
  output: OutputService,
  options: {
    readonly text: boolean;
    readonly from: string;
    readonly above: Option.Option<string>;
    readonly asked: Option.Option<ScriptId>;
    readonly caller: LinkCaller;
    readonly config: Option.Option<string>;
  },
): RecordedExistingSaid => {
  // A path given to --config is the person's own: escaped where it holds a character that is not seen.
  const shown = (path: string) =>
    Option.isSome(options.config)
      ? printablePath(shownFrom(options.from, path))
      : shownFrom(options.from, path);
  return {
    recorded: (script, outcome) =>
      Effect.gen(function* () {
        if (options.text) {
          yield* output.success(`Linked to ${script.name} (${script.id}).`);
        }
        const lines = recordedLines(
          script,
          outcome,
          shown,
          Option.map(options.above, shown),
          options.config,
        );
        yield* output.success(lines.success);
        for (const line of lines.warnings) yield* output.warn(line);
      }),
    notRecorded: (script, outcome) => {
      const line = notRecordedLine(
        outcome,
        Option.getOrElse(options.asked, () => script.id),
        options.caller,
        options.config,
      );
      return output.warn(
        options.caller === "offer"
          ? `${notLinked(options.config)} ${line}`
          : line,
      );
    },
  };
};

/** How the failures of `link`'s record read, for its table. */
export const linkErrors = {
  LinkRefused: (failure: LinkRefused) =>
    linkRefusedPresentation(failure.reason, failure.config),
  LinkNotRecorded: (failure: LinkNotRecorded) => ({
    message: `Script ${failure.id} was not linked: it could not be recorded in ${fileNamed(failure.config)}.`,
    hint: "Read the warning printed before this error (on stderr): it says why.",
  }),
  DnsScriptNotLinked: (failure: DnsScriptNotLinked) =>
    dnsNotLinkedPresentation(failure.id, failure.config),
};
