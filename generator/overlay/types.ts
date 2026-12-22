/**
 * The shape of the overlay: hand-curated naming on top of the OpenAPI specs.
 *
 * The spec says what an operation does; the overlay says what a human (or
 * an agent) types to run it. Every operation gets a command, and every
 * command is named here: one named only by its summary fails the generator
 * unless its product lists it in `unnamed`.
 *
 * Each product team owns one `ProductOverlay` (`generator/overlay/<product>.ts`),
 * and its long tables and templates as plain files in `content/<product>/`
 * (see `content.ts`); `index.ts` merges them and fails when two products
 * claim the same thing. Owned by the CLI team.
 */
import type { BusinessObject, ObjectAction, ObjectField, Rule, StateSource } from "@bunny.net/ir";

/**
 * APIs that take a key per resource instead of the account key. Stream
 * calls are authenticated with the video library's own API key: it's read
 * from `from` (with the account key, by the library id in `param`) and sent
 * instead, so the CLI and MCP still only need the account key. The key is
 * `Redacted` from the moment it's read, and `field` must be a secret field,
 * so it's withheld from output and `--verbose`.
 *
 * The generator checks `from` returns `field`, and that every operation of
 * the API (but the anonymous ones) has `param` to pick the key with.
 */
export interface ResourceKeyOverlay {
  readonly param: string;
  readonly from: string;
  readonly field: string;
  readonly description: string;
}

/**
 * Where an id brand's names are: the list command that finds one, and the
 * field that holds its name. `bunny dns records list example.com` lists DNS
 * zones (searching by the name, if the list can), takes the one whose
 * `Domain` is `example.com`, and sends its `Id`.
 *
 * The generator checks `from` is a read with no path parameters, that its
 * rows have `name` and the id (`value`, `Id` by default), and that it lists this brand's resource: a GET
 * at its path plus `/{id}` takes the brand (`/dnszone` and `/dnszone/{id}`).
 */
export interface IdLookupOverlay {
  /** The list command: `dns.zones.list`. */
  readonly from: string;
  /** The field holding the name: `Domain`. */
  readonly name: string;
  /** What one is called in messages, when the brand's words aren't right: `DNS zone`. */
  readonly noun?: string;
  /** The field holding the id, when it isn't `Id`: `id`. */
  readonly value?: string;
  /**
   * For a string id only: what an id looks like (`^db_`), so anything else
   * is a name and an id needs no read. Without it, every value is checked
   * against the list, an id it has winning over a name. A whole number is
   * always an id of an integer brand.
   */
  readonly idPattern?: string;
}

/**
 * Questions a command asks when a flag is missing and the terminal can
 * prompt. Flags always win, and without a terminal nothing is asked, so
 * scripts and agents see exactly the generated command.
 *
 * The prompt kind comes from the spec: enums become a select, booleans a
 * confirm, numbers a number input. `choices` fills a select from another
 * command's response instead, for ids and region codes.
 */
export interface PromptOverlay {
  /** Printed once, before the first question. */
  readonly intro?: string;
  readonly ask: ReadonlyArray<
    | string
    | {
        readonly field: string;
        readonly message?: string;
        readonly choices?: { readonly from: string; readonly value: string; readonly title: string };
      }
  >;
}

/** A switch in a settings group: a boolean field `enable` and `disable` turn on and off. */
export interface SettingsSwitch {
  /** Boolean field of the `update` body. */
  readonly field: string;
  readonly description: string;
  /** Where to read its state, when the `read` response doesn't have `field` itself. */
  readonly state?: StateSource;
}

/**
 * A value in a settings group: a field `set` changes. Its type comes from
 * the spec: an integer or a number, a string, an integer enum (a choice of
 * its names), or a list of strings (comma separated, sent whole).
 */
export interface SettingsValue {
  /** Field of the `update` body. */
  readonly field: string;
  readonly description: string;
  /** Where to read its state, when the `read` response doesn't have `field` itself. */
  readonly state?: StateSource;
}

