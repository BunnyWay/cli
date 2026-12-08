import { EnvFile, Progress } from "@bunny.net/effect-kit";
import {
  type EntryToSet,
  type FileEntry,
  forcedNames,
  guessSecrets,
  type PushOutcome,
  pushToScript,
  type Script,
  setScriptEntry,
} from "@bunny.net/scripting";
import { Data, Effect, Either, Option } from "effect";
import { boundConfig, rerun } from "@/commands/scripts/config-flag.ts";
import { failureMessage } from "@/commands/scripts/family.ts";
import type { ErrorTable } from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";

/** What a push is asked: `env push` gives all of it, `env set --from-file` only the file. */
export interface PushRequest {
  readonly file?: string;
  readonly all?: boolean;
  readonly secrets?: string | ReadonlyArray<string>;
  readonly plain?: string | ReadonlyArray<string>;
  readonly output: OutputFormat;
}

/** What was chosen to push: the entries, and the keys of those to store as secrets. */
export interface PushChoice {
  readonly chosen: ReadonlyArray<FileEntry>;
  readonly secretKeys: ReadonlySet<string>;
}

/** No file was named and no `.env` is in this directory or above it. */
export class NoEnvFile extends Data.TaggedError("NoEnvFile")<{
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}

/** The file named does not exist. */
export class EnvFileMissing extends Data.TaggedError("EnvFileMissing")<{
  readonly path: string;
}> {}

/** The file holds no variable. */
export class EnvFileEmpty extends Data.TaggedError("EnvFileEmpty")<{
  readonly path: string;
}> {}

/** Nobody can pick the entries and `--all` was not given. */
export class PushNeedsAll extends Data.TaggedError("PushNeedsAll")<{
  readonly path: string;
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}

/** `--secrets` or `--plain` names what the entries to push do not hold. */
export class ForcedNamesNotInFile extends Data.TaggedError(
  "ForcedNamesNotInFile",
)<{
  readonly flag: "--secrets" | "--plain";
  readonly missing: ReadonlyArray<string>;
  readonly available: ReadonlyArray<string>;
  readonly path: string;
}> {}

/** A name is in both `--secrets` and `--plain`. */
export class ForcedBothWays extends Data.TaggedError("ForcedBothWays")<{
  readonly names: ReadonlyArray<string>;
}> {}

/** A picker of the push was cancelled: nothing is pushed, since half an answer would decide what is stored readable. */
export class PushCancelled extends Data.TaggedError("PushCancelled") {}

export type PushRefusal =
  | NoEnvFile
  | EnvFileMissing
  | EnvFileEmpty
  | PushNeedsAll
  | ForcedNamesNotInFile
  | ForcedBothWays
  | PushCancelled;

const isOrAre = (names: ReadonlyArray<unknown>) =>
  names.length === 1 ? "is" : "are";

/** How the refusals of a push read, for the two commands that push. */
export const pushErrors: ErrorTable<
  | PushRefusal
  | {
      readonly _tag: "EnvFileMalformed";
      readonly path: string;
      readonly unterminated: ReadonlyArray<string>;
    }
> = {
  NoEnvFile: (failure) => ({
    message: "No .env file found.",
    hint: `Pass a path explicitly, e.g. \`${rerun("env push .env.production", failure.config)}\`.`,
  }),
  EnvFileMissing: (failure) => ({
    message: `No such file: ${failure.path}.`,
    hint: "Pass the path to an existing .env file, or omit it to use the nearest one.",
  }),
  EnvFileMalformed: (failure) => ({
    message: `Unclosed quote in ${failure.path}: ${failure.unterminated.join(", ")}.`,
    hint: "Close the quote, or the value would be pushed truncated.",
  }),
  EnvFileEmpty: (failure) => ({
    message: `No variables found in ${failure.path}.`,
  }),
  PushNeedsAll: (failure) => ({
    message:
      "Nothing chose which variables to push: the picker needs a terminal, and --all was not given.",
    hint: `Run \`${rerun(`env push ${failure.path} --all`, failure.config)}\` to push every variable in the file.`,
  }),
  ForcedNamesNotInFile: (failure) => ({
    message: `${failure.flag} named ${failure.missing.join(", ")}, which ${isOrAre(failure.missing)} not in ${failure.path}.`,
    hint: `Available: ${failure.available.join(", ")}`,
  }),
  ForcedBothWays: (failure) => ({
    message: `${failure.names.join(", ")} ${isOrAre(failure.names)} in both --secrets and --plain.`,
    hint: "Name each variable in one of the two.",
  }),
  PushCancelled: { message: "Cancelled." },
};

