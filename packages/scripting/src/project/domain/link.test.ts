import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { ScriptId } from "../../script/domain/script.ts";
import { linkedScriptId, linkFileFor } from "./link.ts";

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
