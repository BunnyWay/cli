import { Option } from "effect";

/**
 * The storage hosts, by a zone's region code in lower case. Written from
 * `regions.addr` of `@bunny.net/storage-sdk` 0.3.1, the one place this
 * table is written: a request never goes to a host that is not here,
 * unless the caller hands `make` another base itself.
 */
export const regions: Readonly<Record<string, string>> = Object.freeze({
  de: "https://storage.bunnycdn.com",
  uk: "https://uk.storage.bunnycdn.com",
  ny: "https://ny.storage.bunnycdn.com",
  la: "https://la.storage.bunnycdn.com",
  sg: "https://sg.storage.bunnycdn.com",
  se: "https://se.storage.bunnycdn.com",
  br: "https://br.storage.bunnycdn.com",
  jh: "https://jh.storage.bunnycdn.com",
  syd: "https://syd.storage.bunnycdn.com",
});

/** The host of a region, by its code in lower case; none for a code that is not in the table. */
export const baseOf = (region: string): Option.Option<URL> =>
  Object.hasOwn(regions, region)
    ? Option.some(new URL(regions[region] ?? ""))
    : Option.none();
