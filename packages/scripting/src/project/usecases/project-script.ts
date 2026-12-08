import {
  ProjectConfig,
  type ProjectConfigFile,
  ProjectDirectory,
  type ProjectFileNotPlain,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import {
  type Links,
  type ScriptCreation,
  type ScriptsConfiguration,
  scriptTarget,
} from "../domain/deploy-target.ts";
import {
  type LinkRefusal,
  linkedScriptId,
  SCRIPT_LINK_FILE,
  ScriptLinkUnusable,
} from "../domain/link.ts";
import {
  type IdIn,
  type RecordId,
  recordingChange,
} from "../domain/recording.ts";
import { linkedScript, linksCounted } from "./project-link.ts";

/** A configuration as a command read it: the model's values, and the file they came from as the service handed it out. */
export interface ConfigurationRead extends ScriptsConfiguration {
  readonly file: ProjectConfigFile;
}

/** What became of the link file once its script's id was in the configuration. */
export type LinkFate =
  | { readonly removed: true }
  | { readonly removed: false; readonly reason: LinkRefusal };

/**
 * What a merge of the link beside a configuration came to. `id` is the
 * link's script throughout.
 *
 * - `merged`: the id was written into the configuration.
 * - `already`: the configuration names that script by now (two commands at
 *   once): nothing was written.
 * - `other`: the configuration names another script by now. It is not
 *   overwritten, the link is left, and **the configuration's script is the
 *   one used**.
 * - `not-placed`: the id cannot be put into the text. `write-failed`: the
 *   system refused, with its code; a write it cut short can have left the
 *   file damaged. In both the link is left and its script is used.
 */
export type MergeOutcome =
  | { readonly kind: "merged"; readonly id: ScriptId; readonly link: LinkFate }
  | { readonly kind: "already"; readonly id: ScriptId; readonly link: LinkFate }
  | {
      readonly kind: "other";
      readonly id: ScriptId;
      readonly found: ScriptId;
    }
  | { readonly kind: "not-placed"; readonly id: ScriptId }
  | {
      readonly kind: "write-failed";
      readonly id: ScriptId;
      readonly code: string;
    };

/** Where a merge happened: the configuration file and the link file, absolute. */
export interface MergeSite {
  readonly path: string;
  readonly link: string;
}

/**
 * The script a command means.
 *
 * - `named`: `from` says what named it. `written` is whether the id is in
 *   the configuration's file as far as this run knows: a script that then
 *   turns out not to exist is one the file names.
 * - `unnamed`: nothing names one. `remember` is where a script picked for
 *   the project is remembered (`here`: the run's file, which is the working
 *   directory's `bunny.jsonc` unless the run was given a file; or the
 *   configuration's file), `creation` what the configuration names to
 *   create, and `links` whether a link was looked for: `ignored` when the
 *   run was given its file, and no link was read.
 */
export type ProjectScript<Configuration extends ConfigurationRead> =
  | {
      readonly _tag: "named";
      readonly id: ScriptId;
      readonly from: "argument" | "link" | "configuration" | "merged";
      readonly written: boolean;
      readonly configuration: Option.Option<Configuration>;
    }
  | {
      readonly _tag: "unnamed";
      readonly remember: "here" | { readonly configuration: Configuration };
      readonly creation: Option.Option<ScriptCreation>;
      readonly links: Links;
    };

/** What `projectScript` says as it learns it, inside its uninterruptible region; a notification that dies is dropped. */
export interface ProjectScriptSaid {
  readonly merged: (
    outcome: MergeOutcome,
    site: MergeSite,
  ) => Effect.Effect<void>;
}

const said = (notification: () => Effect.Effect<void>): Effect.Effect<void> =>
  Effect.suspend(notification).pipe(Effect.catchAllDefect(() => Effect.void));

/** A refusal of the port's, as the model's reason. A name that is not one file name cannot happen for the link file's own name: a defect. */
export const linkRefusal = (
  failure: UnsafeProjectPath | ProjectFileNotPlain | ProjectFileUnavailable,
): Effect.Effect<LinkRefusal> => {
  switch (failure._tag) {
    case "ProjectFileUnavailable":
      return Effect.succeed({ kind: "unavailable", code: failure.code });
    case "ProjectFileNotPlain":
      return Effect.succeed({ kind: "not-plain", why: failure.why });
    case "UnsafeProjectPath":
      return Effect.dieMessage("The link file's name is not a file name.");
  }
};

/**
 * `readPlainIn`'s refusal, as the model reads a project's file: on the
 * right, why it is not plain, a link of either kind being a link; on the
 * left, the code of a name that is not a file, which the port answers as
 * `EINVAL` and not as this refusal.
 */
export const plainFileRefusal = (
  why: ProjectFileNotPlain["why"],
): Either.Either<"link" | "too-long", string> => {
  switch (why) {
    case "link":
    case "directory-link":
      return Either.right("link");
    case "too-long":
      return Either.right("too-long");
    case "not-file":
      return Either.left("EINVAL");
  }
};

/** Where the link beside a configuration's file is, whether one is there or not. */
export const linkPathBeside = (
  file: ProjectConfigFile,
): Effect.Effect<string, never, ProjectConfig | ProjectDirectory> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const directory = yield* ProjectDirectory;
    return directory.pathOf(yield* config.directoryOf(file), SCRIPT_LINK_FILE);
  });

