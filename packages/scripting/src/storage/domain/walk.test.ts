import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { ownsName } from "./asset.ts";
import { type AssetPath, assetPathFrom, shownName } from "./asset-path.ts";
import {
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
} from "./local-failures.ts";
import { type EntryKind, type Walked, walkable } from "./walk.ts";

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const KINDS: ReadonlyArray<EntryKind> = ["file", "directory", "link", "other"];

const point = (code: number) => String.fromCodePoint(code);

describe("walkable: the name, before the entry is looked at", () => {
  test.each([
    ".env",
    ".git",
    ".bunny",
    `.bad\\name`,
    `.x${point(0x202e)}`,
  ])("%p is not the sync's: skipped, whatever it is and whatever its name holds", (name) => {
    for (const within of [Option.none(), Option.some(path("a/b"))]) {
      expect(walkable({ within, name, owns: ownsName })).toEqual({
        step: "skip",
      });
    }
  });

  test.each([
    `bad\\name`,
    `x${point(0x202e)}gpj.exe`,
    "a/b",
    "tab\there",
    "lone\ud800",
  ])("%p is the sync's and no segment: the walk fails on the name, with the directory it is in", (name) => {
    for (const within of [Option.none(), Option.some(path("a/b"))]) {
      expect(walkable({ within, name, owns: ownsName })).toEqual({
        step: "fail",
        failure: new AssetNameRefused({
          directory: within,
          name: shownName(name),
        }),
      });
    }
  });

  test("owns is asked of the name as it is given, once, and before the name is judged", () => {
    const asked: string[] = [];
    // A backslash, so the name is no segment, and an `e` with its accent apart (U+0065 U+0301), which a normalisation would join: the name is not touched before `owns` is asked.
    const given = "bad\\nam\u0065\u0301";
    expect(given.normalize("NFC")).not.toBe(given);
    const answer = walkable({
      within: Option.none(),
      name: given,
      owns: (name) => {
        asked.push(name);
        return false;
      },
    });
    expect(asked).toEqual([given]);
    // Refused by `owns`, the name that is no segment is skipped, not failed on.
    expect(answer).toEqual({ step: "skip" });
  });

  test("an owned name that is a segment is looked at, under its path in the directory it is in", () => {
    const rows: ReadonlyArray<readonly [Option.Option<AssetPath>, string]> = [
      [Option.none(), "index.html"],
      [Option.some(path("a/b")), "a/b/index.html"],
    ];
    for (const [within, at] of rows) {
      const answer = walkable({ within, name: "index.html", owns: ownsName });
      expect(answer).toMatchObject({ step: "look", path: path(at) });
    }
    // The one dot directory the sync owns.
    expect(
      walkable({ within: Option.none(), name: ".well-known", owns: ownsName }),
    ).toMatchObject({ step: "look", path: path(".well-known") });
  });
});

describe("walkable: the entry, once it is looked at", () => {
  const at = path("a/entry");
  const rows: Readonly<Record<EntryKind, Walked>> = {
    file: { step: "take", path: at },
    directory: { step: "enter", path: at },
    link: {
      step: "fail",
      failure: new AssetLinkRefused({ path: Option.some(at) }),
    },
    other: { step: "fail", failure: new AssetNotAFile({ path: at }) },
  };

  for (const kind of KINDS) {
    test(`seen as ${kind}`, () => {
      const answer = walkable({
        within: Option.some(path("a")),
        name: "entry",
        owns: () => true,
      });
      if (answer.step !== "look") throw new Error("the name was not looked at");
      expect(answer.seenAs(kind)).toEqual(rows[kind]);
    });
  }

  test("a link is refused whatever its name is owned by: only a name owns refuses is skipped", () => {
    const owned = walkable({
      within: Option.none(),
      name: "link",
      owns: () => true,
    });
    expect(owned.step === "look" ? owned.seenAs("link").step : "").toBe("fail");
    expect(
      walkable({ within: Option.none(), name: "link", owns: () => false }),
    ).toEqual({ step: "skip" });
  });
});