/**
 * A group of related settings on one resource, as commands instead of flags
 * on a 150-flag `update`: `status`, `enable` / `disable` for its switches,
 * `set` for its values, and any fixed actions. The generator checks the
 * declaration against the spec and spells it out as a business object;
 * `@bunny.net/domain`'s `settings/` handlers run every group, so the
 * commands, the `[id]` argument with its picker, the MCP tools and the state
 * read back after each change need no code per group.
 */
export interface SettingsGroup {
  /** The command whose body carries the settings. */
  readonly update: string;
  /** The command that reads them back. */
  readonly read: string;
  /** What the group is about: "token authentication". */
  readonly noun: string;
  /**
   * Switch flag → boolean setting, for `enable` and `disable`. With one
   * switch they take no flags. A group without switches has no `enable`
   * or `disable`.
   */
  readonly options?: Readonly<Record<string, SettingsSwitch>>;
  /**
   * What bare `enable` / `disable` touch. Defaults to every switch. `[]`
   * makes them name at least one, for a group whose switches don't belong
   * on together (`--block-post` and `--block-root-path`).
   */
  readonly defaults?: ReadonlyArray<string>;
  /** Value flag → setting, for `set`, which takes any of them and needs one. */
  readonly values?: Readonly<Record<string, SettingsValue>>;
  /** More subcommands that send a fixed body: `rotate` sends `{ ResetToken: true }`. */
  readonly actions?: Readonly<
    Record<
      string,
      {
        readonly summary: string;
        readonly body: Readonly<Record<string, unknown>>;
        /** Marked destructive for agents (and MCP's destructiveHint). */
        readonly destructive?: boolean;
      }
    >
  >;
}

/**
 * Business objects, declared as data. The CLI and MCP mount each one
 * (a command and a tool per action), and other generators (the reference
 * docs) read them from the IR like everything else.
 *
 * Everything data can say is said here: fields, questions, when a question
 * is asked, fixed choices or a listing to pick from, rules across fields,
 * what an agent mustn't see, what `--save-env` offers, which generated
 * command an action stands in for. What it can't (a create that makes a
 * zone, then the pull zone serving it, and says what exists when a step
 * fails) is a handler: named here, registered in `@bunny.net/domain`, and
 * checked when the domain loads. The generator checks the rest against the
 * commands. Settings groups become business objects too.
 *
 * A rule the object always holds is an `invariant`, named and declared
 * once; an action checks it with `{ invariant: "<name>" }` (another
 * object's too: a site checks the storage zone's), and the generator spells
 * it out there. The domain's model checks the same entry.
 *
 * A field's `flag` and an action's `fields` may be left out (see
 * `FieldOverlay`, `ActionOverlay`): `resolveObject` fills them in.
 */
export type ObjectOverlay = Omit<BusinessObject, "actions" | "settings"> & {
  readonly actions: ReadonlyArray<ActionOverlay>;
};

/**
 * An action as the overlay writes it: `fields` left out is none, and
 * `rules` may name an invariant.
 */
export type ActionOverlay = Omit<ObjectAction, "rules" | "fields"> & {
  readonly fields?: ReadonlyArray<FieldOverlay>;
  readonly rules?: ReadonlyArray<RuleOverlay>;
};

/**
 * A field as the overlay writes it: `flag` left out is its key in kebab
 * case (`thumbnailTime` is `--thumbnail-time`), so it's written only when
 * the flag says something else (`--lang` for `language`).
 */
export type FieldOverlay = Omit<ObjectField, "flag"> & { readonly flag?: string };

/**
 * A business object with every default filled in (`resolveObject` in
 * `merge.ts`): what `index.ts` exports and the generator checks.
 */
export type ResolvedObject = Omit<BusinessObject, "actions" | "settings"> & {
  readonly actions: ReadonlyArray<Omit<ObjectAction, "rules"> & { readonly rules?: ReadonlyArray<RuleOverlay> }>;
};

/**
 * A top-level command group: its name and description, and where a person
 * reads about it: the product's documentation (`bunny docs scripts`) and the
 * dashboard's page listing them (`bunny open scripts`), a path such as
 * `/scripts`. Tags that share a group share its entry (declare it once).
 */
