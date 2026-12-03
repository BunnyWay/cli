import { describe, expect, test } from "bun:test";
import { Either, Option, Redacted } from "effect";
import { VariableId } from "../../script/domain/script.ts";
import {
  type EnvEntry,
  envName,
  heldByOtherKind,
  looksSecret,
  SecretId,
} from "./env-entry.ts";
import { forcedNames, guessSecrets, pushPlan } from "./push-plan.ts";

const variable = (name: string): EnvEntry => ({
  _tag: "Variable",
  id: VariableId.make(1),
  name,
  value: Option.some("held"),
});
const secret = (name: string): EnvEntry => ({
  _tag: "Secret",
  id: SecretId.make(2),
  name,
});

describe("a name", () => {
  test("is written in upper case", () => {
    expect(String(envName("new_Name"))).toBe("NEW_NAME");
  });

  test.each([
    ["API_TOKEN", true],
    ["db_password", true],
    ["PASSWD", true],
    ["MY_SECRET_THING", true],
    ["CREDENTIALS", true],
    ["PRIVATE", true],
    ["STRIPE_KEY", true],
    ["KEY", true],
    ["KEYBOARD", false],
    ["MONKEY", false],
    ["GREETING", false],
    ["", false],
  ])("%s looks like a secret: %p", (name, expected) => {
    expect(looksSecret(name)).toBe(expected);
  });
});

describe("heldByOtherKind", () => {
  test("finds an entry of the other kind, without regard to case, in both directions", () => {
    expect(
      heldByOtherKind([variable("Greeting")], envName("greeting"), true),
    ).toEqual(Option.some(variable("Greeting")));
    expect(
      heldByOtherKind([secret("Api_Token")], envName("api_token"), false),
    ).toEqual(Option.some(secret("Api_Token")));
  });

  test("an entry of the same kind is no conflict", () => {
    expect(
      Option.isNone(heldByOtherKind([variable("A")], envName("A"), false)),
    ).toBe(true);
    expect(
      Option.isNone(heldByOtherKind([secret("A")], envName("A"), true)),
    ).toBe(true);
  });

  test("on a name held by both kinds it refuses either way, wherever the other sorts", () => {
    const both = [secret("Greeting"), variable("GREETING")];
    expect(
      Option.isSome(heldByOtherKind(both, envName("greeting"), false)),
    ).toBe(true);
    expect(
      Option.isSome(heldByOtherKind(both, envName("greeting"), true)),
    ).toBe(true);
    expect(
      Option.isSome(
        heldByOtherKind([...both].reverse(), envName("greeting"), false),
      ),
    ).toBe(true);
  });
});

describe("forcedNames", () => {
  test("splits on commas, takes a repeated flag, trims, drops blanks and uppercases", () => {
    expect([...forcedNames(["a, b", "", "c,,B"])].map(String)).toEqual([
      "A",
      "B",
      "C",
    ]);
    expect([...forcedNames("one")].map(String)).toEqual(["ONE"]);
    expect(forcedNames(undefined).size).toBe(0);
  });
});

const FILE = [
  { key: "greeting", value: "1" },
  { key: "DB_PASSWORD", value: "2" },
  { key: "Api_Token", value: "3" },
];

