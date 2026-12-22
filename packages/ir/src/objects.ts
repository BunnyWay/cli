/**
 * The IR's second layer, `objects`: business objects, what people reason
 * about across several resources. Actions, fields, questions, rules, env and
 * secrets are data; behaviour data can't express is a handler, named here and
 * registered in code (`@bunny.net/domain`). An object `bunny deploy` manages
 * says how in its `deploy` block, in terms of its own actions and document.
 */
import { Schema } from "effect";
import { ChoicesFrom, EnumMeta } from "./operations.ts";
import { Json, opt, Strings } from "./shared.ts";

const Value = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);

/** One test on the answers so far. A list of clauses holds when every clause does. */
export const Clause = Schema.Union([
  /** `set: true`: the field has a value. `set: false`: it doesn't. */
  Schema.Struct({ field: Schema.String, set: Schema.Boolean }),
  Schema.Struct({ field: Schema.String, equals: Value }),
  /** Also holds when the field has no value. */
  Schema.Struct({ field: Schema.String, notEquals: Value }),
]);
export type Clause = typeof Clause.Type;

/**
 * A rule the business object always holds, named (`storage.ssd-region`):
 * the message when every clause holds. The object's model checks it, and an
 * action that takes the same fields checks it on its input, so the rule is
 * stated once.
 */
export const Invariant = Schema.Struct({ when: Schema.Array(Clause), message: Schema.String });
export type Invariant = typeof Invariant.Type;

/**
 * A rule across an action's fields: the message when every clause holds, or
 * a named handler. `invariant` names the object invariant the clauses and
 * message are copied from (they're spelled out, so a reader needn't look it up).
 */
export const Rule = Schema.Union([
  Schema.Struct({ when: Schema.Array(Clause), message: Schema.String, invariant: opt(Schema.String) }),
  Schema.Struct({ handler: Schema.String }),
]);
export type Rule = typeof Rule.Type;

export const Choice = Schema.Struct({ title: Schema.String, value: Schema.Union([Schema.String, Schema.Number]) });
export type Choice = typeof Choice.Type;

/** Where a question's choices come from: fixed, read from a listing, or worked out by a named handler. */
export const Choices = Schema.Union([
  Schema.Struct({ fixed: Schema.Array(Choice) }),
  ChoicesFrom,
  /** `uses`: the answers the handler reads, so they're asked first. */
  Schema.Struct({ handler: Schema.String, uses: opt(Strings) }),
]);
export type Choices = typeof Choices.Type;

/**
 * What an action needs from the machine it runs on, beyond the bunny.net API
 * and a storage zone's files. Each is a port the domain reaches it through
 * (`@bunny.net/domain`'s `kernel/ports`), and an interface offers an action
 * only when it can provide every one it needs:
 *
 * - `local-files`: a field the interface reads from disk (`local`), or files
 *   it writes there (`writes`). Never written in the overlay: the generator
 *   adds it from the action's fields and `writes`.
 * - `process`: runs a program on this machine (a build, `git`, a database shell).
 * - `git`: reads the repository a directory is in: its root, HEAD, whether it's clean.
 * - `browser`: opens a URL for a person.
 * - `probe`: reads the status and headers a public URL answers with (not the
 *   bunny.net API): whether the edge serves a deploy yet.
 * - `workspace`: reads and changes files in the working directory while it
 *   runs (a template just cloned, the project's `.env`), where `local-files`
 *   is read once by the interface before anything runs.
 * - `sql`: runs SQL against a Bunny Database, over a short-lived token the
 *   interface makes for it (a shell, migrations). Not this machine, but the
 *   rows in a customer's database: an interface offers it only where a person
 *   chose to run it.
 * - `terminal`: a person's terminal, taken over by a session in a running
 *   container (a shell over the API's WebSocket), or a command typed into
 *   one; and the person picking a pod or a container there.
 * - `web`: sends requests to an HTTP API the catalogue doesn't cover: another
 *   video platform an import lists, Stream's resumable upload endpoint.
 * - `remote`: a shell and files in a sandbox, over SSH with the sandbox's
 *   own credential (never the account key), which the interface reads and
 *   keeps: a command run there, a shell, files listed and copied both ways.
 * - `vault`: connections to other services saved on this machine (a video
 *   platform's credentials, by `source:name`), in the OS keychain or a file
 *   only its owner reads. An action reaching it gets the values; nothing it
 *   returns, plans or prints holds them.
 * - `studio`: serves a web page over a Bunny Database on this machine, to a
 *   person's browser here, until they stop it.
 *
 * The CLI offers all of them. MCP offers `probe` and `web` only: a server,
 * often an Edge Script, has no disk, programs, repository or person of the
 * agent's, but it can reach the web; and an agent doesn't read or change a
 * database's rows through it. The one exception is `vault`, which the stdio
 * server (`bunny mcp`, on the person's own machine) offers when its host
 * passes it in: the connections are that person's, and a tool only ever
 * names one.
 */
