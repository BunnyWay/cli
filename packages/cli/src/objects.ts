/**
 * Business objects as commands: one per action, at the object's path
 * (`bunny scripts status <id>`, `bunny storage zones create`,
 * `bunny stream libraries security tokens enable <library>`). Nothing here
 * knows about any object. Every action runs the same stages:
 *
 * 1. Gather: flags given, plus answers to the action's questions when a
 *    terminal can prompt.
 * 2. Decode: the id and the input, through the object's Schemas.
 * 3. Decide: `--dry-run` runs the use case over the planning `Api` port
 *    instead (reads go through, writes are recorded, not sent), prints the
 *    writes and what would be saved locally, and stops. Otherwise
 *    destructive actions ask, or need --force.
 * 4. Run: the use case, over the live `Api` port.
 * 5. Encode: the result, through the action's output Schema, into a document.
 * 6. Present: the document as text or JSON (output.ts), then any local
 *    side effect the action offers (saving connection details to .env).
 */
import {
  CommandInputError,
  describeFilesPlan,
  describeLookup,
  describePlan,
  execute,
  findCommand,
  idOf,
  lookupBrand,
  makeFilesPlan,
  makePlan,
  type PlannedWrite,
} from "@bunny.net/catalogue";
import {
  type Action,
  Approval,
  type BusinessObject,
  type Choice,
  type Field,
  formatRef,
  makeLocalPlan,
  Vault,
  vaultWith,
} from "@bunny.net/domain";
import { Console, Effect, type Layer, Option, Redacted, Schema, SchemaIssue } from "effect";
import { Argument, Command, Flag, Prompt, TerminalCapabilities } from "effect/cli";
import { withApi, withPlan } from "./api.ts";
import { optionalEnv } from "./config-file.ts";
import { approval, gate, gateable } from "./confirm.ts";
import { existingKeys, writeEnv } from "./env-file.ts";
import { nameToId } from "./names.ts";
import {
  at,
  fieldArgument,
  fromLink,
  idInput,
  idIsLocal,
  linkFlag,
  plannedLink,
  plannedUnlink,
  printable,
  readLocalFields,
  removeLink,
  resolveId,
  soleLink,
  typedId,
  writeLink,
  writeLocalFiles,
} from "./object-local.ts";
import { asText, ExitCode, handled, outputMode, printFailure, printResult, printVerbatim, say } from "./output.ts";
import { fallbackPrompt, select } from "./prompts.ts";
import { looksLikeEntry, refuseSessionOnly, runEntries, Stdin } from "./session.ts";
import { outputFlag } from "./settings.ts";
import { type DatabaseGiven, databaseAt, hostOf, RunDatabase, withDatabaseEnv } from "./sql.ts";

const canPrompt = Effect.gen(function* () {
  return (yield* TerminalCapabilities.TerminalCapabilities).canPrompt;
});

/** Run a use case over the live port, with the CLI's credentials. */
const live = <A, E, R>(effect: Effect.Effect<A, E, R>) => withApi(effect);

// 1. Gather

/** What a field naming a connection can be: the saved ones, then each source, to give its credentials now. */
const connectionChoices = (saver: Action) =>
  Effect.gen(function* () {
    const saved = yield* live(Effect.flatMap(Vault, (vault) => vault.list())).pipe(Effect.orElseSucceed(() => []));
    const sources = saver.fields.find((each) => each.type === "choice")?.ask?.choices;
    return [
      ...saved.map((each) => ({ title: `${formatRef(each)} (saved)`, value: formatRef(each) })),
      ...(Array.isArray(sources) ? (sources as ReadonlyArray<Choice>) : []),
    ];
  });