describe("guessSecrets", () => {
  const guess = (secrets?: string, plain?: string) =>
    guessSecrets(FILE, forcedNames(secrets), forcedNames(plain));

  test("with nothing forced, the name decides, and the keys come back as written", () => {
    expect(guess()).toEqual(
      Either.right(new Set(["DB_PASSWORD", "Api_Token"])),
    );
  });

  test("a forced secret and a forced plain variable win over the name, in any case", () => {
    expect(guess("GREETING", "db_password")).toEqual(
      Either.right(new Set(["greeting", "Api_Token"])),
    );
  });

  test("a forced name no entry holds is refused, the secrets before the plain ones", () => {
    expect(guess("nope,greeting", "neither")).toEqual(
      Either.left(
        expect.objectContaining({
          _tag: "ForcedNamesAbsent",
          secret: true,
          missing: ["NOPE"],
          available: ["greeting", "DB_PASSWORD", "Api_Token"],
        }),
      ),
    );
    expect(guess("greeting", "neither,nor")).toEqual(
      Either.left(
        expect.objectContaining({
          _tag: "ForcedNamesAbsent",
          secret: false,
          missing: ["NEITHER", "NOR"],
        }),
      ),
    );
  });

  test("a name forced both ways is refused, after the absent ones", () => {
    expect(guess("greeting,api_token", "GREETING")).toEqual(
      Either.left(
        expect.objectContaining({
          _tag: "ForcedBothKinds",
          names: ["GREETING"],
        }),
      ),
    );
    expect(guess("greeting,nope", "greeting")).toEqual(
      Either.left(expect.objectContaining({ _tag: "ForcedNamesAbsent" })),
    );
  });
});

describe("pushPlan", () => {
  const plan = (environment: ReadonlyArray<EnvEntry>, secrets: string[] = []) =>
    pushPlan(FILE, new Set(secrets), environment);

  test("a name nothing holds is written as new, uppercased, in the file's order", () => {
    expect(plan([], ["DB_PASSWORD"])).toEqual([
      {
        _tag: "Write",
        entry: { secret: false, name: envName("GREETING"), value: "1" },
        existing: false,
      },
      {
        _tag: "Write",
        entry: {
          secret: true,
          name: envName("DB_PASSWORD"),
          value: Redacted.make("2"),
        },
        existing: false,
      },
      {
        _tag: "Write",
        entry: { secret: false, name: envName("API_TOKEN"), value: "3" },
        existing: false,
      },
    ]);
  });

  test("a secret's value is wrapped in the plan: printing a plan shows nothing of it", () => {
    const steps = pushPlan(
      [{ key: "A_TOKEN", value: "CANARY-secret-value" }],
      new Set(["A_TOKEN"]),
      [],
    );
    expect(
      `${JSON.stringify(steps)}${Bun.inspect(steps, { depth: 12 })}`,
    ).not.toContain("CANARY-secret-value");
  });

  test("a name held by the same kind, in any spelling, is written as existing", () => {
    expect(
      plan([variable("Greeting"), secret("db_password")], ["DB_PASSWORD"]).map(
        (step) => [step._tag, step._tag === "Write" && step.existing],
      ),
    ).toEqual([
      ["Write", true],
      ["Write", true],
      ["Write", false],
    ]);
  });

  test("a name held by the other kind is skipped, in both directions, with what holds it", () => {
    expect(
      plan(
        [secret("GREETING"), variable("DB_PASSWORD")],
        ["DB_PASSWORD"],
      ).slice(0, 2),
    ).toEqual([
      {
        _tag: "Skip",
        name: envName("GREETING"),
        secret: false,
        heldAs: "Secret",
      },
      {
        _tag: "Skip",
        name: envName("DB_PASSWORD"),
        secret: true,
        heldAs: "Variable",
      },
    ]);
  });

  test("on a name held by both kinds the first entry of the environment decides", () => {
    // The environment's order: a secret `Greeting` sorts before a variable `GREETING`.
    const secretFirst = [secret("Greeting"), variable("GREETING")];
    expect(plan(secretFirst)[0]).toMatchObject({
      _tag: "Skip",
      heldAs: "Secret",
    });
    expect(plan(secretFirst, ["greeting"])[0]).toMatchObject({
      _tag: "Write",
      existing: true,
    });
    const variableFirst = [variable("GREETING"), secret("Greeting")];
    expect(plan(variableFirst)[0]).toMatchObject({
      _tag: "Write",
      existing: true,
    });
  });

  test("a secret is one whose key, as written, is among the secret keys", () => {
    expect(
      pushPlan([{ key: "token", value: "v" }], new Set(["TOKEN"]), [])[0],
    ).toMatchObject({ entry: { secret: false } });
  });
});