export const Capability = Schema.Literals([
  "local-files",
  "process",
  "git",
  "browser",
  "probe",
  "workspace",
  "sql",
  "web",
  "terminal",
  "remote",
  "vault",
  "studio",
]);
export type Capability = typeof Capability.Type;

/** Every capability, in the order the IR lists an action's. */
export const CAPABILITIES: ReadonlyArray<Capability> = Capability.literals;

/**
 * What a server away from the person's machine can provide: an MCP server,
 * on stdio or an Edge Script. An action needing anything else isn't a tool.
 */
export const REMOTE_CAPABILITIES: ReadonlyArray<Capability> = ["probe", "web"];

/**
 * One key of a `records` field's entries (a container's `image`, `port`,
 * `env`): a value, never a record itself, so records don't nest.
 */
export const RecordField = Schema.Struct({
  key: Schema.String,
  description: Schema.String,
  type: Schema.Literals(["boolean", "string", "integer", "number", "list", "map"]),
  /** For `string`: a regular expression the whole value must match, and what to say when it doesn't. */
  pattern: opt(Schema.Struct({ regex: Schema.String, message: Schema.String })),
  /**
   * Needed to add an entry to the object (a container's `image`). An entry
   * the object has already can leave it out: what's there is kept. Not
   * checked by the input Schema, only by `bunny deploy` when it would add one.
   */
  toAdd: opt(Schema.Boolean),
  /** Set when the entry is added, never changed after (a container's `port`, which its endpoint holds). */
  once: opt(Schema.Boolean),
  /**
   * The object doesn't hold it, so `bunny deploy` never compares or sends it:
   * it's for another action (a container's `dockerfile`, for `apps deploy`).
   */
  local: opt(Schema.Boolean),
});
export type RecordField = typeof RecordField.Type;

