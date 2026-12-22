/**
 * An action's `session` (`db shell`): standard input, entries typed one
 * after another, and what the session itself answers rather than the
 * action: its settings, timing, history and saved entries. All of it is
 * named in the IR and belongs to the interface, like reading flags; the
 * action only ever sees one entry at a time (objects.ts runs it).
 */
import { createInterface, type Interface } from "node:readline";
import { CommandInputError } from "@bunny.net/catalogue";
import { type Action, DatabaseSql } from "@bunny.net/domain";
import { Clock, Context, Data, Effect, Option, type Scope } from "effect";
import { printResult, say } from "./output.ts";
import { HISTORY_SIZE, readHistory, savedFolder, savedIn, writeHistory } from "./session-files.ts";

/** Ctrl+C at the prompt. `typed`: there was something on the line, now gone. */
export class LineCancelled extends Data.TaggedError("LineCancelled")<{ readonly typed: boolean }> {}

/** Shows `prompt`, then the line typed: none once the person leaves (Ctrl+D). */
export type ReadLine = (prompt: string) => Effect.Effect<Option.Option<string>, LineCancelled>;

/** A person's terminal, a line at a time. */
export interface Lines {
  readonly read: ReadLine;
  /** Yes or no, answered now: never by a line pasted before it was asked, and not kept in the history. */
  readonly confirm: (question: string) => Effect.Effect<boolean>;
  /** Every line typed, newest first, those from before included. */
  readonly history: () => ReadonlyArray<string>;
  readonly forget: Effect.Effect<void>;
  /** Ends when Ctrl+C is pressed while an entry runs rather than at the prompt. */
  readonly stopped: Effect.Effect<void>;
}

export interface StdinService {
  /** A person types here; otherwise it's a pipe, a file or nothing. */
  readonly isTerminal: boolean;
  /** Everything piped in. */
  readonly readAll: Effect.Effect<string>;
  /** Lines typed at the terminal, for as long as the scope lasts, after the `history` typed before (newest first). */
  readonly lines: (history: ReadonlyArray<string>) => Effect.Effect<Lines, never, Scope.Scope>;
}

type Answer = Effect.Effect<Option.Option<string>, LineCancelled>;

/** Lines as they come, pasted ones queued until they're read, over Node's readline. */
const linesOver = (terminal: Interface, output: NodeJS.WritableStream): Lines => {
  // Readline keeps its history on the interface, newest first; Node's types leave it out.
  const typed = (terminal as unknown as { readonly history: Array<string> }).history;
  const queued: Array<string> = [];
  let waiting: ((answer: Answer) => void) | undefined;
  let stop: (() => void) | undefined;
  let closed = false;
  const answer = (value: Answer) => {
    const resume = waiting;
    waiting = undefined;
    // Later, so the rest of a paste is queued rather than answering what this line asks.
    if (resume) setImmediate(() => resume(value));
  };
  terminal.on("line", (line) => {
    if (waiting) answer(Effect.succeed(Option.some(line)));
    else queued.push(line);
  });
  terminal.on("close", () => {
    closed = true;
    answer(Effect.succeed(Option.none()));
  });
  terminal.on("SIGINT", () => {
    const typed = terminal.line !== "";
    // Pasted lines not run yet are what's being stopped.
    queued.length = 0;
    if (typed) {
      terminal.write(null, { ctrl: true, name: "e" });
      terminal.write(null, { ctrl: true, name: "u" });
    }
    if (waiting) {
      output.write("^C\n");
      answer(Effect.fail(new LineCancelled({ typed })));
    } else stop?.();
  });
  const ask = (prompt: string) =>
    Effect.callback<Option.Option<string>, LineCancelled>((resume) => {
      if (closed) return resume(Effect.succeed(Option.none()));
      waiting = resume;
      terminal.setPrompt(prompt);
      terminal.prompt();
    });
  return {
    read: (prompt) =>
      Effect.suspend(() => {
        const next = queued.shift();
        return next === undefined ? ask(prompt) : Effect.succeed(Option.some(next));
      }),
    confirm: (question) =>
      Effect.suspend(() => {
        const originalHistory = [...typed];
        return ask(`${question} (y/N) `).pipe(
          Effect.map((line) => Option.isSome(line) && /^y(es)?$/i.test(line.value.trim())),
          Effect.catchTag("LineCancelled", () => Effect.succeed(false)),
          Effect.ensuring(Effect.sync(() => typed.splice(0, typed.length, ...originalHistory))),
        );
      }),
    history: () => [...typed],
    forget: Effect.sync(() => {
      typed.length = 0;
    }),
    stopped: Effect.callback<void>((resume) => {
      stop = () => resume(Effect.void);
      return Effect.sync(() => {
        stop = undefined;
      });
    }),
  };
};

