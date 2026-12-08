import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { type ScriptVariable, VariableId } from "../../script/domain/script.ts";
import {
  envFileText,
  environmentOf,
  findEntry,
  SecretId,
} from "./env-entry.ts";

const variable = (
  id: number,
  name: string,
  value: Option.Option<string>,
): ScriptVariable => ({
  id: VariableId.make(id),
  name,
  defaultValue: value,
  required: false,
});

test("variables and secrets are one list, each with its own id", () => {
  expect(
    environmentOf(
      [
        variable(2, "ZONE", Option.some("eu")),
        variable(1, "GREETING", Option.some("hello")),
      ],
      [{ id: SecretId.make(9), name: "API_TOKEN" }],
    ),
  ).toEqual([
    { _tag: "Secret", id: SecretId.make(9), name: "API_TOKEN" },
    {
      _tag: "Variable",
      id: VariableId.make(1),
      name: "GREETING",
      value: Option.some("hello"),
    },
    {
      _tag: "Variable",
      id: VariableId.make(2),
      name: "ZONE",
      value: Option.some("eu"),
    },
  ]);
});

test("the list is in order of name as a person reads it, not by character code, across both kinds", () => {
  // By character code the order would be Beta, DELTA, alpha, charlie.
  const entries = environmentOf(
    [variable(1, "charlie", Option.none()), variable(2, "Beta", Option.none())],
    [
      { id: SecretId.make(3), name: "alpha" },
      { id: SecretId.make(4), name: "DELTA" },
    ],
  );
  expect(entries.map((entry) => entry.name)).toEqual([
    "alpha",
    "Beta",
    "charlie",
    "DELTA",
  ]);
});

test("a variable declared without a value has none, which is not the same as an empty one", () => {
  expect(
    environmentOf(
      [
        variable(1, "EMPTY", Option.some("")),
        variable(2, "UNSET", Option.none()),
      ],
      [],
    ).map((entry) => (entry._tag === "Variable" ? entry.value : "a secret")),
  ).toEqual([Option.some(""), Option.none()]);
});

test("a secret carries no value at all", () => {
  const [entry] = environmentOf([], [{ id: SecretId.make(9), name: "TOKEN" }]);
  expect(entry === undefined ? [] : Object.keys(entry).sort()).toEqual([
    "_tag",
    "id",
    "name",
  ]);
});

test("a name keeps the spelling it was stored with", () => {
  expect(
    environmentOf(
      [variable(1, "Mixed_Case", Option.some(""))],
      [{ id: SecretId.make(2), name: "lower_secret" }],
    ).map((entry) => entry.name),
  ).toEqual(["lower_secret", "Mixed_Case"]);
});

test("nothing set is an empty environment", () => {
  expect(environmentOf([], [])).toEqual([]);
});

test("a secret's id is a whole number", () => {
  expect(Option.isSome(Schema.decodeOption(SecretId)(4101))).toBe(true);
  expect(Option.isNone(Schema.decodeOption(SecretId)(1.5))).toBe(true);
});

test("a name finds the first entry of that name without regard to case, in the environment's order", () => {
  const entries = environmentOf(
    [
      variable(1, "FOO", Option.some("plain")),
      variable(2, "Bar", Option.none()),
    ],
    [
      { id: SecretId.make(3), name: "Foo" },
      { id: SecretId.make(4), name: "BAR" },
    ],
  );
  // The order is by name as a person reads it: `Foo` sorts before `FOO`, and `Bar` before `BAR`.
  expect(entries.map((entry) => `${entry.name}:${entry._tag}`)).toEqual([
    "Bar:Variable",
    "BAR:Secret",
    "Foo:Secret",
    "FOO:Variable",
  ]);
  const found = (name: string) =>
    Option.map(
      findEntry(entries, name),
      (entry) => `${entry.name}:${entry._tag}`,
    );
  // Whatever the spelling asked for, the same entry answers: not the one spelt exactly so.
  expect([found("foo"), found("FOO"), found("Foo")]).toEqual(
    Array(3).fill(Option.some("Foo:Secret")),
  );
  expect([found("bar"), found("BAR")]).toEqual(
    Array(2).fill(Option.some("Bar:Variable")),
  );
  expect(found("nope")).toEqual(Option.none());
});

test("between a variable and a secret of one spelling, the variable is found", () => {
  const entries = environmentOf(
    [variable(1, "SAME", Option.some("v"))],
    [{ id: SecretId.make(2), name: "SAME" }],
  );
  expect(Option.map(findEntry(entries, "same"), (entry) => entry._tag)).toEqual(
    Option.some("Variable"),
  );
});

test("the text of a .env file is one NAME=value per line, each value as stored, with a final newline", () => {
  const text = envFileText([
    variable(1, "PLAIN", Option.some("hello")),
    variable(2, "EMPTY", Option.some("")),
    variable(3, "ABSENT", Option.none()),
    variable(4, "SPACED", Option.some("two words")),
    variable(5, "QUOTED", Option.some('say "hi"')),
    variable(6, "HASHED", Option.some("a # b")),
    variable(7, "LINES", Option.some("one\ntwo")),
    variable(8, "Mixed_Case", Option.some("kept")),
  ]);
  // Nothing is quoted or escaped: a value with a newline spills onto the next line, as it always did.
  expect(text).toBe(
    [
      "PLAIN=hello",
      "EMPTY=",
      "ABSENT=",
      "SPACED=two words",
      'QUOTED=say "hi"',
      "HASHED=a # b",
      "LINES=one",
      "two",
      "Mixed_Case=kept",
      "",
    ].join("\n"),
  );
  // Of no variables it is a lone newline; a pull never writes that, since it writes nothing for none.
  expect(envFileText([])).toBe("\n");
});
