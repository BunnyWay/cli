import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { ScriptId } from "../../script/domain/script.ts";
import {
  linkedElsewhere,
  linkedScriptId,
  linkFileFor,
  linkFileForKind,
  rememberedKind,
} from "./link.ts";

describe("reading a link file", () => {
  test("the id of the script it names", () => {
    expect(
      Option.getOrNull(
        linkedScriptId('{ "id": 1001, "name": "alpha", "scriptType": 1 }'),
      ),
    ).toBe(ScriptId.make(1001));
  });

  test("an id written as text, as a hand-edited file may hold it, is the same link", () => {
    expect(Option.getOrNull(linkedScriptId('{"id":"1001"}'))).toBe(
      ScriptId.make(1001),
    );
  });

  test("an id alone is a link", () => {
    expect(Option.getOrNull(linkedScriptId('{"id":7}'))).toBe(ScriptId.make(7));
  });

  test.each([
    ["not JSON", "{ id: 1001"],
    ["an empty file", ""],
    [
      "no id, only the kind remembered before the script exists",
      '{"scriptType":2}',
    ],
    ["an id of zero", '{"id":0}'],
    ["a negative id", '{"id":-3}'],
    ["an id that is text and not a number", '{"id":"alpha"}'],
    ["a negative id as text", '{"id":"-3"}'],
    ["text that is a number in another spelling: hexadecimal", '{"id":"0x10"}'],
    ["an exponent", '{"id":"1e3"}'],
    ["a fraction as text", '{"id":"1001.0"}'],
    ["digits with spaces around them", '{"id":" 1001 "}'],
    ["a leading zero", '{"id":"01001"}'],
    ["a path, which must never reach the request", '{"id":"1001/../7"}'],
    ["a fractional id", '{"id":1.5}'],
    ["an array", "[1001]"],
    ["null", "null"],
  ])("%s is no link", (_, text) => {
    expect(Option.isNone(linkedScriptId(text))).toBe(true);
  });
});

describe("writing a link file", () => {
  test("id, name and the kind as the API's number, indented, with a final newline", () => {
    expect(
      linkFileFor({
        id: ScriptId.make(1002),
        name: "beta-middleware",
        kind: "middleware",
      }),
    ).toBe(
      '{\n  "id": 1002,\n  "name": "beta-middleware",\n  "scriptType": 2\n}\n',
    );
  });

  test("what is written reads back as the same script", () => {
    const id = ScriptId.make(1001);
    expect(
      Option.getOrNull(
        linkedScriptId(linkFileFor({ id, name: "alpha", kind: "standalone" })),
      ),
    ).toBe(id);
  });
});

describe("the kind a link file remembers", () => {
  test("the API's number for one of the two kinds this family creates, as a number", () => {
    expect(rememberedKind('{"scriptType":1}')).toEqual(
      Option.some("standalone"),
    );
    expect(rememberedKind('{"id":7,"name":"x","scriptType":2}')).toEqual(
      Option.some("middleware"),
    );
  });

  test.each([
    ["a DNS script's number", '{"scriptType":0}'],
    ["the number as text", '{"scriptType":"2"}'],
    ["the first kind's number as text", '{"scriptType":"1"}'],
    [
      "a boolean, which is loosely the first kind's number",
      '{"scriptType":true}',
    ],
    ["the kind as a word", '{"scriptType":"middleware"}'],
    ["another number", '{"scriptType":3}'],
    ["no kind", '{"id":7}'],
    ["not JSON", "not json"],
    ["an empty file", ""],
    ["JSON that is no object", "null"],
    ["a list", "[1]"],
  ])("nothing for %s", (_name, text) => {
    expect(rememberedKind(text)).toEqual(Option.none());
  });
});

describe("the script a link file already points at", () => {
  const made = ScriptId.make(9001);

  test("its name, when the file links another script", () => {
    expect(linkedElsewhere('{"id":1003,"name":"gamma-bare"}', made)).toEqual(
      Option.some("gamma-bare"),
    );
  });

  test("its id, when the file gives no name", () => {
    expect(linkedElsewhere('{"id":1003}', made)).toEqual(Option.some("1003"));
    expect(linkedElsewhere('{"id":1003,"name":null}', made)).toEqual(
      Option.some("1003"),
    );
  });

  test("the script is the one `linkedScriptId` reads: an id written as text of digits is that script, here as for every other command", () => {
    expect(linkedScriptId('{"id":"9001"}')).toEqual(Option.some(made));
    expect(linkedElsewhere('{"id":"9001"}', made)).toEqual(Option.none());
    expect(linkedElsewhere('{"id":"9002"}', made)).toEqual(Option.some("9002"));
  });

  test("an id in any other form still counts as a link to something, and a name that is no text is printed as it is", () => {
    expect(linkedElsewhere('{"id":"0x2329"}', made)).toEqual(
      Option.some("0x2329"),
    );
    expect(linkedElsewhere('{"id":"1003","name":7}', made)).toEqual(
      Option.some("7"),
    );
  });

  test("an empty name is still the name, as it was: only a missing one gives way to the id", () => {
    expect(linkedElsewhere('{"id":1003,"name":""}', made)).toEqual(
      Option.some(""),
    );
  });

  test.each([
    ["the same script", '{"id":9001,"name":"mine"}'],
    ["no id", '{"scriptType":2,"name":"only a name"}'],
    ["an id of zero", '{"id":0}'],
    ["an empty id", '{"id":""}'],
    ["not JSON", "not json"],
    ["JSON that is no object", "7"],
  ])("nothing for %s", (_name, text) => {
    expect(linkedElsewhere(text, made)).toEqual(Option.none());
  });
});

describe("a link file before a script exists", () => {
  test("holds the kind alone, as the API's number, and reads back as that kind and as no script", () => {
    expect(linkFileForKind("standalone")).toBe('{\n  "scriptType": 1\n}\n');
    expect(linkFileForKind("middleware")).toBe('{\n  "scriptType": 2\n}\n');
    for (const kind of ["standalone", "middleware"] as const) {
      const text = linkFileForKind(kind);
      expect(rememberedKind(text)).toEqual(Option.some(kind));
      expect(linkedScriptId(text)).toEqual(Option.none());
    }
  });
});