const stdinLive: StdinService = {
  isTerminal: process.stdin.isTTY === true,
  readAll: Effect.promise(async () => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  }),
  lines: (history) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() =>
          createInterface({
            input: process.stdin,
            output: process.stdout,
            terminal: true,
            history: [...history],
            historySize: HISTORY_SIZE,
          }),
        ),
        (terminal) => Effect.sync(() => terminal.close()),
      ),
      (terminal) => linesOver(terminal, process.stdout),
    ),
};

/** Standard input. Real runs read the process's; tests give text, or lines typed. */
export const Stdin = Context.Reference<StdinService>("bunny/cli/Stdin", { defaultValue: () => stdinLive });

export type Session = NonNullable<Action["session"]>;

/** `sql> ` continues as `...> `. */
const continuation = (prompt: string) => `${".".repeat(Math.max(3, prompt.trimEnd().length - 1))}> `;

/** SQL ends where a statement does: a trigger's body, or text in quotes, has `;` of its own. */
const isEnded = (session: Session, entry: string) =>
  session.end === undefined || (session.end === ";" ? DatabaseSql.isFinished(entry) : entry.endsWith(session.end));

/**
 * The next entry typed: lines joined until one ends with the session's
 * `end` (`;`), or one line starting with `commands` (`.tables`). None when
 * the person quits: Ctrl+D, an entry in `quit`, or Ctrl+C with nothing
 * typed. Ctrl+C otherwise drops what was typed. Blank lines are skipped.
 */
export const nextEntry = (session: Session, readLine: ReadLine) =>
  Effect.gen(function* () {
    let entry = "";
    while (true) {
      const line = yield* readLine(entry === "" ? session.prompt : continuation(session.prompt)).pipe(
        Effect.catchTag("LineCancelled", ({ typed }) =>
          Effect.succeed(typed || entry !== "" ? undefined : Option.none()),
        ),
      );
      if (line === undefined) {
        entry = "";
        continue;
      }
      if (Option.isNone(line)) return Option.none<string>();
      if (entry === "" && line.value.trim() === "") continue;
      entry = entry === "" ? line.value : `${entry}\n${line.value}`;
      const trimmed = entry.trim();
      const command = isCommand(session, trimmed);
      if ((session.quit ?? []).includes(trimmed.replace(/;+$/, ""))) return Option.none<string>();
      if (command || isEnded(session, trimmed)) return Option.some(trimmed);
    }
  });

// The session's own commands ------------------------------------------------

const isCommand = (session: Session, entry: string) =>
  session.commands !== undefined && entry.startsWith(session.commands);

/** `.mode csv;` as its command and the word after it. */
const words = (entry: string) => {
  const [command = "", word] = entry.replace(/;+$/, "").trim().split(/\s+/);
  return { command: command.toLowerCase(), word };
};

/** Whether an argument is an entry rather than an id or a name: `"SELECT 1"`, `.tables`, `seed.sql`. */
export const looksLikeEntry = (session: Session, text: string) =>
  /\s/.test(text.trim()) ||
  isCommand(session, text) ||
  (session.end !== undefined && text.trim().endsWith(session.end)) ||
  (session.files !== undefined && text.toLowerCase().endsWith(session.files));

/** Refuses what only a session answers, or asks about first, in an entry given or piped in. */
export const refuseSessionOnly = (action: Action, session: Session, entry: string, planning: boolean) => {
  const { command } = words(entry);
  const { set = [], confirm = [], saved, history, timing } = session;
  const setting = set.find((each) => each.command === command);
  const flag = action.fields.find((field) => field.key === setting?.field)?.flag;
  const own = [timing, history?.clear, saved?.save, saved?.run, saved?.list, saved?.remove];
  if (!setting && !own.includes(command)) {
    if (planning || !confirm.some((each) => each.destructive && each.command === command)) return Effect.void;
    return Effect.fail(
      new CommandInputError({
        message: `${command} asks before it runs, so it works in a session at a terminal only`,
      }),
    );
  }
  return Effect.fail(
    new CommandInputError({
      message: `${command} works in a session at a terminal only`,
      ...(flag ? { hint: `Use --${flag} here.` } : {}),
    }),
  );
};

/** What a session starts with, besides its action. */
export interface SessionStart<R> {
  readonly answers: Readonly<Record<string, unknown>>;
  /** The object's id, when it's known: its saved entries are kept by it. */
  readonly id: string | undefined;
  /** Where saved entries go instead (`--views-dir`). */
  readonly savedDir: string | undefined;
  /** Run one entry with the answers as they are now, and show its result or failure: whether it worked. */
  readonly run: (answers: Readonly<Record<string, unknown>>) => Effect.Effect<boolean, never, R>;
  readonly fail: (failure: CommandInputError) => Effect.Effect<void>;
}

