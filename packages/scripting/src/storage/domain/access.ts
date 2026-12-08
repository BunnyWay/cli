import { Brand, Either, Option, type Redacted } from "effect";
import { assetSegmentFrom, type SegmentRefusal } from "./asset-path.ts";

/** A storage zone's name: the first segment of every address in it, and held to the rule of a segment for that reason (a zone named `..` would be another zone's address). */
export type ZoneName = string & Brand.Brand<"ZoneName">;
const ZoneName = Brand.nominal<ZoneName>();

export const zoneNameFrom = (
  text: string,
): Either.Either<ZoneName, SegmentRefusal> =>
  Either.map(assetSegmentFrom(text), (segment) => ZoneName(segment));

/** A storage region's code, as the table of hosts is keyed: lower case, two or three letters. */
export type RegionCode = string & Brand.Brand<"RegionCode">;
const RegionCode = Brand.nominal<RegionCode>();

/** A region's code from the text an account gives (`DE`, ` ny `); none for what is not two or three letters. Whether a host exists for it is the adapter's to say. */
export const regionCodeFrom = (text: string): Option.Option<RegionCode> => {
  const code = text.trim().toLowerCase();
  return /^[a-z]{2,3}$/.test(code)
    ? Option.some(RegionCode(code))
    : Option.none();
};

/** A storage zone's password. Not the account's key: it opens one zone, and goes to the storage host only. */
export type ZonePassword = Redacted.Redacted<string> &
  Brand.Brand<"ZonePassword">;
const ZonePassword = Brand.nominal<ZonePassword>();

export const zonePasswordFrom = (
  password: Redacted.Redacted<string>,
): ZonePassword => ZonePassword(password);

/** What reaching a storage zone's files takes: where it is, its name and its password. */
export interface StorageAccess {
  readonly region: RegionCode;
  readonly zone: ZoneName;
  readonly password: ZonePassword;
}
