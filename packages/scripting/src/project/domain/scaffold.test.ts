import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import {
  catalogueConsent,
  type FetchedProject,
  fetchedProject,
  givenConsent,
  type InstallConsent,
  ignoring,
  lockfileManagerAmong,
  type ManagerChoice,
  managerChoice,
  spent,
} from "./scaffold.ts";
import { customTemplate, defaultTemplate } from "./template.ts";

const catalogue = fetchedProject("/work/a", defaultTemplate("standalone"));
const custom = fetchedProject(
  "/work/b",
  customTemplate("example-org/tpl", "standalone"),
);

describe("the values only this module makes", () => {
  test("a catalogue template consents by itself, a custom repository does not, and a consent and a choice carry their project", () => {
    expect(Option.getOrThrow(catalogueConsent(catalogue)).project).toBe(
      catalogue,
    );
    expect(catalogueConsent(custom)).toEqual(Option.none());
    const consent = givenConsent(custom);
    expect(consent.project).toBe(custom);
    const choice = managerChoice(consent, "pnpm", Option.some("yarn"));
    expect([choice.project, choice.manager, choice.lockfile]).toEqual([
      custom,
      "pnpm",
      Option.some("yarn"),
    ]);
  });

  test("each is frozen: its project, directory and manager are not changed in place", () => {
    const consent = givenConsent(custom);
    const choice = managerChoice(consent, "bun", Option.none());
    for (const value of [catalogue, consent, choice]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(() => {
      (consent as { project: FetchedProject }).project = catalogue;
    }).toThrow();
  });

  test("a copy made by a spread is not one: a project cannot be pointed elsewhere, nor a consent or a choice at another project", () => {
    const consent = givenConsent(custom);
    const choice = managerChoice(consent, "bun", Option.none());
    // Each line is a compile error; the test fails to typecheck the day one of them is not.
    // @ts-expect-error a spread copy with another directory is not a FetchedProject
    const moved: FetchedProject = { ...catalogue, directory: "/elsewhere" };
    // @ts-expect-error nor one that claims to be of the catalogue
    const promoted: FetchedProject = {
      ...custom,
      template: catalogue.template,
    };
    // @ts-expect-error a consent given for one project is not a consent for another
    const respent: InstallConsent = { ...consent, project: catalogue };
    // @ts-expect-error nor is a choice a choice for another project or manager
    const redirected: ManagerChoice = {
      ...choice,
      project: catalogue,
      manager: "npm",
    };
    // @ts-expect-error and none is built from its fields
    const literal: InstallConsent = { project: custom };
    expect([moved, promoted, respent, redirected, literal]).toHaveLength(5);
  });
});

describe("spent: what the compiler lets through is refused where it would be used", () => {
  const consent = givenConsent(custom);
  const choice = managerChoice(consent, "bun", Option.none());

  test("what this module made is handed back as it is", () => {
    expect(spent(catalogue)).toBe(catalogue);
    expect(spent(consent)).toBe(consent);
    expect(spent(choice)).toBe(choice);
  });

  test("a copy made with Object.assign type-checks, and is refused: a project moved, a consent and a choice pointed at another project", () => {
    // No cast and no `any`: these three compile, which is why the check is at run time.
    const moved = Object.assign({}, catalogue, { directory: "/elsewhere" });
    const respent = Object.assign({}, consent, { project: catalogue });
    const redirected = Object.assign({}, choice, { manager: "npm" as const });
    for (const forged of [moved, respent, redirected]) {
      expect(() => spent(forged)).toThrow(
        "a project, a consent or a choice that the project domain did not make",
      );
    }
  });

  test("a prototype borrowed from the class, and a genuine consent carrying a forged project, are refused too", () => {
    const borrowed: FetchedProject = Object.create(
      Object.getPrototypeOf(catalogue),
      { directory: { value: "/elsewhere" } },
    );
    expect(() => spent(borrowed)).toThrow();
    // A consent can only be made for what is typed as a project, and a forged project is typed as one.
    const forgedProject = Object.assign({}, custom, {
      directory: "/elsewhere",
    });
    expect(() => spent(givenConsent(forgedProject))).toThrow();
  });
});

describe("lockfileManagerAmong", () => {
  const holding =
    (...names: ReadonlyArray<string>) =>
    (name: string) =>
      names.includes(name);

  test("each lockfile names its manager; none names none", () => {
    expect(lockfileManagerAmong(holding())).toEqual(Option.none());
    for (const [file, manager] of [
      ["bun.lock", "bun"],
      ["bun.lockb", "bun"],
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["package-lock.json", "npm"],
    ] as const) {
      expect(lockfileManagerAmong(holding(file))).toEqual(Option.some(manager));
    }
  });

  test("bun's wins when a template ships two", () => {
    expect(
      lockfileManagerAmong(holding("package-lock.json", "bun.lock")),
    ).toEqual(Option.some("bun"));
    expect(
      lockfileManagerAmong(holding("yarn.lock", "pnpm-lock.yaml")),
    ).toEqual(Option.some("pnpm"));
  });
});

describe("ignoring", () => {
  test("a line is added, after a line break when the last line has none; an empty file gets the line alone", () => {
    expect(ignoring("", ".bunny/")).toEqual(Option.some(".bunny/\n"));
    expect(ignoring("dist\n", ".bunny/")).toEqual(
      Option.some("dist\n.bunny/\n"),
    );
    expect(ignoring("dist", ".bunny/")).toEqual(Option.some("dist\n.bunny/\n"));
  });

  test("a file that already holds the entry's name anywhere needs no change, a comment or a longer path included", () => {
    for (const held of [
      ".bunny/\n",
      ".bunny\n",
      "# keep .bunny out\n",
      "src/.bunny-cache\n",
    ]) {
      expect([held, ignoring(held, ".bunny/")]).toEqual([held, Option.none()]);
    }
  });
});
