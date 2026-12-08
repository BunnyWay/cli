import { Data, Either, Option, Schema } from "effect";

/** What identifies an Edge Script on the account. */
export const ScriptId = Schema.Number.pipe(
  Schema.int(),
  Schema.positive(),
  Schema.brand("ScriptId"),
);
export type ScriptId = typeof ScriptId.Type;

/** A script id from a number someone typed or a file held, when it can be one. */
export const scriptIdFrom = (value: number): Option.Option<ScriptId> =>
  Schema.decodeOption(ScriptId)(value);

/**
 * What a script is for. A standalone script answers requests itself, a
 * middleware script sits in front of an origin, and a DNS script answers
 * DNS queries. The last kind belongs to `bunny dns`: it can be read here,
 * and never created or listed.
 */
export type ScriptKind = "standalone" | "middleware" | "dns";

/** The kinds this family creates and lists. */
export type CreatableKind = Exclude<ScriptKind, "dns">;

export const CREATABLE_KINDS: ReadonlyArray<CreatableKind> = [
  "standalone",
  "middleware",
];

export const isCreatable = (kind: ScriptKind): kind is CreatableKind =>
  CREATABLE_KINDS.some((creatable) => creatable === kind);

const KIND_CODES = { dns: 0, standalone: 1, middleware: 2 } as const;

/** The number the API and the project link store for a kind. */
export type ScriptKindCode = (typeof KIND_CODES)[ScriptKind];

const KINDS_BY_CODE = {
  0: "dns",
  1: "standalone",
  2: "middleware",
} as const satisfies Record<ScriptKindCode, ScriptKind>;

export const codeOfKind = <Kind extends ScriptKind>(
  kind: Kind,
): (typeof KIND_CODES)[Kind] => KIND_CODES[kind];

export const kindWithCode = (code: ScriptKindCode): ScriptKind =>
  KINDS_BY_CODE[code];

/** What identifies a variable within its script. */
export const VariableId = Schema.Number.pipe(
  Schema.int(),
  Schema.brand("VariableId"),
);
export type VariableId = typeof VariableId.Type;

/** A value a script reads from its environment, stored in the clear. */
export interface ScriptVariable {
  readonly id: VariableId;
  /** As stored: the API keeps the spelling it was given. */
  readonly name: string;
  /** None when the variable was declared without a value. */
  readonly defaultValue: Option.Option<string>;
  readonly required: boolean;
}

/** What identifies a pull zone, as a script refers to one. */
export const LinkedPullZoneId = Schema.Number.pipe(
  Schema.int(),
  Schema.brand("LinkedPullZoneId"),
);
export type LinkedPullZoneId = typeof LinkedPullZoneId.Type;

/** A pull zone a script is served through. */
export interface LinkedPullZone {
  readonly id: LinkedPullZoneId;
  readonly name: string;
  /** The zone's own hostname, which is where the script answers. */
  readonly hostname: string;
}

/** What identifies a release, as a script refers to its current one. */
export const ReleaseId = Schema.Number.pipe(
  Schema.int(),
  Schema.positive(),
  Schema.brand("ReleaseId"),
);
export type ReleaseId = typeof ReleaseId.Type;

/**
 * The source repository a script is deployed from. No command of this
 * family acts on it: it is held as the API gives it, to be shown.
 */
export interface Integration {
  readonly id: number;
  readonly repositoryId: Option.Option<number>;
  readonly repository: Option.Option<{
    readonly id: Option.Option<number>;
    readonly name: Option.Option<string>;
    readonly private: boolean;
    readonly templateUrl: Option.Option<string>;
  }>;
  readonly deploy: Option.Option<{
    readonly branch: Option.Option<string>;
    readonly installCommand: Option.Option<string>;
    readonly buildCommand: Option.Option<string>;
    readonly entryFile: Option.Option<string>;
    readonly createWorkflow: boolean;
  }>;
}

/** What a script used over the API's current month. */
export interface MonthlyUsage {
  readonly requests: number;
  readonly cpuTimeMs: number;
  readonly cost: number;
}

/** What names a script: enough to pick one, or to link a directory to it. */
export interface ScriptSummary {
  readonly id: ScriptId;
  readonly name: string;
  readonly kind: ScriptKind;
}

