import { lstatSync } from "node:fs";
import type { ProcessRunnerService } from "@bunny.net/effect-kit";
import { redactText } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import {
  DirectoryExists,
  fetchedProject,
  TemplateFetchFailed,
} from "../domain/scaffold.ts";
import type { TemplateSourceService } from "../ports/template-source.ts";

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * `TemplateSource` over `git clone`, the newest commit only. Git removes
 * the directory it made when it cannot fetch the repository, and leaves
 * one it did not make, so nothing is removed here. A clone that fetched
 * and whose checkout then fails leaves the directory, with its `.git`:
 * that too is git's, kept from the command this replaces, and a second
 * run then finds the directory there. The repository follows `--`: one that
 * begins with a dash is a repository, never an option.
 *
 * Git's words on a failure name the repository. Git strips a URL's user
 * and password from them itself; a token in the URL's query is not its to
 * know, so the words pass the kit's text redaction before they leave.
 */
export const gitTemplateSource = (
  runner: ProcessRunnerService,
): TemplateSourceService => ({
  fetch: (template, directory) =>
    Effect.gen(function* () {
      if (present(directory)) {
        return yield* Effect.fail(new DirectoryExists({ directory }));
      }
      const clone = yield* runner.run([
        "git",
        "clone",
        "--depth",
        "1",
        "--",
        template.repository,
        directory,
      ]);
      if (clone.exitCode !== 0) {
        return yield* Effect.fail(
          new TemplateFetchFailed({ words: redactText(clone.stderr.trim()) }),
        );
      }
      return fetchedProject(directory, template);
    }),
});
