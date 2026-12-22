/**
 * What a business object gives the interfaces. The CLI and the MCP server
 * mount every business object from this alone: one command and one tool per
 * action (`bunny scripts status <id>`, `bunny_scripts_status`). A new
 * business object needs no interface code.
 *
 * This is the runtime form: the IR declares each object as data, and
 * `from-ir.ts` builds this from it with the handlers the domain registers.
 *
 * Codecs and serialization are separate steps:
 *
 * 1. Wire to resource values: the generated client's Schemas.
 * 2. Input to typed values: each action's input Schema, generated from its
 *    fields, defaults and rules in the IR (`generated/inputs.ts`).
 * 3. Resource values to the business object: the object's own mapping,
 *    checked against its Schema (types, brands, invariants).
 * 4. Business object to a document: `Schema.encode` with the action's output
 *    Schema. Options become null, dates become ISO strings.
 * 5. Document to text or JSON: the interface. Nothing here knows about it.
 */
import type { Account, AccountUnknown, Api, ApiError, Files, Registry, RegistryFailed } from "@bunny.net/catalogue";
import type * as Ir from "@bunny.net/ir";
import type { Capability } from "@bunny.net/ir";
import type { Effect, Schema } from "effect";
import type { Incomplete, InvalidObject, ObjectNotFound } from "./errors.ts";
import type {
  BrowserFailed,
  GitFailed,
  LocalFileFailed,
  LocalPorts,
  ProbeFailed,
  ProcessFailed,
  RemoteFailed,
  SqlFailed,
  StudioFailed,
  TerminalFailed,
  VaultFailed,
  WebFailed,
  WorkspaceFailed,
} from "./ports/index.ts";
import type { WaitTimedOut } from "./wait.ts";

export { LocalDirectory, LocalFileRef, LocalFiles } from "./input.ts";

/** What a use case fails with: the API's failures, the object's, and the local ports'. */
export type DomainFailure =
  | ApiError
  | ObjectNotFound
  | InvalidObject
  | Incomplete
  | ProcessFailed
  | BrowserFailed
  | ProbeFailed
  | GitFailed
  | WorkspaceFailed
  | SqlFailed
  | StudioFailed
  | TerminalFailed
  | RemoteFailed
  | VaultFailed
  | RegistryFailed
  | AccountUnknown
  | WebFailed
  | LocalFileFailed
  | WaitTimedOut;

/**
 * The ports to bunny.net: the account API, the files of a storage zone, the
 * container registry, and who the key belongs to. Every interface provides them.
 */
export type RemotePorts = Api | Files | Registry | Account;

/**
 * Every port a use case may reach: bunny.net's, and this machine's
 * (`kernel/ports`). An action reaches a local one only if its `needs` in the
 * IR say so (its handler doesn't compile otherwise), and an interface mounts
 * it only if it offers them, providing the rest as unavailable.
 */
export type Ports = RemotePorts | LocalPorts;

/** A choice a person can pick from: an id from a listing, a region code. */
export interface Choice {
  readonly title: string;
  readonly value: string | number;
}

/** Where a field's choices come from when it's asked for: fixed, or read through the API. */
export type Choices = ReadonlyArray<Choice> | Effect.Effect<ReadonlyArray<Choice>, DomainFailure, Ports>;

/** One input an action takes. The CLI makes it a flag, MCP a property. */
export interface Field {
  /** Input key and MCP property: `pullZone`. */
  readonly key: string;
  /** CLI flag: `pull-zone`. */
  readonly flag: string;
  readonly description: string;
  /** `list`: strings, comma separated on the command line. `map`: names to strings. */
  readonly type: "boolean" | "string" | "integer" | "number" | "choice" | "list" | "map" | "records";
  /** For `records`: each entry's keys. No flag takes one; bunny.jsonc fills it in. */
  readonly fields?: ReadonlyArray<Ir.RecordField>;
  /** What its value decodes with: the field's own part of the action's input Schema. */
  readonly schema: Schema.Top;
  /** For `choice`: the allowed values. */
  readonly values?: ReadonlyArray<string>;
  readonly required?: boolean;
  /** For `string`: a pattern the whole value must match, and what to say when it doesn't. */
  readonly pattern?: { readonly regex: string; readonly message: string };
  /** A local path the interface reads first, into `LocalFiles` or a `LocalDirectory` (a `ranges` file: only stat'ed, into a `LocalFileRef`). See the IR's `ObjectField.local`. */
  readonly local?: "file" | "directory" | "ranges";
  /** A positional argument rather than a flag. */
  readonly positional?: boolean;
  /** The flag's one-letter form. */
  readonly short?: string;
  /** Left out, the linked bunny.jsonc entry's value for this key. See the IR's `ObjectField.fromLink`. */
  readonly fromLink?: string;
  /** Environment variables the CLI reads, in order, when it isn't given (a credential for another service). */
  readonly env?: ReadonlyArray<string>;
  /** A credential: asked for without echoing, never printed or saved. */
  readonly secret?: boolean;
  /**
   * It names a connection saved in the vault (`source:name`), which the object's action `savedBy` saves.
   * See the IR's `ObjectField.connection`.
   */
  readonly connection?: { readonly savedBy: string };
  /**
   * Ask for it in a terminal when it's missing. Without a terminal nothing is
   * asked: a missing required field fails, a missing optional one is absent.
   */
  readonly ask?: {
    readonly message: string;
    /** Only ask when this holds for the answers so far (a domain only once a pull zone is wanted). */
    readonly when?: (input: Readonly<Record<string, unknown>>) => boolean;
    /** Fixed, read through the API, or worked out from the answers so far (regions for the tier picked). */
    readonly choices?: Choices | ((input: Readonly<Record<string, unknown>>) => Choices);
    /** For booleans: the default answer. */
    readonly initial?: boolean;
  };
}