/** A script as a listing shows it: everything but its variables. */
export interface ScriptOverview extends ScriptSummary {
  /** None when the API gives no date, or its date for "never". */
  readonly lastModified: Option.Option<Date>;
  readonly defaultHostname: Option.Option<string>;
  readonly systemHostname: Option.Option<string>;
  /** None for a script that was never released. */
  readonly currentRelease: Option.Option<ReleaseId>;
  readonly pullZones: ReadonlyArray<LinkedPullZone>;
  readonly integration: Option.Option<Integration>;
  readonly monthly: MonthlyUsage;
}

/** A script to create: its name, its kind, and whether a pull zone is made for it, under a name of its own or the API's. */
export interface NewScript {
  readonly name: string;
  readonly kind: CreatableKind;
  /** None for a script without a pull zone. */
  readonly pullZone: Option.Option<{ readonly name: Option.Option<string> }>;
}

/** The pull zone to make with a script, under the name given: an empty name is no name, and the API then names the zone itself. */
export const pullZoneNamed = (
  name: string | undefined,
): { readonly name: Option.Option<string> } => ({
  name: Option.filter(Option.fromNullable(name), (given) => given !== ""),
});

/**
 * The API answered a creation with success and what it sent cannot be read
 * as a script: the script may exist, and its id is not known. Creating
 * again may make a second one.
 */
export class ScriptCreationUnread extends Data.TaggedError(
  "ScriptCreationUnread",
)<{
  readonly name: string;
}> {}

/** A script as the family's own listing holds it: never a DNS one. */
export interface ListedScript extends ScriptOverview {
  readonly kind: CreatableKind;
}

/** A script read on its own: its variables arrive with it. */
export interface Script extends ScriptOverview {
  readonly variables: ReadonlyArray<ScriptVariable>;
}

/** The order of anything listed by name: scripts, and the entries of an environment. The machine's locale decides, as it did on the old stack. */
export const byName = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name);

/** No script has this id on the account. `field` is what the API named as missing, when it named something: error documents print it. */
export class ScriptNotFound extends Data.TaggedError("ScriptNotFound")<{
  readonly id: ScriptId;
  readonly field?: string;
}> {}

/** The script has no pull zone linked to it. */
export class NoLinkedPullZone extends Data.TaggedError("NoLinkedPullZone")<{
  readonly script: ScriptId;
}> {}

/** The script has several pull zones linked to it and none was chosen. */
export class AmbiguousPullZone extends Data.TaggedError("AmbiguousPullZone")<{
  readonly script: ScriptId;
  readonly zones: ReadonlyArray<Pick<LinkedPullZone, "id" | "name">>;
}> {}

/** The pull zone chosen is not one of the script's. */
export class PullZoneNotLinked extends Data.TaggedError("PullZoneNotLinked")<{
  readonly script: ScriptId;
  /** What was given, which need not be an id a zone can have. */
  readonly chosen: number;
}> {}

/**
 * The pull zone linked to a script that was just created: the first of its
 * zones, or none. A creation answers one zone at most; should the API
 * answer more, the first is taken, where `pullZoneOf` would call that
 * ambiguous and leave none. The one rule for every reader of a creation's
 * answer: what is printed, what is recorded in the project's file and what
 * a deploy then sets up are the same zone.
 */
export const linkedZoneOf = (
  script: Pick<Script, "pullZones">,
): Option.Option<LinkedPullZone> => Option.fromNullable(script.pullZones[0]);

/**
 * The pull zone of a script a command acts on: the one chosen, which must
 * be one of the script's, else the script's only one. A choice is checked
 * before anything else, so a zone that is not the script's is said even of
 * a script with no zone.
 */
export const pullZoneOf = (
  script: Pick<Script, "id" | "pullZones">,
  chosen: Option.Option<number>,
): Either.Either<
  LinkedPullZone,
  NoLinkedPullZone | AmbiguousPullZone | PullZoneNotLinked
> => {
  const zones = script.pullZones;
  if (Option.isSome(chosen)) {
    return Either.fromNullable(
      zones.find((zone) => zone.id === chosen.value),
      () => new PullZoneNotLinked({ script: script.id, chosen: chosen.value }),
    );
  }
  const [only, ...others] = zones;
  if (only === undefined) {
    return Either.left(new NoLinkedPullZone({ script: script.id }));
  }
  return others.length === 0
    ? Either.right(only)
    : Either.left(
        new AmbiguousPullZone({
          script: script.id,
          zones: zones.map(({ id, name }) => ({ id, name })),
        }),
      );
};