export interface GroupOverlay {
  readonly name: string;
  readonly description: string;
  /** An https URL: `https://bunny.net/docs/scripting`. */
  readonly docs?: string;
  /** A path on the dashboard: `/scripts`. */
  readonly dashboard?: string;
}

/** A rule as the overlay writes it: clauses and a message, a named handler, or an invariant by name. */
export type RuleOverlay = Rule | { readonly invariant: string };

/**
 * One product team's part of the overlay. Every part is optional: a team
 * fills in only what its API needs. `index.ts` merges every product's parts,
 * and fails when two products name the same key, entry or object path.
 */
export interface ProductOverlay {
  /** OpenAPI tag → top-level command group. See `GroupOverlay`. */
  readonly groups?: Readonly<Record<string, GroupOverlay>>;

  /**
   * The dashboard's page for one of an id brand, as a path with `{id}`:
   * `{ ScriptId: "/scripts/{id}" }`. `bunny open` goes there for a linked or
   * given id. The generator fails on a brand no command takes, or a path
   * without `{id}`.
   */
  readonly dashboard?: Readonly<Record<string, string>>;

  /**
   * operationId → command path: the words people type, `<group> <resource>
   * <verb>` (`dns records add`). Every operation your tags own needs one:
   * `pnpm generate` fails on an operation named only by its summary.
   */
  readonly commands?: Readonly<Record<string, string>>;

  /**
   * Operations you haven't named yet, by operationId. They keep a name
   * derived from their summary, and `pnpm generate` lists them on every run,
   * so the debt stays visible. Name them in `commands` and remove them here;
   * the generator fails on an entry that is already named.
   */
  readonly unnamed?: ReadonlyArray<string>;

  /**
   * Operations the CLI and MCP never expose, by operationId. A tool an agent
   * can call by accident should not be able to close the account. An
   * operation the spec gives no operationId is named by method and path as
   * its spec writes it (`"POST /apps/{appId}/exec"`); the generator fails on
   * one that's neither named nor hidden.
   */
  readonly hidden?: ReadonlyArray<string>;

  /**
   * Commands that destroy or invalidate something although they aren't an
   * HTTP DELETE (every delete is already): resetting a key or password,
   * purging a whole cache, removing an entry. They ask before running
   * (`--force` without a terminal) and MCP marks them `destructiveHint`.
   * The generator fails on a command it doesn't have, one that only reads,
   * or a delete.
   */
  readonly destructive?: ReadonlyArray<string>;

  /**
   * GETs that change something, by command id: requesting a certificate. A
   * spec smell the API can't drop, so the generator treats each as a write:
   * a dry run records it instead of sending it, `--read-only` MCP leaves it
   * out, and it takes `--dry-run`. The generator fails on one that isn't a GET.
   */
  readonly changingReads?: ReadonlyArray<string>;

  /**
   * POST and PATCH commands that are safe to send twice: setting fields to
   * values (`pullzones.update`), purging. Every client retries them after a
   * dropped connection, a timeout, a 429 or a 502-504, as it does GET, PUT
   * and DELETE. Anything that creates, appends or rotates stays out: a retry
   * after a lost answer would do it twice. The generator fails on a command
   * it doesn't have, a read, or one whose method is idempotent already.
   */
  readonly idempotent?: ReadonlyArray<string>;

  /**
   * Default response fields per model, like `kubectl get` columns. Agents and
   * the CLI get these unless they ask for `fields` or `full`. Dotted paths
   * reach into arrays: `Hostnames.Value`. The generator fails on a field the
   * model does not have.
   */
  readonly views?: Readonly<Record<string, ReadonlyArray<string>>>;

  /**
   * command id → the body fields it shows up front: its body flags on the
   * CLI, and what an agent's slim schema keeps. Required fields are always
   * shown; the rest stay reachable through `--body` (and `full` for agents),
   * and the ones people change often through a settings group. A body with
   * more than `MAX_BODY_FIELDS` (20) properties must have an entry, so
   * `pullzones update` has 9 flags rather than 139.
   */
  readonly bodyFields?: Readonly<Record<string, ReadonlyArray<string>>>;