/** The question for one field. Choices that can't be loaded (no key, offline) fall back to typing. */
const question = (object: BusinessObject, field: Field, answers: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const ask = field.ask as NonNullable<Field["ask"]>;
    const connection = connectionSaver(object, field);
    if (connection) return select(ask.message, yield* connectionChoices(connection.saver)) as Prompt.Prompt<unknown>;
    const source = typeof ask.choices === "function" ? ask.choices(answers) : ask.choices;
    const choices: ReadonlyArray<Choice> = Array.isArray(source)
      ? (source as ReadonlyArray<Choice>)
      : source
        ? yield* live(source as Effect.Effect<ReadonlyArray<Choice>, unknown, never>).pipe(
            Effect.catch(() =>
              Console.error(`Couldn't load choices for --${field.flag}, so type it.`).pipe(
                Effect.as([] as ReadonlyArray<Choice>),
              ),
            ),
          )
        : [];
    if (choices.length > 0) return select(ask.message, choices);
    if (field.type === "boolean")
      return Prompt.Confirm({ message: ask.message, initial: ask.initial ?? true }) as Prompt.Prompt<unknown>;
    if (field.type === "integer") return Prompt.Int({ message: ask.message }) as Prompt.Prompt<unknown>;
    if (field.type === "number") return Prompt.Number({ message: ask.message }) as Prompt.Prompt<unknown>;
    // A credential isn't echoed as it's typed.
    if (field.secret) {
      return Prompt.Password({ message: ask.message }).pipe(
        Prompt.map((text) => Redacted.value(text).trim()),
      ) as Prompt.Prompt<unknown>;
    }

    return Prompt.String({ message: ask.message }).pipe(Prompt.map((text) => text.trim())) as Prompt.Prompt<unknown>;
  });

/** A variable's text as its field takes it. A boolean that's neither yes nor no is left for decoding to refuse. */
const fromEnv = (field: Field, value: string) => {
  if (field.type === "integer" || field.type === "number") return Number(value);
  if (field.type !== "boolean") return value;
  if (/^(true|1|yes|on)$/i.test(value)) return true;
  return /^(false|0|no|off)$/i.test(value) ? false : value;
};

/**
 * Flags first; then the environment for a field that names variables (a
 * credential for another service); then, in a terminal, the action's
 * questions for anything still missing (whose keys go in `asked`).
 */
const gather = (
  object: BusinessObject,
  action: Action,
  given: Readonly<Record<string, unknown>>,
  asked: Set<string> = new Set(),
) =>
  Effect.gen(function* () {
    const answers: Record<string, unknown> = { ...given };
    for (const field of action.fields) {
      if (answers[field.key] !== undefined || !field.env) continue;
      for (const name of field.env) {
        const value = (yield* optionalEnv(name))?.trim();
        if (value) {
          answers[field.key] = fromEnv(field, value);
          break;
        }
      }
    }
    if (!(yield* canPrompt)) return answers;
    for (const field of action.fields) {
      if (answers[field.key] !== undefined || !field.ask) continue;
      if (field.ask.when && !field.ask.when(answers)) continue;
      const answer = yield* Prompt.run(yield* question(object, field, answers));
      // An empty answer to an optional question means "skip".
      if (answer === "") continue;
      answers[field.key] = answer;
      asked.add(field.key);
    }

    return answers;
  });

// 2. Decode

const formatter = SchemaIssue.makeFormatterStandardSchemaV1();

/** `--region: is required`, `--tier: Expected "hdd" | "ssd"`, or a rule's own message. */
const describeIssue = (action: Action, issue: SchemaIssue.Issue) =>
  formatter(issue)
    .issues.map(({ path, message }) => {
      const first = (path ?? [])[0];
      const key = String(typeof first === "object" && first !== null ? first.key : (first ?? ""));
      const flag = action.fields.find((field) => field.key === key)?.flag;
      const what = message === "Missing key" ? "is required" : message;

      return flag ? `--${flag}: ${what}` : what;
    })
    .join("; ");

export const decodeInput = (action: Action, answers: Readonly<Record<string, unknown>>) =>
  Schema.decodeUnknownEffect(action.input as Schema.Decoder<unknown>)(answers).pipe(
    Effect.mapError((error) => new CommandInputError({ message: describeIssue(action, error.issue) })),
  );

const decodeId = (object: BusinessObject, raw: number | string) =>
  Schema.decodeUnknownEffect(object.id.schema as Schema.Decoder<unknown>)(raw).pipe(
    Effect.mapError(
      () =>
        new CommandInputError({
          message: `${raw} isn't a valid ${object.singular} id${object.id.type === "integer" ? ": a positive whole number" : ""}`,
        }),
    ),
  );

// 2b. A connection for this run: credentials as flags or variables, never saved

/** The name a connection held for one run goes by: `vimeo:this-run`. */
const RUN_CONNECTION = "this-run";

