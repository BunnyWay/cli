import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { baseOf, regions } from "./regions.ts";

describe("the region table", () => {
  // Written out: the table is the one list of hosts a zone's password may be sent to.
  test("is these nine hosts and no other", () => {
    expect(regions).toEqual({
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
    expect(Object.isFrozen(regions)).toBe(true);
  });

  test("baseOf answers each entry as an https URL, and none for anything else", () => {
    for (const [code, host] of Object.entries(regions)) {
      const base = Option.getOrThrow(baseOf(code));
      expect(base.href).toBe(`${host}/`);
      expect(base.protocol).toBe("https:");
    }
    for (const code of [
      "",
      "DE",
      "xx",
      "toString",
      "__proto__",
      "constructor",
    ]) {
      expect([code, Option.isNone(baseOf(code))]).toEqual([code, true]);
    }
  });
});
