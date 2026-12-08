import { Brand, Data, Either, Option } from "effect";
import { PullZoneId, type ZoneHostname } from "./hostname.ts";
import {
  type RuleScript,
  type RuleScriptId,
  type RuleUnreadable,
  type ScriptRule,
  type StatedRule,
  scriptRuleOf,
} from "./script-rule.ts";

/**
 * A storage zone's id, as the pull-zone context holds it: the zone a pull
 * zone serves from. The context's own brand: it imports nothing of the
 * storage context, and a command converts a storage zone's id into this
 * one.
 */
export type StorageOriginId = number & Brand.Brand<"StorageOriginId">;
const StorageOriginId = Brand.nominal<StorageOriginId>();

/** A storage zone's id when it is a positive safe integer; none for anything else. */
export const storageOriginIdFrom = (
  id: number,
): Option.Option<StorageOriginId> =>
  Number.isSafeInteger(id) && id > 0
    ? Option.some(StorageOriginId(id))
    : Option.none();

/**
 * A pull zone's name. Not empty, and nothing else is asked of it: the
 * generated schemas state no length and no pattern, so none is invented
 * here. What the API refuses, it refuses.
 */
export type PullZoneName = string & Brand.Brand<"PullZoneName">;
const PullZoneName = Brand.nominal<PullZoneName>();

/** The text as a pull zone's name; none for empty text. */
export const pullZoneNameFrom = (text: string): Option.Option<PullZoneName> =>
  text === "" ? Option.none() : Option.some(PullZoneName(text));

/** The origin type of a zone that serves from a storage zone, as the API codes it. `adapters/core-pull-zones.ts` holds it to the generated client's list. */
export const STORAGE_ORIGIN_TYPE = 2;

/** Where a pull zone gets what it serves: a storage zone, or anything else (a URL, a script, a container), which this context has no more to say of. */
export type PullZoneOrigin =
  | { readonly kind: "storage"; readonly id: StorageOriginId }
  | { readonly kind: "other" };

/**
 * **The one reading of a zone's origin.** A zone serves from a storage
 * zone only when its origin type says so and its storage zone id is
 * greater than 0. Every other type is `other` whatever the id: a zone
 * moved to a script or a URL can keep a stale positive id, and it does
 * not serve those files. A type left out is `other` too, with or without
 * an id: what is not said is not assumed.
 */
export const originOf = (
  originType: number | undefined,
  storageZoneId: number | undefined,
): PullZoneOrigin => {
  if (originType !== STORAGE_ORIGIN_TYPE || storageZoneId === undefined) {
    return { kind: "other" };
  }
  return Option.match(storageOriginIdFrom(storageZoneId), {
    onNone: (): PullZoneOrigin => ({ kind: "other" }),
    onSome: (id): PullZoneOrigin => ({ kind: "storage", id }),
  });
};

/**
 * A pull zone, as this context holds it for a script: what it takes to
 * make the zone serve a storage zone's files and run the script. Nothing
 * else of what the API says of a zone is here: no key, no origin address,
 * and of its rules only the reading (`ScriptRule`).
 */
export interface PullZone {
  readonly id: PullZoneId;
  readonly name: PullZoneName;
  readonly origin: PullZoneOrigin;
  /** The zone's system hostname: where it answers. */
  readonly hostname: ZoneHostname;
  /** The rules that are ours in kind, in the API's order. */
  readonly rules: ReadonlyArray<ScriptRule>;
  /** How many other rules the zone has. Nothing of them is kept. */
  readonly otherRules: number;
  /** The script the zone was read for: the one its rules were compared with. */
  readonly readFor: RuleScript;
}

/** What the search for a name looks at in a zone: its name, when it has one. */
export interface NamedZone {
  readonly name: string | undefined;
}

/**
 * **The one find of pull zones by a name.** Every zone whose name is
 * exactly the one asked, letter for letter, in the order given: a name
 * that starts with it or holds it is another zone, which is what a search
 * of the API answers too.
 *
 * All of them, and not the first: nothing here says a pull zone's name
 * is one zone's alone, and whoever looks for the zone it has just added
 * must be able to tell one match from two.
 */
export const named = <Z extends NamedZone>(
  zones: ReadonlyArray<Z>,
  name: PullZoneName,
): ReadonlyArray<Z> => zones.filter((zone) => zone.name === name);

/** What an answer lacks to be a pull zone this context can use: an id that is a positive safe integer, a name, a system hostname. */
export type PullZoneLack = "id" | "name" | "hostname";