/** The action that saves a field's connection, and its credential fields (those with `env` or `secret`). */
const connectionSaver = (object: BusinessObject, field: Field) => {
  const saver = field.connection ? object.actions.find((each) => each.name === field.connection?.savedBy) : undefined;
  return saver
    ? { saver, credentials: saver.fields.filter((each) => each.env !== undefined || each.secret === true) }
    : undefined;
};

/** The flag config key a saver's credential field takes on the action that names a connection. */
const credentialKey = (field: Field) => `credential:${field.key}`;

/** Offer to save credentials just typed, through the action that saves them. Not saving them is fine. */
const offerConnection = (saver: Action, source: string, input: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const ref = formatRef({ source, name: String(input.name) });
    const saved = yield* live(Effect.flatMap(Vault, (vault) => vault.list())).pipe(Effect.orElseSucceed(() => []));
    const replacing = saved.some((each) => formatRef(each) === ref);
    const wanted = yield* Prompt.run(
      Prompt.Confirm({
        message: `Save these on this machine as ${ref} for next time?${replacing ? " It replaces the one saved." : ""}`,
        initial: !replacing,
      }),
    );
    if (!wanted) return;
    yield* live(saver.run(undefined, input)).pipe(
      Effect.matchEffect({
        onFailure: (error) => say(`Couldn't save them: ${(error as { readonly message: string }).message}`),
        onSuccess: () => say(`Saved ${ref}`),
      }),
    );
  });

/**
 * A field naming a connection that's given a bare source (`--connection
 * vimeo`) instead of `source:name`: the source's credentials are gathered as
 * the saving action would (its flags, then its variables, then, at a
 * terminal, its questions), checked by its rules, and held for this run
 * only, as `vimeo:this-run`, over the vault. Nothing is saved, unless a
 * person typed them and says to; the action still only names a connection.
 */
const connectionForRun = (
  object: BusinessObject,
  action: Action,
  answers: Record<string, unknown>,
  parsed: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    let held: Layer.Layer<Vault, never, Vault> | undefined;
    for (const field of action.fields) {
      const value = answers[field.key];
      const found = connectionSaver(object, field);
      if (!found || typeof value !== "string") continue;
      const { saver, credentials } = found;
      const flagged = credentials.filter((credential) => {
        const flag = parsed[credentialKey(credential)] as Option.Option<unknown> | undefined;
        return flag !== undefined && Option.isSome(flag);
      });
      if (value.includes(":")) {
        if (flagged.length === 0) continue;
        return yield* new CommandInputError({
          message: `--${flagged[0]?.flag} is for --${field.flag} <source> alone: ${value} has its own credentials`,
        });
      }
      const choice = saver.fields.find((each) => each.type === "choice");
      if (!choice || !(choice.values ?? []).includes(value)) {
        return yield* new CommandInputError({
          message: `--${field.flag}: "${value}" is neither a saved connection (source:name) nor a source (${(choice?.values ?? []).join(", ")})`,
          hint: "See the saved ones with `bunny stream import connections list`.",
        });
      }
      const given: Record<string, unknown> = { [choice.key]: value };
      for (const credential of flagged) {
        given[credential.key] = Option.getOrUndefined(parsed[credentialKey(credential)] as Option.Option<unknown>);
      }
      const asked = new Set<string>();
      const input = (yield* decodeInput(saver, yield* gather(object, saver, given, asked))) as Readonly<
        Record<string, unknown>
      >;
      const values: Record<string, string> = {};
      for (const credential of credentials) {
        const each = input[credential.key];
        if (each !== undefined && each !== "") values[credential.key] = String(each);
      }
      if (parsed.$dryRun !== true && credentials.some((each) => asked.has(each.key))) {
        yield* offerConnection(saver, value, input);
      }
      const ref = { source: value, name: RUN_CONNECTION };
      answers[field.key] = formatRef(ref);
      held = vaultWith(ref, Redacted.make(values));
    }
    return held;
  });

// 2c. A database by its address (an action's `byAddress` in the overlay)

