import { describe, expect, test } from "bun:test";
import { Either } from "effect";
import {
  customTemplate,
  defaultTemplate,
  templateNamed,
  templatesFor,
} from "./template.ts";

describe("the template catalogue", () => {
  test("each kind has its templates, in the order they are offered, all from the catalogue", () => {
    expect(templatesFor("standalone").map((t) => t.name)).toEqual([
      "Empty",
      "Return JSON",
    ]);
    expect(templatesFor("middleware").map((t) => t.name)).toEqual([
      "Empty",
      "Simple Middleware",
    ]);
    for (const kind of ["standalone", "middleware"] as const) {
      for (const template of templatesFor(kind)) {
        expect([template.kind, template.origin]).toEqual([kind, "catalogue"]);
        expect(template.repository).toMatch(
          /^https:\/\/github\.com\/BunnyWay\//,
        );
      }
    }
  });

  test("a template is found by name without regard to case, among its kind's only", () => {
    expect(
      Either.getOrThrow(templateNamed("middleware", "simple MIDDLEWARE")),
    ).toMatchObject({
      name: "Simple Middleware",
      repository: "https://github.com/BunnyWay/es-simple-middleware",
    });
    const missing = Either.flip(
      templateNamed("standalone", "Simple Middleware"),
    );
    expect(Either.getOrThrow(missing)).toMatchObject({
      _tag: "TemplateNotFound",
      name: "Simple Middleware",
      available: ["Empty", "Return JSON"],
    });
  });

  test("the default template of each kind is Empty", () => {
    expect(defaultTemplate("standalone").name).toBe("Empty");
    expect(defaultTemplate("middleware")).toMatchObject({
      name: "Empty",
      kind: "middleware",
    });
  });
});

describe("a custom template", () => {
  test("is named Custom, of the kind given, and not of the catalogue", () => {
    expect(
      customTemplate("https://example.com/me/tpl.git", "middleware"),
    ).toEqual({
      name: "Custom",
      description: "Custom template repository",
      repository: "https://example.com/me/tpl.git",
      kind: "middleware",
      origin: "custom",
    });
  });

  test("owner/repo is GitHub's shorthand; a URL, an SSH address and a deeper path are used as given", () => {
    const repository = (given: string) =>
      customTemplate(given, "standalone").repository;
    expect(repository("user/my-template")).toBe(
      "https://github.com/user/my-template",
    );
    expect(repository("user.name/repo_1.git")).toBe(
      "https://github.com/user.name/repo_1.git",
    );
    for (const given of [
      "https://github.com/user/my-template",
      "git@github.com:user/my-template.git",
      "/abs/path/to/tpl",
      "a/b/c",
      "tpl",
    ]) {
      expect(repository(given)).toBe(given);
    }
  });

  test("`./tpl` and `../tpl` match the shorthand and become GitHub URLs, as in the old command", () => {
    expect(customTemplate("./tpl", "standalone").repository).toBe(
      "https://github.com/./tpl",
    );
    expect(customTemplate("../tpl", "standalone").repository).toBe(
      "https://github.com/../tpl",
    );
  });
});