  /**
   * Hand-picked MCP tools for the jobs people ask agents to do. They load
   * up front with slim schemas; everything else goes through bunny_search.
   */
  readonly agentTools?: Readonly<Record<string, string>>;

  /** Fields agents never see, unless the MCP server was started with `--secret-fields`. */
  readonly secretFields?: ReadonlyArray<string>;

  /**
   * Secrets the API returns but the spec doesn't declare (a spec bug). Masked like
   * `secretFields`; the generator fails once the spec declares one, so it moves there.
   */
  readonly undeclaredSecretFields?: ReadonlyArray<string>;

  /** Kept out of `--verbose` traces besides the secrets: not credentials, but nothing anyone wants in a pasted log. */
  readonly withheldFields?: ReadonlyArray<string>;

  /**
   * Commands whose whole request body is withheld from `--verbose` traces and
   * dry-run plans, by command id: a body that's a free-form map of secrets
   * (a container's environment variables), which no field name can mark.
   */
  readonly withheldBodies?: ReadonlyArray<string>;

  /**
   * Id brands that name the same thing in two specs, derived brand → the one
   * to use. Brands come from the path (`/library/{libraryId}` → `LibraryId`),
   * so two teams' words for one resource make two brands; aliasing them lets
   * an id read from one API go straight into the other. The generator fails
   * on a derived name that no longer occurs, a target no other id has, or an
   * alias that joins an integer id to a string one.
   */
  readonly idAliases?: Readonly<Record<string, string>>;

  /**
   * Id brands people refer to by name, brand → where the name is found. Every
   * parameter taking the brand (a generated command's path parameter, a
   * business object's id) then accepts the name as well as the id, in the CLI
   * and MCP alike. See `IdLookupOverlay`. Declared by the product that owns
   * the resource.
   */
  readonly idLookups?: Readonly<Record<string, IdLookupOverlay>>;

  /** APIs that take a key per resource instead of the account key, by client. See `ResourceKeyOverlay`. */
  readonly resourceKeys?: Readonly<Record<string, ResourceKeyOverlay>>;

  /**
   * Response fields the API sends as null (or, for text, as "") although the
   * spec says they can't be (a spec bug), as `Model.field`. Any API: an answer
   * reaching the model is checked with the IR's schema, where the field is
   * nullable, whenever a generated client's own Schema rejects it. The
   * generator fails once the spec says so itself, so the entry goes.
   */
  readonly undeclaredNulls?: ReadonlyArray<string>;

  /**
   * Operations whose success body the spec leaves out although the API sends
   * one. The command reads it anyway, so callers get the created resource.
   */
  readonly undeclaredBodies?: ReadonlyArray<string>;

  /**
   * Commands whose request body the spec leaves out although the API takes
   * one that isn't JSON, command id → its content type: `dns zones import`
   * takes a BIND zone file as `text/plain`. The command takes `--file` and
   * sends the file as it is. The generator fails once the spec declares a
   * body for it, so the entry goes.
   */
  readonly undeclaredRequestBodies?: Readonly<Record<string, string>>;

  /**
   * command id → input name → flag. Only for a flag that would clash: two
   * inputs whose names differ only in case (`type` and `Type`), or an input
   * named like one of the CLI's own flags (`dryRun` and `--dry-run`). The
   * generator fails on any clash this doesn't resolve.
   */
  readonly flags?: Readonly<Record<string, Readonly<Record<string, string>>>>;

  /** Questions a command asks when a flag is missing, by command id. See `PromptOverlay`. */
  readonly prompts?: Readonly<Record<string, PromptOverlay>>;

  /** Settings groups by command path. See `SettingsGroup`. */
  readonly settings?: Readonly<Record<string, SettingsGroup>>;

  /** Descriptions for intermediate command paths that aren't groups. Settings groups describe themselves. */
  readonly sections?: Readonly<Record<string, string>>;

  /** Business objects. See `ObjectOverlay`. */
  readonly objects?: ReadonlyArray<ObjectOverlay>;
}
