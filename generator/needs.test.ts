/**
 * The generator's rules for what an action needs from the machine (`needs`
 * in the IR): what the overlay may say, what's derived, and that actions
 * sharing a handler agree.
 */
import { describe, expect, test } from "vitest";
import { checkHandlerNeeds, checkNeeds } from "./needs.ts";

describe("an action's needs", () => {
  test("a local field adds local-files; the rest come in the IR's order", () => {
    expect(checkNeeds("a", { needs: ["probe", "git"], fields: [{ local: "directory" }] })).toEqual([
      "local-files",
      "git",
      "probe",
    ]);
    expect(checkNeeds("a", { fields: [{ local: "file" }] })).toEqual(["local-files"]);
    expect(checkNeeds("a", { fields: [{}] })).toEqual([]);
    expect(checkNeeds("a", { fields: [{}], writes: "files" })).toEqual(["local-files"]);
  });

  test("local-files isn't written by hand, and nothing twice", () => {
    expect(() => checkNeeds("sites.deploy", { needs: ["local-files"], fields: [{ local: "directory" }] })).toThrow(
      'sites.deploy.needs: "local-files" comes from a field with "local" or from "writes"; don\'t list it',
    );
    expect(() => checkNeeds("a", { needs: ["git", "git"], fields: [] })).toThrow("names a capability twice");
  });

  test("actions sharing a handler need the same, since it's typed by them", () => {
    expect(() =>
      checkHandlerNeeds([
        { where: "x.one", handler: "h", needs: ["git"] },
        { where: "x.two", handler: "h", needs: ["git"] },
        { where: "y", handler: "other" },
      ]),
    ).not.toThrow();
    expect(() =>
      checkHandlerNeeds([
        { where: "x.one", handler: "h", needs: ["git"] },
        { where: "x.two", handler: "h" },
      ]),
    ).toThrow('x.two needs [], but x.one needs [git], and both run "h"');
  });
});