/** The address flags of an action marked `byAddress`. The token is `Redacted` from here to the request it's sent on. */
const addressFlags = {
  $url: Flag.String("url").pipe(
    Flag.withDescription(
      "The database's URL, instead of its id. Default: BUNNY_DATABASE_URL in .env, with no id given",
    ),
    Flag.optional,
  ),
  $token: Flag.Redacted("token").pipe(
    Flag.withDescription("A token for it. Default: the one in .env for that URL, else one made for this run"),
    Flag.optional,
  ),
};

/** An address and its token need no API, so no key: this one stands in, ahead of the profiles, and opens nothing. */
const NO_KEY = { apiKey: "", source: "nowhere (the database's URL and token are enough)" };

/**
 * Where an action marked `byAddress` finds its database: `--url` and
 * `--token`, then `.env` when no id is given (`withDatabaseEnv` has the
 * rules). `given` goes to the adapters as `RunDatabase`; `id` is set when the
 * address says which database it is: its id, or with a token too, its host,
 * since then nothing asks the API.
 */
const targetByAddress = (parsed: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const typed = Option.getOrUndefined(parsed.$id as Option.Option<number | string>);
    const { envFile, url, token }: DatabaseGiven = yield* withDatabaseEnv({
      database: typed === undefined ? undefined : String(typed),
      url: Option.getOrUndefined(parsed.$url as Option.Option<string>),
      token: Option.getOrUndefined(parsed.$token as Option.Option<Redacted.Redacted<string>>),
    });
    if (envFile !== undefined && url !== undefined) yield* say(`Using ${hostOf(url)} (${envFile})`);
    const complete = url !== undefined && token !== undefined;
    const id =
      typed !== undefined || url === undefined ? undefined : complete ? hostOf(url) : yield* live(databaseAt(url));
    return { given: { url, token }, id, fallback: complete ? NO_KEY : undefined };
  });

// 5. Encode. The value came out of the same Schema, so encoding can't fail; if it does, that's a bug.
const encode = (schema: Schema.Top, value: unknown) =>
  Schema.encodeUnknownEffect(schema as Schema.Codec<unknown, unknown, never, never>)(value).pipe(Effect.orDie);

// 6. Present: the action's local side effect, after the document is printed.

/** Offer to save the action's variables to .env: `--save-env` does, `--no-save-env` doesn't, no flag asks. */
const offerEnv = (action: Action, document: unknown, flag: Option.Option<boolean>) =>
  Effect.gen(function* () {
    const secrets = new Set(action.secrets ?? []);
    const found = Object.entries(action.env ?? {}).flatMap(([name, path]) => {
      const value = at(document, path);
      return value === undefined || value === null || value === "" ? [] : [{ name, path, value: String(value) }];
    });
    const values = found.map(({ name, value }) => [name, value] as const);
    if (values.length === 0 || Option.contains(flag, false)) return;
    const prompting = yield* canPrompt;
    if (Option.isNone(flag)) {
      if (!prompting) return;
      const wanted = yield* Prompt.run(
        Prompt.Confirm({ message: "Save the connection details to .env?", initial: true }),
      );
      if (!wanted) return;
    }
    const clashing = yield* existingKeys(values.map(([name]) => name));
    if (clashing.length > 0 && prompting && Option.isNone(flag)) {
      const overwrite = yield* Prompt.run(
        Prompt.Confirm({ message: `.env already sets ${clashing.join(", ")}. Overwrite?`, initial: false }),
      );
      if (!overwrite) return;
    }
    const written = yield* writeEnv(values, { secret: found.some(({ path }) => secrets.has(path)) });
    yield* say(`Saved ${values.map(([name]) => name).join(", ")} to ${written.path}`);
    if (written.previousMode !== undefined) {
      yield* say(
        `${written.path} holds a secret, so it's now readable by you only (mode 600, was ${written.previousMode.toString(8)})`,
      );
    }
  });

/** What `offerEnv` would do, for `--dry-run`: nothing is written. */
const plannedEnv = (action: Action, flag: Option.Option<boolean>): ReadonlyArray<string> => {
  const names = Object.keys(action.env ?? {});
  if (names.length === 0 || Option.contains(flag, false)) return [];

  return [`${Option.isSome(flag) ? "would write" : "would offer to save"} ${names.join(", ")} to .env`];
};

/**
 * A dry run's plan: JSON as a document, text as a numbered list of requests.
 * `document` leads the JSON (`deploy` puts its own plan there).
 */