/**
 * The link beside a configuration's file, read once, as text: where it is,
 * and what it holds; none when no file is there. Only a plain file in a
 * plain state directory is read: a link that cannot be used is a failure,
 * never an absence.
 *
 * None when links do not count for this run (`linksCounted`): then nothing
 * is read, and no path is made up.
 */
export const linkTextBeside = (
  file: ProjectConfigFile,
): Effect.Effect<
  Option.Option<{
    readonly site: MergeSite;
    readonly text: Option.Option<string>;
  }>,
  ScriptLinkUnusable,
  ProjectConfig | ProjectDirectory
> =>
  Effect.gen(function* () {
    if (!(yield* linksCounted)) return Option.none();
    const config = yield* ProjectConfig;
    const directory = yield* ProjectDirectory;
    const root = yield* config.directoryOf(file);
    const site = {
      path: file.path,
      link: directory.pathOf(root, SCRIPT_LINK_FILE),
    };
    const text = yield* directory
      .readPlain(root, SCRIPT_LINK_FILE)
      .pipe(
        Effect.catchAll((failure) =>
          Effect.flatMap(linkRefusal(failure), (reason) =>
            Effect.fail(new ScriptLinkUnusable({ ...site, reason })),
          ),
        ),
      );
    return Option.some({ site, text });
  });

/** The script the link beside a configuration's file names; none when there is no link, it names none, or links do not count for this run. A link that cannot be used is a failure, never an absence. */
export const linkBeside = (
  file: ProjectConfigFile,
): Effect.Effect<
  Option.Option<{ readonly id: ScriptId; readonly site: MergeSite }>,
  ScriptLinkUnusable,
  ProjectConfig | ProjectDirectory
> =>
  Effect.map(linkTextBeside(file), (beside) =>
    Option.flatMap(beside, ({ site, text }) =>
      Option.map(Option.flatMap(text, linkedScriptId), (id) => ({ id, site })),
    ),
  );

/**
 * Remove the link beside a configuration's file, and say what became of
 * it. Never fails.
 *
 * Not gated by `linksCounted`: a caller reads the link through a gated
 * reader first. Bound, only `deleteScriptForgetting` calls it without one,
 * by the owner's ruling of 2026-12-08.
 */
export const removeLinkBeside = (
  file: ProjectConfigFile,
): Effect.Effect<LinkFate, never, ProjectConfig | ProjectDirectory> =>
  Effect.gen(function* () {
    const config = yield* ProjectConfig;
    const directory = yield* ProjectDirectory;
    const root = yield* config.directoryOf(file);
    const removed = yield* Effect.either(
      directory.remove(root, SCRIPT_LINK_FILE),
    );
    if (Either.isRight(removed)) return { removed: true } as const;
    return {
      removed: false,
      reason: yield* linkRefusal(removed.left),
    } as const;
  });

