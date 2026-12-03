import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { Template } from "../domain/template.ts";
import type { TemplateSourceService } from "./template-source.ts";

/** A file every fetchable template of a subject holds, with this text. */
export const TEMPLATE_FILE = {
  path: "src/main.ts",
  text: "export default {};\n",
};

/** What a `TemplateSource` contract case is handed. */
export interface TemplateSourceSubject {
  readonly source: TemplateSourceService;
  /** A template that can be fetched, holding `TEMPLATE_FILE`. */
  readonly template: Template;
  /** A template whose repository cannot be fetched. */
  readonly unfetchable: Template;
  /** An absolute path where nothing is. */
  readonly free: string;
  /** An absolute path of a directory that holds a file `keep`, with the text `kept`. */
  readonly taken: string;
  /** An absolute path that is a symbolic link to nothing. */
  readonly dangling: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  readonly read: (path: string) => Effect.Effect<Option.Option<string>>;
  readonly exists: (path: string) => Effect.Effect<boolean>;
}

export const templateSourceContract = defineContract<TemplateSourceSubject>(
  "TemplateSource",
  {
    "fetch makes the directory from the template, and names both in the project it gives":
      (s) =>
        Effect.gen(function* () {
          const project = yield* s.source.fetch(s.template, s.free);
          expect(project.directory).toBe(s.free);
          expect(project.template).toEqual(s.template);
          expect(yield* s.read(s.join(s.free, TEMPLATE_FILE.path))).toEqual(
            Option.some(TEMPLATE_FILE.text),
          );
        }),

    "fetch refuses a directory that is already there, and leaves it as it was":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(
            s.source.fetch(s.template, s.taken),
          );
          expect(failure).toMatchObject({
            _tag: "DirectoryExists",
            directory: s.taken,
          });
          expect(yield* s.read(s.join(s.taken, "keep"))).toEqual(
            Option.some("kept"),
          );
          expect(yield* s.exists(s.join(s.taken, TEMPLATE_FILE.path))).toBe(
            false,
          );
        }),

    "fetch refuses a path where a link to nothing stands: something is there, and nothing is made through it":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(
            s.source.fetch(s.template, s.dangling),
          );
          expect(failure).toMatchObject({
            _tag: "DirectoryExists",
            directory: s.dangling,
          });
          expect(yield* s.exists(s.join(s.dangling, TEMPLATE_FILE.path))).toBe(
            false,
          );
        }),

    "a template that cannot be fetched is a failure, and no directory is left":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(
            s.source.fetch(s.unfetchable, s.free),
          );
          // Compared by tag: the words are git's, and differ by version.
          expect(failure._tag).toBe("TemplateFetchFailed");
          expect(yield* s.exists(s.free)).toBe(false);
        }),
  },
);