/**
 * The API answered a pull zone, and it is not one this context can use.
 * **It keeps no cause**, and nothing of the answer: the answer holds the
 * zone's keys.
 */
export class PullZoneUnread extends Data.TaggedError("PullZoneUnread")<{
  readonly missing: PullZoneLack;
}> {}

/** A pull zone as an answer states it, field by field, each one absent when the answer does not hold it. */
export interface PullZoneFacts {
  readonly id: number | undefined;
  readonly name: string | undefined;
  readonly originType: number | undefined;
  readonly storageZoneId: number | undefined;
  /** The zone's system hostname; none for a zone that lists none. */
  readonly hostname: Option.Option<ZoneHostname>;
  readonly rules: ReadonlyArray<StatedRule>;
}

/**
 * **The one reading of a pull zone from what an answer states**, for the
 * script it is read for: the id, the name and the system hostname, in
 * that order, each as the domain makes it; then the origin (`originOf`)
 * and every rule (`scriptRuleOf`). One rule that cannot be read fails the
 * zone: a plan made without it would be made of half the rules.
 */
export const pullZoneFrom = (
  facts: PullZoneFacts,
  script: RuleScript,
): Either.Either<PullZone, PullZoneUnread | RuleUnreadable> => {
  const unread = (missing: PullZoneLack) =>
    Either.left(new PullZoneUnread({ missing }));
  if (facts.id === undefined || !Number.isSafeInteger(facts.id)) {
    return unread("id");
  }
  if (facts.id <= 0) return unread("id");
  const name = Option.flatMap(
    Option.fromNullable(facts.name),
    pullZoneNameFrom,
  );
  if (Option.isNone(name)) return unread("name");
  if (Option.isNone(facts.hostname)) return unread("hostname");
  const rules: ScriptRule[] = [];
  let otherRules = 0;
  for (const stated of facts.rules) {
    const read = scriptRuleOf(stated, script);
    if (Either.isLeft(read)) return Either.left(read.left);
    if (Option.isSome(read.right)) rules.push(read.right.value);
    else otherRules += 1;
  }
  return Either.right({
    id: PullZoneId.make(facts.id),
    name: name.value,
    origin: originOf(facts.originType, facts.storageZoneId),
    hostname: facts.hostname.value,
    rules,
    otherRules,
    readFor: script,
  });
};

/** The configuration key that lists a script's pull zones, which is what a script whose name gives no zone name has to set. */
export const PULL_ZONES_KEY = "scripts.pullZones";

/**
 * No pull zone name can be derived from the script's name: it holds no
 * letter of `a` to `z` and no digit. `key` is the configuration key under
 * which a zone can be named instead.
 */
export class PullZoneNameNotDerived extends Data.TaggedError(
  "PullZoneNameNotDerived",
)<{
  readonly key: typeof PULL_ZONES_KEY;
}> {}

/** How many characters of a script's name a derived name keeps. */
const SLUG_LIMIT = 40;

/**
 * The name of the pull zone a deploy creates when the configuration lists
 * none: the script's name in lower case, each run of characters outside
 * `a-z0-9` replaced by one hyphen, cut to 40 characters, then hyphens
 * trimmed at both ends. Two names that differ only outside `a-z0-9` give
 * one name. The rule is the storage context's for its own derived name,
 * written again here: the two contexts import nothing of each other. No
 * test holds the two copies to each other, since nothing compares a derived
 * storage zone name with a derived pull-zone name, so the two disagreeing
 * breaks no rule; such a test is owed the day anything reads one against
 * the other.
 *
 * A script's name that leaves nothing derives nothing: the failure names
 * the key to set.
 */
export const derivedPullZoneName = (
  scriptName: string,
): Either.Either<PullZoneName, PullZoneNameNotDerived> =>
  Option.match(
    pullZoneNameFrom(
      scriptName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, SLUG_LIMIT)
        .replace(/^-+|-+$/g, ""),
    ),
    {
      onNone: () =>
        Either.left(new PullZoneNameNotDerived({ key: PULL_ZONES_KEY })),
      onSome: (name) => Either.right(name),
    },
  );

/** What a change to a zone that exists must be consented to: its origin replaced, or a rule that runs another script made to run this one. */
export type PullZoneConsentReason =
  | { readonly reason: "repoints" }
  | {
      readonly reason: "replaces-rule";
      readonly kind: ScriptRule["kind"];
      /** The script the rule runs today. */
      readonly otherScript: RuleScriptId;
    };
