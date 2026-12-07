import { Brand, Data, Either, Option } from "effect";
import {
  type RegionCode,
  regionCodeFrom,
  type StorageAccess,
  type ZoneName,
  type ZonePassword,
  zoneNameFrom,
} from "./access.ts";
import type { Sha256 } from "./sha256.ts";

/**
 * A storage zone's id, as the account's API gives it. The storage
 * context's own brand: it imports nothing of the pull-zone context, and a
 * command converts this id into that context's when a pull zone is to
 * serve from the zone.
 */
export type StorageZoneId = number & Brand.Brand<"StorageZoneId">;
const StorageZoneId = Brand.nominal<StorageZoneId>();

/** A storage zone's id when it is a positive safe integer; none for anything else. */
export const storageZoneIdFrom = (id: number): Option.Option<StorageZoneId> =>
  Number.isSafeInteger(id) && id > 0
    ? Option.some(StorageZoneId(id))
    : Option.none();

/**
 * A storage zone of the account, as this context holds it: what finding it
 * again and reaching its files takes, and nothing else of what the API
 * says of a zone.
 */
export interface StorageZone {
  readonly id: StorageZoneId;
  readonly name: ZoneName;
  readonly region: RegionCode;
  readonly password: ZonePassword;
}

/** What reaching a zone's files takes, from the zone as the account's API gave it. */
export const accessTo = (zone: StorageZone): StorageAccess => ({
  region: zone.region,
  zone: zone.name,
  password: zone.password,
});

/** What the search for a name looks at in a zone: its name, when it has one, and whether the API marks it deleted. */
export interface ListedZone {
  readonly name: string | undefined;
  readonly deleted: boolean;
}

/**
 * **The one find of a storage zone by its name.** The zone whose name is
 * exactly the one asked, letter for letter: a name that starts with it or
 * holds it is another zone, which is what a search of the API answers
 * too. A zone the API marks deleted is passed over: it cannot be read by
 * a user and its files cannot be reached, so it is no match, and the
 * first zone of that name that is not deleted is the answer.
 */
export const named = <Z extends ListedZone>(
  zones: ReadonlyArray<Z>,
  name: ZoneName,
): Option.Option<Z> =>
  Option.fromNullable(
    zones.find((zone) => !zone.deleted && zone.name === name),
  );

/**
 * What an answer lacks to be a storage zone this context can use: an id
 * that is a positive safe integer, a name that is one segment of an
 * address, a region's code, a password. `deleted` is the zone itself: the
 * API answered a zone it marks deleted, whose files cannot be reached.
 */
export type ZoneLack = "id" | "name" | "region" | "password" | "deleted";

/**
 * The API answered a storage zone, and it is not one this context can
 * use. `zone` is the name that was asked for, or the one the answer
 * holds when the zone was asked by its id and its name is a zone's; none
 * otherwise. **It keeps no cause**, and nothing of the answer but that
 * name: the answer holds the zone's passwords.
 *
 * The field is `zone`, as in `ZonePasswordRefused`, and not `name`: an
 * error has a `name` of its own, which is text, and an option under that
 * key would be typed as both.
 */
export class StorageZoneUnread extends Data.TaggedError("StorageZoneUnread")<{
  readonly zone: Option.Option<ZoneName>;
  readonly missing: ZoneLack;
}> {}

/** A storage zone as an answer states it, field by field, each one absent when the answer does not hold it. */
export interface ZoneFacts {
  readonly id: number | undefined;
  readonly name: string | undefined;
  readonly region: string | undefined;
  /** None for a password that is absent or empty. */
  readonly password: Option.Option<ZonePassword>;
  readonly deleted: boolean;
}

/**
 * **The one reading of a storage zone from what an answer states.** A
 * zone marked deleted is refused first, whatever else it holds; then the
 * id, the name, the region and the password, in that order, each as the
 * domain makes it. `asked` is the name the zone was looked for under, for
 * the failure of a zone that has none of its own.
 */
export const storageZoneFrom = (
  facts: ZoneFacts,
  asked: Option.Option<ZoneName> = Option.none(),
): Either.Either<StorageZone, StorageZoneUnread> => {
  const name = Option.flatMap(Option.fromNullable(facts.name), (text) =>
    Either.getRight(zoneNameFrom(text)),
  );
  const unread = (missing: ZoneLack) =>
    Either.left(
      new StorageZoneUnread({
        zone: Option.orElse(asked, () => name),
        missing,
      }),
    );
  if (facts.deleted) return unread("deleted");
  const id = Option.flatMap(Option.fromNullable(facts.id), storageZoneIdFrom);
  if (Option.isNone(id)) return unread("id");
  if (Option.isNone(name)) return unread("name");
  const region = Option.flatMap(
    Option.fromNullable(facts.region),
    regionCodeFrom,
  );
  if (Option.isNone(region)) return unread("region");
  if (Option.isNone(facts.password)) return unread("password");
  return Either.right({
    id: id.value,
    name: name.value,
    region: region.value,
    password: facts.password.value,
  });
};

/** The configuration key that names a storage zone, which is what a script whose name gives no zone name has to set. */
export const BINDING_KEY = "scripts.assets.binding";

/**
 * No storage zone name can be derived from the script's name: it holds no
 * letter of `a` to `z` and no digit. `key` is the configuration key that
 * names the zone instead.
 */
export class ZoneNameNotDerived extends Data.TaggedError("ZoneNameNotDerived")<{
  readonly key: typeof BINDING_KEY;
}> {}

/** How many characters of a script's name a derived name keeps. */
const SLUG_LIMIT = 40;

/**
 * A script's name as part of a zone's name: in lower case, each run of
 * characters outside `a-z0-9` replaced by one hyphen, cut to 40
 * characters, then hyphens trimmed at both ends. Two names that differ
 * only outside `a-z0-9` give one slug.
 */
const slugOf = (scriptName: string): string =>
  scriptName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SLUG_LIMIT)
    .replace(/^-+|-+$/g, "");

/**
 * The name of the storage zone a script's assets go to when the
 * configuration names none: `sz-`, the first 8 characters of the
 * account's digest in lower case, a hyphen, and the slug of the script's
 * name. `accountDigest` is the SHA-256 of the account's id, which the
 * command computes: so two accounts with a script of one name derive two
 * names, and the account's id is not in the name.
 *
 * A script's name that gives an empty slug derives nothing: the failure
 * names the key to set.
 */
export const derivedZoneName = (
  accountDigest: Sha256,
  scriptName: string,
): Either.Either<ZoneName, ZoneNameNotDerived> => {
  const slug = slugOf(scriptName);
  const underived = () => new ZoneNameNotDerived({ key: BINDING_KEY });
  if (slug === "") return Either.left(underived());
  // Letters, digits and hyphens only, so the segment rule refuses none of it; were it to, that is no name derived either.
  return Either.mapLeft(
    zoneNameFrom(`sz-${accountDigest.slice(0, 8).toLowerCase()}-${slug}`),
    underived,
  );
};