/**
 * Read the file and settle what to push: every entry with `--all`, else the
 * picker; then which are secrets, by `--secrets` and `--plain`, then the
 * name, with a second picker at a terminal without `--all`. Nothing is
 * asked of the API here.
 */
export const choosePush = (request: PushRequest) =>
  Effect.gen(function* () {
    const files = yield* EnvFile;
    const prompt = yield* Prompt;
    const canPrompt = yield* Effect.flatMap(Interactivity, (interactivity) =>
      interactivity.canPrompt(request.output),
    );
    // An empty path is no path, and is not looked for either: `env push ""` finds no file.
    if (request.file === "") {
      return yield* Effect.fail(new NoEnvFile({ config: yield* boundConfig }));
    }
    const path =
      request.file ??
      (yield* Effect.flatMap(
        files.find(),
        Option.match({
          onSome: Effect.succeed,
          onNone: () =>
            Effect.flatMap(boundConfig, (config) =>
              Effect.fail(new NoEnvFile({ config })),
            ),
        }),
      ));
    const entries = yield* Effect.flatMap(
      files.read(path),
      Option.match({
        onSome: Effect.succeed,
        onNone: () => Effect.fail(new EnvFileMissing({ path })),
      }),
    );
    if (entries.length === 0) {
      return yield* Effect.fail(new EnvFileEmpty({ path }));
    }
    if (canPrompt) {
      yield* Effect.flatMap(Output, (output) =>
        output.info(`Reading ${path} (${entries.length} variables).`),
      );
    }

    const cancelled = () => new PushCancelled();
    let chosen: ReadonlyArray<FileEntry> = entries;
    if (!request.all) {
      if (!canPrompt) {
        return yield* Effect.fail(
          new PushNeedsAll({ path, config: yield* boundConfig }),
        );
      }
      chosen = yield* prompt
        .multiselect({
          message: "Variables to push (space to toggle):",
          choices: entries.map((entry) => ({
            title: entry.key,
            value: entry,
            selected: true,
          })),
          hint: "Space to toggle, Enter to confirm",
        })
        .pipe(Effect.mapError(cancelled));
    }
    if (chosen.length === 0) {
      return { chosen, secretKeys: new Set<string>() } satisfies PushChoice;
    }

    const guessed = yield* Either.match(
      guessSecrets(
        chosen,
        forcedNames(request.secrets),
        forcedNames(request.plain),
      ),
      {
        onRight: Effect.succeed,
        onLeft: (refusal) =>
          Effect.fail(
            refusal._tag === "ForcedBothKinds"
              ? new ForcedBothWays({ names: refusal.names })
              : new ForcedNamesNotInFile({
                  flag: refusal.secret ? "--secrets" : "--plain",
                  missing: refusal.missing,
                  available: refusal.available,
                  path,
                }),
          ),
      },
    );
    if (request.all || !canPrompt) {
      return { chosen, secretKeys: guessed } satisfies PushChoice;
    }
    const picked = yield* prompt
      .multiselect({
        message: "Which are secrets? (stored encrypted, never readable again)",
        choices: chosen.map((entry) => ({
          title: entry.key,
          value: entry.key,
          selected: guessed.has(entry.key),
        })),
        hint: "Space to toggle, Enter to confirm",
      })
      .pipe(Effect.mapError(cancelled));
    return { chosen, secretKeys: new Set(picked) } satisfies PushChoice;
  });