/** Entries typed until the person leaves, each run in turn. A failed one doesn't end it. */
export const runEntries = <R>(action: Action, session: Session, start: SessionStart<R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { set = [], confirm = [], saved, history, timing } = session;
      const before = history ? yield* readHistory(history.file) : [];
      const lines = yield* (yield* Stdin).lines(before);
      if (history) {
        yield* Effect.addFinalizer(() => {
          const now = lines.history();
          return now.length === before.length && now[0] === before[0]
            ? Effect.void
            : writeHistory(history.file, now).pipe(Effect.catch((failure) => say(failure.message)));
        });
      }
      const folder = saved ? yield* savedFolder(saved.folder, start.savedDir, start.id) : undefined;
      const files = folder === undefined ? undefined : savedIn(folder, session.files ?? "");
      let answers = start.answers;
      let timed = false;
      let last: string | undefined;

      const run = (entry: string) =>
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeNanos;
          const worked = yield* Effect.raceFirst(
            start.run({ ...answers, [session.field]: entry }),
            Effect.as(
              Effect.andThen(lines.stopped, () => say("Stopped waiting. A change already sent may still happen.")),
              false,
            ),
          );
          const elapsed = Number((yield* Clock.currentTimeNanos) - started) / 1_000_000;
          if (timed && worked) yield* say(`${elapsed.toFixed(1)}ms`);
          return worked;
        });

      const change = (setting: NonNullable<Session["set"]>[number], word: string | undefined) =>
        Effect.gen(function* () {
          const field = action.fields.find((each) => each.key === setting.field);
          const allowed = field?.values;
          const value = setting.value ?? word?.toLowerCase();
          if (value === undefined || (allowed && !allowed.includes(String(value)))) {
            const now = answers[setting.field] ?? allowed?.[0] ?? "";
            return yield* say(`${setting.field}: ${String(now)}${allowed ? ` (${allowed.join(", ")})` : ""}`);
          }
          answers = { ...answers, [setting.field]: value };
          yield* say(setting.says ?? `${setting.field}: ${String(value)}`);
        });

      /** `.save`, `.view`, `.views` and `.unsave`. */
      const keep = (named: NonNullable<Session["saved"]>, command: string, word: string | undefined) =>
        Effect.gen(function* () {
          if (!files) {
            return yield* new CommandInputError({
              message: `${named.folder} are kept by id, which isn't known here`,
              hint: `Give the id when you start, or a folder: --${named.folder}-dir.`,
            });
          }
          if (command === named.list) {
            const all = yield* files.list;
            return yield* printResult(all.length === 0 ? `No saved ${named.folder}.` : all);
          }
          if (!word) return yield* new CommandInputError({ message: `Usage: ${command} NAME` });
          if (command === named.save) {
            if (last === undefined) {
              return yield* new CommandInputError({ message: "Nothing to save: nothing has run yet" });
            }
            yield* files.save(word, last);
            return yield* say(`Saved ${word}.`);
          }
          if (command === named.remove) {
            yield* files.remove(word);
            return yield* say(`Deleted ${word}.`);
          }
          const text = yield* files.read(word);
          // A file edited into a command would skip the question asked before one.
          if (text === "" || isCommand(session, text)) {
            return yield* new CommandInputError({ message: `${word} isn't a statement` });
          }
          yield* say(text);
          yield* run(text);
        });

      const entered = (entry: string) =>
        Effect.gen(function* () {
          if (!isCommand(session, entry)) {
            if (yield* run(entry)) last = entry;
            return;
          }
          const { command, word } = words(entry);
          const setting = set.find((each) => each.command === command);
          if (setting) return yield* change(setting, word);
          if (command === timing) {
            timed = !timed;
            return yield* say(timed ? "Timing each statement." : "Not timing.");
          }
          if (history && command === history.clear) {
            yield* lines.forget;
            yield* writeHistory(history.file, []);
            return yield* say("History cleared.");
          }
          if (saved && [saved.save, saved.run, saved.list, saved.remove].includes(command)) {
            return yield* keep(saved, command, word);
          }
          const asked = confirm.find((each) => each.command === command);
          const question = word ? asked?.question.replace("{}", word) : asked?.bare;
          if (question !== undefined && !(yield* lines.confirm(question))) return yield* say("Cancelled.");
          yield* run(entry);
        }).pipe(Effect.catchTag("CommandInputError", start.fail));

      while (true) {
        const entry = yield* nextEntry(session, lines.read);
        if (Option.isNone(entry)) break;
        yield* entered(entry.value);
      }
    }),
  );