export const ObjectField = Schema.Struct({
  /** Input key and MCP property: `pullZone`. */
  key: Schema.String,
  /** CLI flag: `pull-zone`. */
  flag: Schema.String,
  description: Schema.String,
  /**
   * `number`: any finite number (`1.5`). `list`: strings (`--replicas NY,LA`). `map`: names to
   * strings (a script's variables). `records`: names to entries of the keys
   * `fields` lists (an app's containers, by name), which no flag takes: only
   * bunny.jsonc (`bunny deploy`, or `fromLink`) fills one in.
   */
  type: Schema.Literals(["boolean", "string", "integer", "number", "choice", "list", "map", "records"]),
  /** For `records`: the keys each entry takes. */
  fields: opt(Schema.Array(RecordField)),
  /** For `choice`: the allowed values. */
  values: opt(Strings),
  required: opt(Schema.Boolean),
  /**
   * The value when none is given, applied when the input is decoded, so a
   * handler always gets one. Not what a question suggests (that's `ask.initial`).
   */
  default: opt(Value),
  /** For `string`: a regular expression the whole value must match, and what to say when it doesn't. */
  pattern: opt(Schema.Struct({ regex: Schema.String, message: Schema.String })),
  /**
   * The value is a local path the interface takes before anything else
   * runs: a `file` (read, for small ones like a script), or every file under
   * a `directory`. A file arrives as `[{ path, bytes }]`; a directory as
   * `{ path, files: [{ path, size }] }`, listed but not read (the action
   * reads each through `LocalFile` when its turn comes), `path` being the
   * directory as given, for the local ports to work in. The
   * action needs `local-files`, so an interface that can't read local files
   * (a remote MCP server) doesn't offer it. A `ranges` file isn't read at
   * all: it arrives as `{ path, name, size }`, and the action reads byte
   * ranges through the `LocalFile` port, so a multi-GB video costs one
   * chunk of memory, not its size.
   */
  local: opt(Schema.Literals(["file", "directory", "ranges"])),
  /**
   * Environment variables the CLI reads, in order, when the flag isn't given
   * (`VIMEO_ACCESS_TOKEN`): a credential for another service. MCP never reads
   * them: a server's environment isn't the caller's.
   */
  env: opt(Strings),
  /**
   * A credential: asked for without echoing it, and never printed, planned or
   * saved (not to `.env`, not to bunny.jsonc).
   */
  secret: opt(Schema.Boolean),
  /**
   * Taken as a positional argument rather than a flag, in the order the fields are declared (required
   * ones first). With one, an action's id is a flag (`--site`).
   */
  positional: opt(Schema.Boolean),
  /** Its flag's one-letter form: `m` for `-m`. */
  short: opt(Schema.String),
  /**
   * Left out, it's this key of the bunny.jsonc entry the project links (a
   * path, as `migrations: "db/migrations"` in a `databases` entry), so
   * bunny.jsonc takes the key in the object's section. An action without an
   * id takes it from the one entry the section links, if there's one.
   */
  fromLink: opt(Schema.String),
  /**
   * The value names a connection saved in the vault (`source:name`), which
   * the object's action `savedBy` saves from its credential fields (those
   * with `env` or `secret`). So the action itself takes no secret, and is a
   * tool where `vault` is offered. An interface with that action's fields
   * (the CLI) may also take a bare `source`, read its credentials from flags
   * or the environment like `savedBy` would, and hold them for this run
   * only. A consumer that ignores it just can't do that, so it was added
   * without a version bump.
   */
  connection: opt(Schema.Struct({ savedBy: Schema.String })),
  /** Ask for it in a terminal when it's missing. */
  ask: opt(
    Schema.Struct({
      message: Schema.String,
      /** Only ask when these hold for the answers so far. */
      when: opt(Schema.Array(Clause)),
      choices: opt(Choices),
      /** For booleans: the default answer. */
      initial: opt(Schema.Boolean),
    }),
  ),
});
export type ObjectField = typeof ObjectField.Type;

