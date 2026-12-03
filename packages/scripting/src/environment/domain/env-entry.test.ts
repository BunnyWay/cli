import { expect, test } from "bun:test";
import { Option, Schema } from "effect";
import { type ScriptVariable, VariableId } from "../../script/domain/script.ts";
import { environmentOf, SecretId } from "./env-entry.ts";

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