/** Something you can do with a business object. */
export interface Action {
  /** `status`, `enable`, `create`. */
  readonly name: string;
  readonly summary: string;
  /** Takes the object's id (`status <id>`), or not (`create`). */
  readonly target: "one" | "none";
  readonly fields: ReadonlyArray<Field>;
  /**
   * Decodes what an interface gathered into what the handler takes: each
   * field's type, defaults filled in, then the rules across fields
   * (`--domain needs a pull zone`). Generated from the IR.
   */
  readonly input: Schema.Top;
  readonly readOnly: boolean;
  readonly destructive?: boolean;
  /** With `destructive`: what a person agrees to, shown before asking. See the IR's `ObjectAction.warning`. */
  readonly warning?: string;
  /** Encodes the result into the document an interface shows. */
  readonly output: Schema.Top;
  /**
   * Runs the use case. Takes what the object's `id` Schema and the action's
   * `input` Schema decoded, never raw input: the handler behind it is typed
   * by the same generated Schemas.
   */
  readonly run: (id: unknown, input: unknown) => Effect.Effect<unknown, DomainFailure, Ports>;
  /** Document fields agents don't see (passwords). Dotted paths. */
  readonly secrets?: ReadonlyArray<string>;
  /** Document fields never printed, only saved to `.env` (also in `secrets`). Dotted paths. */
  readonly unprinted?: ReadonlyArray<string>;
  /** Variables an interface may offer to save to `.env`: name → dotted path in the document. */
  readonly env?: Readonly<Record<string, string>>;
  /** The interface may link the project to the result: an entry in the object's bunny.jsonc section. */
  readonly link?: boolean;
  /** With `link`: the document field naming the project directory whose bunny.jsonc gets the entry. */
  readonly linkIn?: string;
  /** It removes the object it acts on: the interface drops the project's bunny.jsonc link to it afterwards. */
  readonly unlink?: boolean;
  /** It asks before changing anything, through the `Approval` port. See the IR's `ObjectAction.confirms`. */
  readonly confirms?: boolean;
  /** A generated command that makes what its id names, offered in the id's picker. See the IR's `ObjectAction.offers`. */
  readonly offers?: string;
  /**
   * A dotted path to `[{ path, bytes }]` in the result: files the interface
   * writes on this machine (`storage files download`), then leaves out of
   * the document it prints. An interface that can't write files doesn't offer it.
   */
  readonly writes?: string;
  /**
   * What it needs from the machine it runs on (the IR's `needs`): an
   * interface mounts it only if it offers every one. Empty: anywhere.
   */
  readonly needs: ReadonlyArray<Capability>;
  /** Asked again and again at a terminal: a shell. See the IR's `ObjectAction.session`. */
  readonly session?: NonNullable<Ir.ObjectAction["session"]>;
  /** A dotted path to the number in the result the interface exits with. See the IR's `ObjectAction.exitCode`. */
  readonly exitCode?: string;
  /** Its database can be given by address: `--url`, `--token` or `.env`. See the IR's `ObjectAction.byAddress`. */
  readonly byAddress?: boolean;
  /** It shows its own output while it runs, so a terminal gets no document after. See the IR's `ObjectAction.streams`. */
  readonly streams?: boolean;
  /** A dotted path to the string text output prints verbatim. See the IR's `ObjectAction.text`. */
  readonly text?: string;
  /** The field choosing how `text` is laid out. See the IR's `ObjectAction.textBy`. */
  readonly textBy?: string;
  /** Lists in the result text output shows as tables of their own. See the IR's `ObjectAction.tables`. */
  readonly tables?: ReadonlyArray<string>;
}

/** Whether an interface that offers `offered` can mount the action. */
export const offers = (offered: ReadonlySet<Capability>, action: Pick<Action, "needs">) =>
  action.needs.every((need) => offered.has(need));

export interface BusinessObject {
  /** Where it lives in the command tree: `["scripts"]`, `["stream", "libraries", "security", "tokens"]`. */
  readonly path: ReadonlyArray<string>;
  /** One of them, for messages: `Edge Script`. */
  readonly singular: string;
  readonly description: string;
  /**
   * The id an action with target `one` takes. `name` is the argument's name:
   * `id`, `library`. `type`: a whole number (`42`) or a string (`db_01…`).
   */
  readonly id: {
    readonly name: string;
    readonly schema: Schema.Top;
    readonly type: "integer" | "string";
    /**
     * The id brand by name (`PullZoneId`), when it's one. A brand with a
     * lookup takes a name too: an interface swaps it for the id before
     * decoding (`@bunny.net/catalogue`'s `resolveName`).
     */
    readonly brand?: string;
  };
  /** Ids to pick from when the id is left out in a terminal. */
  readonly choose?: Effect.Effect<ReadonlyArray<Choice>, DomainFailure, Ports>;
  readonly actions: ReadonlyArray<Action>;
  /**
   * Generated commands this object's actions stand in for, by action name:
   * `{ create: "storage.zones.create" }`. Without an entry, a generated
   * command of the same name wins and the action isn't mounted.
   */
  readonly replaces?: Readonly<Record<string, string>>;
  /** The bunny.jsonc section a project links these through. See the IR's `BusinessObject.section`. */
  readonly section?: string;
  /** A settings group (the overlay's `settings`), run by the shared `settings.*` handlers. */
  readonly settings?: true;
}

/** Turn a listing into choices for `choose`. */
export const choicesFrom = (
  rows: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): ReadonlyArray<Choice> => rows.map((row) => ({ title: `${row.name} (${row.id})`, value: row.id }));