export const ObjectAction = Schema.Struct({
  /** `status`, `enable`, `create`. */
  name: Schema.String,
  summary: Schema.String,
  /** Takes the object's id (`status <id>`), or not (`create`). */
  target: Schema.Literals(["one", "none"]),
  readOnly: Schema.Boolean,
  destructive: opt(Schema.Boolean),
  /**
   * With `destructive`: what a person agrees to when it isn't destroying
   * something (`db studio` puts a token in a browser). Shown before the
   * question, in place of the "can't be undone" one.
   */
  warning: opt(Schema.String),
  fields: Schema.Array(ObjectField),
  /** Checked in order before anything is sent; the first that holds is the problem. */
  rules: Schema.Array(Rule),
  /** The use case that runs it, registered by name in `@bunny.net/domain`: `storage.create`. */
  handler: Schema.String,
  /** Data the handler takes, the same for every call: `{ body: { ResetToken: true } }`. */
  args: opt(Json),
  /** The Schema the result is encoded with, registered by name: `StorageZone`. */
  output: Schema.String,
  /** Document fields agents don't see (passwords). Dotted paths. */
  secrets: opt(Strings),
  /**
   * Document fields the interface never prints, only saves where `env` says
   * (a token minted to go straight into `.env`). Each is in `secrets` too, so
   * agents don't see it either. A consumer that ignores it prints the value,
   * as it would any secret, so it was added without a version bump.
   */
  unprinted: opt(Strings),
  /** Variables an interface may offer to save to `.env`: name → dotted path in the document. */
  env: opt(Schema.Record(Schema.String, Schema.String)),
  /** The interface may link the project to the result: an entry in the object's bunny.jsonc `section`. */
  link: opt(Schema.Boolean),
  /**
   * With `link`: the document field naming the project directory whose
   * bunny.jsonc gets the entry (a project the action just made), instead of
   * the working directory's.
   */
  linkIn: opt(Schema.String),
  /**
   * It removes the object it acts on (target `one`), so the interface drops
   * the project's link to it: every entry in the object's bunny.jsonc
   * `section` holding its id, once it has run. A consumer that ignores it
   * leaves a link to something gone, which the next command reports as not
   * found, so it was added without a version bump.
   */
  unlink: opt(Schema.Boolean),
  /**
   * It asks before it changes anything, once it knows what it would do
   * ("Import 1,204 videos into talks?"): the interface asks at a terminal
   * and takes `--force` to skip it. Without a terminal the CLI refuses to
   * run without it. A consumer that ignores it goes ahead, as MCP does, so
   * it was added without a version bump.
   */
  confirms: opt(Schema.Boolean),
  /**
   * With target `one`: a generated command that makes one
   * (`stream.libraries.create`), offered beside the existing ones when the
   * id is picked at a terminal. Its `prompts` are asked, and its answer's id
   * is used. A consumer that ignores it only offers the existing ones, so it
   * was added without a version bump.
   */
  offers: opt(Schema.String),
  /**
   * A dotted path in the document to files the interface writes to this
   * machine once the action has run: a list of `{ path, bytes }`, each path
   * relative to where it runs (or absolute). The document is shown without
   * the bytes. It implies `needs: ["local-files"]` (the generator adds it),
   * so an interface that can't write local files doesn't offer the action.
   */
  writes: opt(Schema.String),
  /**
   * What it needs from the machine it runs on (see `Capability`), in
   * `CAPABILITIES` order. Absent: nothing, so any interface can offer it.
   * Every action naming one handler needs the same, since the handler is
   * typed by it: a use case that reaches a port its action doesn't declare
   * doesn't compile.
   */
  needs: opt(Schema.Array(Capability)),
  /**
   * A dotted path to a whole number in the result the interface exits with
   * (a command run in a container exits with the command's code). A failure
   * still exits as failures do.
   */
  exitCode: opt(Schema.String),
  /**
   * The database it acts on can be given by its address instead of its id
   * (target `one`): the interface takes `--url` and `--token` for it, else
   * the project's `.env` (`BUNNY_DATABASE_URL`, `BUNNY_DATABASE_AUTH_TOKEN`)
   * when no id is given, and connects there. The handler never sees either:
   * its id is the database's, or the address's host when that's all that's
   * known. A consumer that ignores it takes ids only, so it was added
   * without a version bump.
   */
  byAddress: opt(Schema.Boolean),
  /**
   * It shows its own output on standard output while it runs (a remote
   * command's, a shell's), so a terminal gets no document after it; JSON
   * output still gets the document, with what was shown in it.
   */
  streams: opt(Schema.Boolean),
  /**
   * A dotted path to a string in the result that is the whole answer, such as
   * a config file or a zone file. Text output prints it alone and verbatim,
   * so `> rclone.conf` works; JSON output still gets the document.
   */
  text: opt(Schema.String),
  /**
   * With `text`: the field choosing how that text is laid out (`mode`), so
   * the text only renders the rest of the result. Given, the text is printed
   * even when piped (`--mode csv > rows.csv`), and `--output json` is
   * refused; JSON output leaves the text out. A consumer that ignores it
   * shows the document with its text, so it was added without a version bump.
   */
  textBy: opt(Schema.String),
  /**
   * Lists in the result a person reads row by row (`failed`, with why):
   * text output counts each beside the other fields, then shows it as a
   * table of its own. A consumer that ignores it shows them as any other
   * list, so it was added without a version bump.
   */
  tables: opt(Strings),
  /**
   * A session over one field (a SQL shell's statement). Given, the action
   * runs once. Left out with standard input piped in, the input is the
   * field. Left out at a terminal, the interface asks for it again and again,
   * running the action on each answer and showing each result, until the
   * person quits: lines are joined until one ends with `end`, unless the
   * first starts with `commands` (`.tables`); `quit` ends the session, as
   * Ctrl+D does. What `set`, `timing`, `history` and `saved` name are the
   * session's own commands: the interface answers them, keeps their state,
   * and refuses them outside one. A consumer that ignores those passes them
   * to the handler, which doesn't know them, so they were added without a
   * version bump; `confirm` belongs to an action only the CLI offers.
   */
  session: opt(
    Schema.Struct({
      field: Schema.String,
      /** Shown before each line: `sql> `. */
      prompt: Schema.String,
      /** What ends an entry of several lines: `;`. */
      end: opt(Schema.String),
      /** A line starting with this is a whole entry on its own: `.`. */
      commands: opt(Schema.String),
      /** Entries that end the session: `.quit`. */
      quit: opt(Strings),
      /** Said once when it starts: `Type .help for commands`. */
      hint: opt(Schema.String),
      /** The field can also be given as an argument with this name, after the id: `shell <id> "SELECT 1"`. */
      argument: opt(Schema.String),
      /** What the name of a file of entries ends with (`.sql`): an entry can be a path to one, and saved ones are. */
      files: opt(Schema.String),
      /**
       * Entries that change another field for the rest of the session: to
       * `value`, or to the word after the command (`.mode csv`).
       */
      set: opt(
        Schema.Array(
          Schema.Struct({ command: Schema.String, field: Schema.String, value: opt(Value), says: opt(Schema.String) }),
        ),
      ),
      /**
       * Commands asked about before they run; `{}` in the question is the
       * word after the command. With no word, `bare` is asked, else nothing
       * is, and the handler says what's missing. One that's `destructive`
       * runs in a session only.
       */
      confirm: opt(
        Schema.Array(
          Schema.Struct({
            command: Schema.String,
            question: Schema.String,
            bare: opt(Schema.String),
            destructive: opt(Schema.Boolean),
          }),
        ),
      ),
      /** The entry that shows, or stops showing, how long each one takes. */
      timing: opt(Schema.String),
      /** What was typed, kept between sessions in this file of the CLI's own config folder; `clear` forgets it. */
      history: opt(Schema.Struct({ file: Schema.String, clear: Schema.String })),
      /**
       * Entries saved by name, a file each, in this folder of the CLI's own
       * config folder, by the object's id (or where `--<folder>-dir` says).
       * `save` takes the last entry that ran and wasn't a command.
       */
      saved: opt(
        Schema.Struct({
          folder: Schema.String,
          save: Schema.String,
          run: Schema.String,
          list: Schema.String,
          remove: Schema.String,
        }),
      ),
    }),
  ),
});
export type ObjectAction = typeof ObjectAction.Type;