export const printPlan = (
  writes: ReadonlyArray<PlannedWrite>,
  local: ReadonlyArray<string>,
  files: ReadonlyArray<string> = [],
  document: Readonly<Record<string, unknown>> = { dryRun: true },
) =>
  Effect.gen(function* () {
    if ((yield* outputMode) === "json") {
      return yield* printResult({
        ...document,
        writes,
        ...(files.length > 0 ? { files } : {}),
        ...(local.length > 0 ? { local } : {}),
      });
    }
    const lines = [
      writes.length === 0
        ? "Dry run: nothing would change."
        : `Dry run: nothing was changed. It would send ${writes.length === 1 ? "1 request" : `${writes.length} requests`}:`,
      ...writes.flatMap((write) => [
        `  ${write.step}. ${write.method} ${write.url}`,
        ...(write.body !== undefined ? [`     ${JSON.stringify(write.body)}`] : []),
      ]),
      ...files.map((line) => `It ${line}.`),
      ...local.map((line) => `Then it ${line}.`),
    ];

    return yield* Console.log(lines.join("\n"));
  });

// A session (`db shell` at a terminal)

/**
 * A result: its `text` as it is, or the document. One laid out by a flag
 * (`textBy`) prints as text wherever it goes.
 */
const printOutcome = (action: Action, document: unknown, laidOut: boolean) =>
  Effect.gen(function* () {
    const mode = yield* outputMode;
    // A whole answer in one string (a config file, a zone file) prints alone and verbatim as text.
    const whole =
      action.text && mode !== "json"
        ? typeof document === "string"
          ? document
          : at(document, action.text)
        : undefined;
    if (typeof whole === "string") return yield* printVerbatim(whole.replace(/\n$/, ""));
    // An action that streamed its output as it came (`apps console -- cmd`) prints no text document after it.
    if (!action.streams || mode === "json") yield* printResult(printable(action, document), action.tables);
  }).pipe((effect) => (laidOut ? asText(effect) : effect));

const isLaidOut = (action: Action, answers: Readonly<Record<string, unknown>>) =>
  action.textBy !== undefined && answers[action.textBy] !== undefined;

/**
 * Ask for the session's field again and again, running the action on each
 * entry and showing its result or failure, until the person quits
 * (session.ts). One run of the ports for all of it, so what they hold (a
 * database token) lasts. A failed entry doesn't end it, or the exit code.
 */
const runSession = (
  object: BusinessObject,
  action: Action,
  id: unknown,
  start: {
    readonly answers: Readonly<Record<string, unknown>>;
    readonly known: boolean;
    readonly savedDir: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const session = action.session as NonNullable<Action["session"]>;
    yield* say(`${object.singular} ${String(id)}. ${session.hint ?? ""}`.trim());
    yield* runEntries(action, session, {
      answers: start.answers,
      id: start.known ? String(id) : undefined,
      savedDir: start.savedDir,
      run: (answers) =>
        Effect.gen(function* () {
          const input = yield* decodeInput(action, answers);
          const document = yield* encode(action.output, yield* action.run(id, input));
          yield* printOutcome(action, document, isLaidOut(action, answers));
          return true;
        }).pipe(Effect.catch((failure) => Effect.as(printFailure(failure), false))),
      fail: printFailure,
    });
    (yield* ExitCode).set(0);
  }).pipe((effect) => Effect.flatMap(outputFlag, (flag) => (Option.isSome(flag) ? effect : asText(effect))));

/**
 * A session's field given as an argument (its `argument`): after the id, or
 * in its place, when what's there reads as an entry (`db shell "SELECT 1"`).
 */
const withEntry = (action: Action, parsed: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const session = action.session;
    if (!session?.argument) return parsed;
    const key = `field:${session.field}`;
    const id = parsed.$id as Option.Option<number | string>;
    const flag = parsed[key] as Option.Option<unknown>;
    let argument = parsed.$entry as Option.Option<string>;
    let shifted = parsed;
    if (Option.isNone(argument) && Option.isSome(id) && looksLikeEntry(session, String(id.value))) {
      argument = Option.some(String(id.value));
      shifted = { ...parsed, $id: Option.none() };
    }
    if (Option.isNone(argument)) return parsed;
    if (Option.isSome(flag)) {
      return yield* new CommandInputError({
        message: `Give the ${session.argument} once: as an argument, or with --${session.field}`,
      });
    }
    return { ...shifted, [key]: argument };
  });