/**
 * Which script a command means, in either mode, and the one place a link
 * beside a configuration is merged into it.
 *
 * Without a configuration: the id given, else the nearest link's, else
 * `unnamed`. With one: the id given, else the configuration's, else the
 * script of the link **beside the configuration's file** (no other link is
 * looked at), else `unnamed`.
 *
 * When the run was given its configuration file, no link counts
 * (`linksCounted`): none is read, merged or removed, and an unnamed answer
 * says `links: "ignored"`.
 *
 * A link's id is written into the configuration and the link file removed,
 * as one region an interrupt does not cut, unless `merge` is false: then
 * the link's script is used and nothing is written (a command about to
 * delete that script). A merge never fails the command: what it came to is
 * said through `says.merged`, and the script is the link's, or the
 * configuration's when it names another by then.
 */
export const projectScript = <Configuration extends ConfigurationRead>(
  given: Option.Option<ScriptId>,
  configuration: Option.Option<Configuration>,
  how: {
    readonly edit: RecordId;
    readonly idIn: IdIn;
    readonly merge: boolean;
  },
  says: ProjectScriptSaid,
): Effect.Effect<
  ProjectScript<Configuration>,
  ProjectFileUnavailable | ScriptLinkUnusable,
  ProjectConfig | ProjectDirectory
> =>
  Effect.gen(function* () {
    const links: Links = (yield* linksCounted) ? "counted" : "ignored";
    const target = scriptTarget({ id: given, configuration, links });
    const named = (
      id: ScriptId,
      from: "argument" | "link" | "configuration" | "merged",
      written: boolean,
    ): ProjectScript<Configuration> => ({
      _tag: "named",
      id,
      from,
      written,
      configuration,
    });
    if (target.script.from === "argument") {
      return named(target.script.id, "argument", false);
    }
    if (target.mode === "link") {
      const unnamedHere: ProjectScript<Configuration> = {
        _tag: "unnamed",
        remember: "here",
        creation: Option.none(),
        links,
      };
      if (target.script.from === "none") return unnamedHere;
      return Option.match(yield* linkedScript, {
        onSome: (id) => named(id, "link", false),
        onNone: () => unnamedHere,
      });
    }
    if (target.script.from === "configuration") {
      return named(target.script.id, "configuration", true);
    }
    const { creation } = target.script;
    const { file } = target.configuration;
    const unnamedConfigured: ProjectScript<Configuration> = {
      _tag: "unnamed",
      remember: { configuration: target.configuration },
      creation,
      links: target.script.links,
    };
    switch (target.script.links) {
      case "ignored":
        return unnamedConfigured;
      case "counted":
        break;
    }
    const beside = yield* linkBeside(file);
    if (Option.isNone(beside)) return unnamedConfigured;
    const { id, site } = beside.value;
    if (!how.merge) return named(id, "link", false);

    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const config = yield* ProjectConfig;
        const written = yield* Effect.either(
          config.rewrite(file, recordingChange(how, id)),
        );
        let outcome: MergeOutcome;
        if (Either.isLeft(written)) {
          outcome = { kind: "write-failed", id, code: written.left.code };
        } else if (Option.isNone(written.right)) {
          outcome = { kind: "merged", id, link: yield* removeLinkBeside(file) };
        } else if (written.right.value.kind === "changed") {
          outcome = { kind: "not-placed", id };
        } else if (written.right.value.found === id) {
          outcome = {
            kind: "already",
            id,
            link: yield* removeLinkBeside(file),
          };
        } else {
          outcome = { kind: "other", id, found: written.right.value.found };
        }
        yield* said(() => says.merged(outcome, site));
        switch (outcome.kind) {
          case "merged":
          case "already":
            return named(id, "merged", true);
          case "other":
            return named(outcome.found, "configuration", true);
          case "not-placed":
          case "write-failed":
            return named(id, "link", false);
        }
      }),
    );
  });