/** Where a settings option's current state is read: a field of `read`'s response, or one reached through a link. */
export const StateSource = Schema.Union([
  Schema.String,
  Schema.Struct({ via: Schema.String, command: Schema.String, field: Schema.String }),
]);
export type StateSource = typeof StateSource.Type;

/**
 * A setting that holds a value rather than on or off (a TTL, a list of
 * extensions, a log format): the body field it's sent as, and where its
 * state is read. Its type is its `set` action's field. An integer enum keeps
 * its wire values and names, so the state reads back as a name.
 */
export const SettingsValue = Schema.Struct({
  field: Schema.String,
  description: Schema.String,
  state: StateSource,
  enum: opt(EnumMeta),
});
export type SettingsValue = typeof SettingsValue.Type;

/**
 * A settings group's switches and values, which the `settings.*` handlers
 * read and change: `enable` / `disable` the switches, `set` the values.
 */
export const SettingsSpec = Schema.Struct({
  /** The command whose body carries the settings, and the one that reads them. */
  update: Schema.String,
  read: Schema.String,
  /** What's being turned on: "token authentication". */
  noun: Schema.String,
  /** Option → body field, description, and where its state is read. */
  options: Schema.Record(
    Schema.String,
    Schema.Struct({ field: Schema.String, description: Schema.String, state: StateSource }),
  ),
  /** What bare `enable` / `disable` touch. Empty: they need at least one option named. */
  defaults: Strings,
  /** Value → body field, description, and where its state is read. Changed by `set`. */
  values: opt(Schema.Record(Schema.String, SettingsValue)),
});
export type SettingsSpec = typeof SettingsSpec.Type;

/**
 * One key a `bunny.jsonc` section takes, and the action field it feeds. A
 * key whose `input` is a field of `create` but not of `update` can't change
 * once the object exists; required, allowed values and rules across keys
 * come from decoding the action's input, so none of them is restated here.
 */