/**
 * Push what was chosen to a script already read: its secrets are fetched,
 * each entry is planned against the environment, and the plan is carried
 * out. With nothing chosen nothing is asked of the API.
 */
export const runPush = (
  script: Pick<Script, "id" | "variables">,
  { chosen, secretKeys }: PushChoice,
) =>
  chosen.length === 0
    ? Effect.succeed<ReadonlyArray<PushOutcome>>([])
    : Effect.scoped(
        Effect.gen(function* () {
          const step = yield* Effect.flatMap(Progress, (progress) =>
            progress.start("Pushing variables..."),
          );
          return yield* pushToScript(script, chosen, secretKeys, (name) =>
            step.relabel(`Pushing ${name}...`),
          );
        }),
      );

/**
 * Set one entry on a script already read, under one step that is relabelled
 * when the check has passed: a refused set never says it is setting. The
 * step ends with the write, before anything is printed.
 */
export const runSet = (
  script: Pick<Script, "id" | "variables">,
  entry: EntryToSet,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const step = yield* Effect.flatMap(Progress, (progress) =>
        progress.start("Checking for conflicts..."),
      );
      yield* setScriptEntry(
        script,
        entry,
        step.relabel(
          entry.secret ? "Setting secret..." : "Setting variable...",
        ),
      );
    }),
  );

const heldAs = (outcome: Extract<PushOutcome, { _tag: "Skipped" }>) =>
  outcome.heldAs === "Secret"
    ? "already exists as a secret"
    : "already exists as a variable";

/** Print what became of each entry. `config` is the file given to `--config`, from the working directory: the command a skipped name is to be removed with carries it. */
export const reportPush = (
  outcomes: ReadonlyArray<PushOutcome>,
  config: Option.Option<string>,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    if (outcomes.length === 0) {
      yield* output.info("Nothing pushed.");
      return;
    }
    for (const outcome of outcomes) {
      switch (outcome._tag) {
        case "Skipped":
          yield* output.warn(`Skipped ${outcome.name}: ${heldAs(outcome)}.`);
          break;
        case "Failed":
          yield* output.error(
            `Failed ${outcome.name}: ${failureMessage(outcome.failure)}`,
          );
          break;
        default:
          yield* output.success(
            `${outcome.secret ? "Secret" : "Variable"} "${outcome.name}" ${
              outcome._tag === "Created" ? "created" : "updated"
            }.`,
          );
      }
    }
    const skipped = outcomes.find((outcome) => outcome._tag === "Skipped");
    if (skipped !== undefined) {
      yield* output.dim(
        `  Remove a conflicting name first: ${rerun(`env remove ${skipped.name}`, config)}`,
      );
    }
  });

const documentOf = (outcome: PushOutcome) => {
  const { name, secret } = outcome;
  switch (outcome._tag) {
    case "Created":
      return { name, secret, action: "created" };
    case "Updated":
      return { name, secret, action: "updated" };
    case "Skipped":
      return { name, secret, action: "skipped", reason: heldAs(outcome) };
    case "Failed":
      return {
        name,
        secret,
        action: "failed",
        reason: failureMessage(outcome.failure),
      };
  }
};

/** The push report as a document: one object per entry, in the file's order. */
export const pushDocument = (outcomes: ReadonlyArray<PushOutcome>): unknown =>
  outcomes.map(documentOf);

/** A push exits 1 only when an entry failed; a skipped one does not fail it. */
export const pushExitCode = (outcomes: ReadonlyArray<PushOutcome>): 0 | 1 =>
  outcomes.some((outcome) => outcome._tag === "Failed") ? 1 : 0;
