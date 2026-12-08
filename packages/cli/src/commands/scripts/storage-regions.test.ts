import { describe, expect, test } from "bun:test";
import { STORAGE_REGIONS } from "@bunny.net/scripting/storage";
import * as BunnyStorage from "@bunny.net/storage-sdk";

/**
 * The storage hosts the scripting package sends to, compared entry by
 * entry with the table of `@bunny.net/storage-sdk`, which the commands of
 * `bunny storage` use and which the storage client's table was written
 * from. No request is made to any of them, here or in any test: this
 * comparison, with the test of the choice of address in the scripting
 * package, is what holds the path a real sync takes.
 *
 * It lives here because this directory depends on both: the SDK is the
 * CLI's dependency, and the table is the scripting package's.
 */
describe("the storage regions", () => {
  const sdk = Object.entries(BunnyStorage.regions.StorageRegion);

  test("the SDK names nine regions, by codes in lower case", () => {
    expect(sdk.map(([, code]) => `${code}`).sort()).toEqual([
      "br",
      "de",
      "jh",
      "la",
      "ny",
      "se",
      "sg",
      "syd",
      "uk",
    ]);
  });

  test("neither table has a region the other lacks", () => {
    expect(Object.keys(STORAGE_REGIONS).sort()).toEqual(
      sdk.map(([, code]) => `${code}`).sort(),
    );
  });

  for (const [name, code] of sdk) {
    test(`${name} (${code}) is the SDK's own address`, () => {
      const mine = STORAGE_REGIONS[code];
      expect(mine).toBeDefined();
      const address = new URL(mine ?? "http://none.invalid");
      const theirs = BunnyStorage.regions.addr(code);
      expect(address.href).toBe(theirs.href);
      // An https origin and nothing more: no path, no port, no credentials for a zone's name to be appended to.
      expect(address.protocol).toBe("https:");
      expect(address.href).toBe(`${address.origin}/`);
      expect(address.hostname.endsWith("storage.bunnycdn.com")).toBe(true);
    });
  }

  test("the table cannot be changed by whoever reads it", () => {
    expect(Object.isFrozen(STORAGE_REGIONS)).toBe(true);
  });
});