export const DeployField = Schema.Struct({
  /** The key in bunny.jsonc, dotted for nesting: `region`, `regions.primary`, `origin.storage`. */
  key: Schema.String,
  /** The field of `create` and `update` it's sent as: `replicas`, `originStorage`. */
  input: Schema.String,
  /** Where the object's document has the current value, dotted: `replicas`, `origin.storageZone`. */
  at: Schema.String,
  /**
   * How a list changes. `replace` (the default): the list given is sent
   * whole. `grow`: entries can be added, never removed, and the list sent is
   * both together. `add`: only entries missing from the object are sent, and
   * entries it has besides are left alone.
   */
  merge: opt(Schema.Literals(["replace", "grow", "add"])),
  /** For a `map` whose document holds rows (`[{ name, value }]`): the row fields that are the key and the value. */
  entries: opt(Schema.Struct({ key: Schema.String, value: opt(Schema.String) })),
  /** The value names another entry in bunny.jsonc (`"assets"`), and this output of it is sent: `{ section: "storage", output: "id" }`. */
  link: opt(Schema.Struct({ section: Schema.String, output: Schema.String })),
  /** Keys sharing a `oneOf` (`origin.storage`, `origin.url`) are alternatives: bunny.jsonc takes exactly one under it. */
  oneOf: opt(Schema.String),
  /** May point at objects made later (a variable holding a later pull zone's URL): entries waiting on one are sent at the end. */
  late: opt(Schema.Boolean),
  /** Write-only (a secret): compared by name, since the value can't be read back. */
  secret: opt(Schema.Boolean),
  /**
   * For a `records` field whose document holds rows (`[{ name, image, … }]`):
   * the row field that's an entry's name. Entries are compared by name, on
   * the keys bunny.jsonc gives; rows the object has besides are left alone,
   * except when bunny.jsonc also has an entry the object lacks: that reads as
   * a rename, so deploy stops rather than run both.
   */
  records: opt(Schema.Struct({ key: Schema.String })),
});
export type DeployField = typeof DeployField.Type;

/**
 * How `bunny deploy` manages this object from a `bunny.jsonc` section: read
 * what exists, compare it field by field, then run `create` or `update`.
 * Everything is the object's own: its read handler, its document, its actions.
 */
export const Deploy = Schema.Struct({
  /** The bunny.jsonc section: `storage`, `pullzones`. */
  section: Schema.String,
  /** Where the section comes in plans and in bunny.jsonc when links leave the order open: lower first. */
  order: Schema.Number,
  /** Handler that reads one by id, registered in `@bunny.net/domain` (`storage.status`). */
  read: Schema.String,
  /** The output Schema `read` is encoded with, and every `at` and output path is in: `StorageZone`. */
  document: Schema.String,
  /** The action that makes one (target `none`). */
  create: Schema.String,
  /** The action that changes one (target `one`). Without it, nothing can change. */
  update: opt(Schema.String),
  /** The field of `create` taking the name: `<project>-<key>`, with `-<environment>` in one. */
  name: Schema.String,
  fields: Schema.Array(DeployField),
  /** What other entries can reference as `${section.key.output}`: output → dotted document path. `id` and `name` are required. */
  outputs: Schema.Record(Schema.String, Schema.String),
  /** Outputs made on demand, only when referenced (a database token): output → handler taking the id. */
  generated: opt(Schema.Record(Schema.String, Schema.String)),
});
export type Deploy = typeof Deploy.Type;

export const BusinessObject = Schema.Struct({
  /** Where it lives in the command tree: `["scripts"]`, `["stream", "libraries", "security", "tokens"]`. */
  path: Strings,
  /** One of them, for messages: `Edge Script`. */
  singular: Schema.String,
  description: Schema.String,
  /** The id actions with target `one` take: the argument's name, its Schema by name, and where to pick one from. */
  id: Schema.Struct({ name: Schema.String, schema: Schema.String, choices: opt(Choices) }),
  actions: Schema.Array(ObjectAction),
  /** Generated commands this object's actions stand in for, by action name. */
  replaces: opt(Schema.Record(Schema.String, Schema.String)),
  /** Rules the object always holds, by name (`storage.ssd-region`). Actions check them with a rule that names one. */
  invariants: opt(Schema.Record(Schema.String, Invariant)),
  /** Present on objects built from the overlay's `settings` groups. */
  settings: opt(SettingsSpec),
  /**
   * The bunny.jsonc section a project links these through, like `git remote`:
   * an entry there with an `id` is the default for every action that takes
   * one, and actions with `link` write an entry. An object `bunny deploy`
   * manages uses its deploy section; another (a site) names one here, and
   * bunny.jsonc holds its entries' ids without deploying them. Two objects
   * taking the same id share a section (`scripts env` links through the
   * script's `scripts`).
   */
  section: opt(Schema.String),
  /** Set when `bunny deploy` manages it from bunny.jsonc. */
  deploy: opt(Deploy),
});
export type BusinessObject = typeof BusinessObject.Type;