// Making what the id names

/** Run the generated command that makes one (`offers`), asking its questions, and answer with the new one's id. */
const makeOne = (object: BusinessObject, id: string) =>
  Effect.gen(function* () {
    const command = findCommand(id);
    if (!command) return yield* new CommandInputError({ message: `No command "${id}". Run the generator.` });
    const body: Record<string, unknown> = {};
    for (const ask of command.prompts?.ask ?? []) {
      const field = command.body?.fields.find((each) => each.name === ask.name);
      if (!field) continue;
      const answer = yield* Prompt.run(yield* fallbackPrompt(command, field, ask));
      if (answer !== "") body[field.name] = answer;
    }
    const made = yield* withApi(execute(command, { params: {}, body }));
    const lookup = lookupBrand(object.id.brand)?.lookup;
    const key = at(made, lookup?.value ?? "Id");
    if (typeof key !== "number" && typeof key !== "string") {
      return yield* new CommandInputError({ message: `The API didn't say which ${object.singular} it made` });
    }
    yield* say(`Created ${object.singular} ${String(at(made, lookup?.name ?? "Name") ?? "")} (${key})`);
    return key;
  });

// The command

/** `NY,LA` as a list; `A=1,B=2` as a map. */
const splitList = (text: string) =>
  text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
const splitMap = (text: string) =>
  Object.fromEntries(
    splitList(text).map((pair) => {
      const at = pair.indexOf("=");
      return at < 0 ? [pair, ""] : [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );

const fieldFlag = (field: Field): Flag.Flag<Option.Option<unknown>> => {
  const base: Flag.Flag<unknown> =
    field.type === "boolean"
      ? Flag.Boolean(field.flag)
      : field.type === "integer"
        ? Flag.Int(field.flag)
        : field.type === "number"
          ? Flag.Finite(field.flag)
          : field.type === "choice"
            ? (Flag.Literals(field.flag, (field.values ?? []) as ReadonlyArray<string>) as Flag.Flag<unknown>)
            : field.type === "list"
              ? Flag.String(field.flag).pipe(Flag.map(splitList))
              : field.type === "map"
                ? Flag.String(field.flag).pipe(Flag.map(splitMap))
                : Flag.String(field.flag);
  const described =
    field.type === "boolean"
      ? `${field.description} (--no-${field.flag} to say no)`
      : field.type === "list"
        ? `${field.description} (comma separated)`
        : field.type === "map"
          ? `${field.description} (NAME=value, comma separated)`
          : field.description;
  const description = field.env
    ? `${described}. Default: ${field.env.map((name) => `$${name}`).join(" or ")}`
    : described;

  const flag = base.pipe(Flag.withDescription(description));
  return (field.short ? Flag.withAlias(flag, field.short) : flag).pipe(Flag.optional);
};

const idArgument = (object: BusinessObject): Argument.Argument<number | string> => {
  // An id that takes a name is text: the name is looked up before decoding.
  const named = lookupBrand(object.id.brand) !== undefined;
  const typed = (
    object.id.type === "string" || named ? Argument.String(object.id.name) : Argument.Int(object.id.name)
  ) as Argument.Argument<number | string>;
  const argument = typed.pipe(
    Argument.withDescription(describeLookup(object.id.brand) ?? `The ${object.singular}'s id`),
  );
  const choose = object.choose;
  if (!choose) return argument;

  return argument.pipe(
    Argument.withFallbackPrompt(
      Effect.gen(function* () {
        const choices = yield* live(choose).pipe(Effect.orElseSucceed((): ReadonlyArray<Choice> => []));
        if (choices.length === 0) return yield* typedId(object);

        return select(`Which ${object.singular}?`, choices) as Prompt.Prompt<number | string>;
      }),
    ),
  );
};

export const actionCommand = (object: BusinessObject, action: Action) => {
  const config: Record<string, Flag.Flag<unknown> | Argument.Argument<unknown>> = {};
  // Local ids (a link file, or an id flag beside a positional field) and local fields: object-local.ts.
  if (action.target === "one") {
    config.$id = (
      idIsLocal(object, action) ? idInput(object, action) : idArgument(object)
    ) as Argument.Argument<unknown>;
  }
  if (action.byAddress) Object.assign(config, addressFlags);
  if (action.session?.argument) {
    config.$entry = Argument.String(action.session.argument).pipe(
      Argument.withDescription(`The same as --${action.session.field}. The id before it can be left out`),
      Argument.optional,
    ) as Argument.Argument<unknown>;
  }
  if (action.session?.saved) {
    const { folder } = action.session.saved;
    config.$savedDir = Flag.String(`${folder}-dir`).pipe(
      Flag.withDescription(`Where the shell's saved ${folder} are. Default: ~/.config/bunny/${folder}/<id>`),
      Flag.optional,
    ) as Flag.Flag<unknown>;
  }
  for (const field of action.fields) {
    // No flag takes records (an app's containers): only bunny.jsonc fills them in (`fromLink`).
    if (field.type === "records") continue;
    config[`field:${field.key}`] = (field.positional ? fieldArgument(field) : fieldFlag(field)) as Flag.Flag<unknown>;
    // A connection's credentials, for a run given a bare source instead of a saved connection's name.
    for (const credential of connectionSaver(object, field)?.credentials ?? []) {
      if (action.fields.some((each) => each.flag === credential.flag)) continue;
      config[credentialKey(credential)] = fieldFlag({
        ...credential,
        description: `${credential.description}. With --${field.flag} <source> only: for this run, never saved`,
      }) as Flag.Flag<unknown>;
    }
  }
  if (action.link && object.section) config.$link = linkFlag(object) as Flag.Flag<unknown>;
  if (action.env) {
    config.$saveEnv = Flag.Boolean("save-env").pipe(
      Flag.withDescription(`Save ${Object.keys(action.env).join(", ")} to .env (--no-save-env to skip)`),
      Flag.optional,
    ) as Flag.Flag<unknown>;
  }
  if (!action.readOnly) {
    config.$dryRun = Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the changes it would make, without making them. Reads still reach the API."),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  }
  if (action.destructive) {
    config.$force = Flag.Boolean("force").pipe(
      Flag.withDescription("Don't ask for confirmation. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  } else if (action.confirms) {
    config.$force = Flag.Boolean("force").pipe(
      Flag.withDescription("Go ahead without asking. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ) as Flag.Flag<unknown>;
  }

  return Command.make(action.name, config, (typed: Record<string, unknown>) => {
    const laidOut =
      action.textBy !== undefined && Option.isSome(typed[`field:${action.textBy}`] as Option.Option<unknown>);
    const run = Effect.gen(function* () {
      const parsed = yield* withEntry(action, typed);
      // Before the id's picker, which can make one: a run nobody can confirm sends nothing.
      if (action.confirms && parsed.$dryRun !== true) {
        yield* gateable(`bunny ${[...object.path, action.name].join(" ")}`, parsed.$force === true);
      }
      const given: Record<string, unknown> = {};
      for (const field of action.fields) {
        const value = parsed[`field:${field.key}`] as Option.Option<unknown> | undefined;
        if (value && Option.isSome(value)) given[field.key] = value.value;
      }
      // 1–2
      const local = idIsLocal(object, action);
      const address = action.byAddress ? yield* targetByAddress(parsed) : undefined;
      const target =
        action.target !== "one"
          ? undefined
          : address?.id !== undefined
            ? { id: address.id }
            : local
              ? yield* resolveId(
                  object,
                  parsed.$id as Option.Option<number | string>,
                  live,
                  action.offers && parsed.$dryRun !== true ? makeOne(object, action.offers) : undefined,
                )
              : { id: parsed.$id as number | string };
      const rawId = target?.id;
      const link = target?.link ?? (action.target === "none" ? yield* soleLink(object, action) : undefined);
      const answers = yield* fromLink(object, action, link, yield* gather(object, action, given));
      // A session's field left out: what's piped in, or, at a terminal, a session (resolved below, once the id is).
      const session = action.session && answers[action.session.field] === undefined ? action.session : undefined;
      const stdin = yield* Stdin;
      if (session && !stdin.isTerminal) {
        const piped = yield* stdin.readAll;
        if (piped.trim() !== "") answers[session.field] = piped;
      }
      const entry = action.session ? answers[action.session.field] : undefined;
      if (action.session && typeof entry === "string") {
        yield* refuseSessionOnly(action, action.session, entry, parsed.$dryRun === true);
      }
      const held = yield* connectionForRun(object, action, answers, parsed);
      const withHeld = <A, E, R>(effect: Effect.Effect<A, E, R>) => (held ? Effect.provide(effect, held) : effect);
      const atAddress = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        address ? Effect.provideService(effect, RunDatabase, address.given) : effect;
      const input = yield* decodeInput(action, yield* readLocalFields(action, answers));
      if (action.destructive && parsed.$dryRun !== true) {
        yield* gateable(`bunny ${[...object.path, action.name].join(" ")}`, parsed.$force === true);
      }
      // An id given (not one bunny.jsonc links) may be a name: looked up, a read, so a dry run does it too.
      const byHand = !local || (Option.isOption(parsed.$id) && Option.isSome(parsed.$id));
      const id =
        rawId === undefined
          ? undefined
          : yield* decodeId(
              object,
              byHand ? yield* nameToId(object.id.brand, rawId) : (idOf(object.id.brand, rawId) as number | string),
            );
      // 3
      if (parsed.$dryRun === true) {
        const plan = makePlan();
        const files = makeFilesPlan();
        const machine = makeLocalPlan();
        const planned = yield* atAddress(
          withPlan(withHeld(action.run(id, input)), plan, files, machine, address?.fallback),
        );
        const local = [
          ...machine.steps,
          ...plannedEnv(action, (parsed.$saveEnv as Option.Option<boolean> | undefined) ?? Option.none()),
          ...plannedLink(
            object,
            action,
            (parsed.$link as Option.Option<boolean> | undefined) ?? Option.none(),
            planned,
          ),
          ...(yield* plannedUnlink(object, action, id)),
        ];

        return yield* printPlan(describePlan(plan), local, describeFilesPlan(files));
      }
      if (session && stdin.isTerminal) {
        return yield* atAddress(
          withApi(
            runSession(object, action, id, {
              answers,
              known: address?.fallback === undefined || Option.isSome(parsed.$id as Option.Option<unknown>),
              savedDir: Option.getOrUndefined((parsed.$savedDir ?? Option.none()) as Option.Option<string>),
            }),
            address?.fallback,
          ),
        );
      }
      if (action.destructive) {
        if (action.warning && parsed.$force !== true) yield* say(action.warning);
        yield* gate(
          `bunny ${[...object.path, action.name].join(" ")}`,
          action.warning
            ? "Continue?"
            : `${action.summary} for ${object.singular} ${String(id)}? This can't be undone.`,
          parsed.$force === true,
        );
      }
      // 4–5
      const run = atAddress(withApi(withHeld(action.run(id, input)), address?.fallback));
      const result = yield* action.confirms
        ? Effect.provideService(run, Approval, yield* approval(parsed.$force === true))
        : run;
      const document = yield* encode(action.output, result);
      // 6
      yield* writeLocalFiles(action, result);
      yield* printOutcome(action, document, laidOut);
      // An action whose result carries an exit code (a command run elsewhere) exits with it.
      if (action.exitCode !== undefined) {
        const code = (document as Record<string, unknown> | undefined)?.[action.exitCode];
        if (typeof code === "number" && code !== 0) (yield* ExitCode).set(code);
      }
      if (action.env) yield* offerEnv(action, document, parsed.$saveEnv as Option.Option<boolean>);
      if (action.link) yield* writeLink(object, action, document, parsed.$link as Option.Option<boolean>);
      if (action.unlink) yield* removeLink(object, action, id);
    });
    if (!laidOut) return handled(run);
    // The layout asked for is the output, piped or not, so a failure goes to stderr rather than into it.
    return Effect.flatMap(outputFlag, (output) =>
      Option.contains(output, "json")
        ? handled(
            Effect.fail(
              new CommandInputError({
                message: `--output json is the whole result as JSON, so it takes no --${action.fields.find((field) => field.key === action.textBy)?.flag}`,
                hint: "Pass one of the two.",
              }),
            ),
          )
        : asText(handled(run)),
    );
  }).pipe(Command.withDescription(action.summary));
};
