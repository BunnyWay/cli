import { Data, Either } from "effect";
import type { CreatableKind } from "../../script/domain/script.ts";

/**
 * What a new project is cloned from: a template of the catalogue, or a
 * repository the person names. The difference matters once: a catalogue
 * template gives consent to install by itself (`catalogueConsent`), a
 * custom repository never does.
 */
export interface Template {
  readonly name: string;
  readonly description: string;
  /** What `git clone` is given. */
  readonly repository: string;
  /** The catalogue's kind for a catalogue template. For a custom repository, the guess made before the fetch: `--type`, else `standalone`; the project's kind is settled once its `bunny.jsonc` is read (`projectKind`). */
  readonly kind: CreatableKind;
  readonly origin: "catalogue" | "custom";
}

/** No template of the kind has that name. `available` lists the kind's templates. */
export class TemplateNotFound extends Data.TaggedError("TemplateNotFound")<{
  readonly name: string;
  readonly available: ReadonlyArray<string>;
}> {}

/** A template was named and a repository given: one project comes from one of them. */
export class TemplateConflict extends Data.TaggedError("TemplateConflict") {}

const catalogued = (
  kind: CreatableKind,
  name: string,
  description: string,
  repository: string,
): Template => ({ name, description, repository, kind, origin: "catalogue" });

const EMPTY = "Empty";

const CATALOGUE: ReadonlyArray<Template> = [
  catalogued(
    "standalone",
    EMPTY,
    "An empty Edge Script project",
    "https://github.com/BunnyWay/es-empty-script",
  ),
  catalogued(
    "standalone",
    "Return JSON",
    "A script that returns JSON responses",
    "https://github.com/BunnyWay/es-return-json",
  ),
  catalogued(
    "middleware",
    EMPTY,
    "An empty Edge Script project",
    "https://github.com/BunnyWay/es-empty-script",
  ),
  catalogued(
    "middleware",
    "Simple Middleware",
    "A simple middleware example",
    "https://github.com/BunnyWay/es-simple-middleware",
  ),
];

/** The catalogue's templates for a kind, in the order they are offered. */
export const templatesFor = (kind: CreatableKind): ReadonlyArray<Template> =>
  CATALOGUE.filter((template) => template.kind === kind);

const named = (kind: CreatableKind, name: string): Template | undefined =>
  templatesFor(kind).find(
    (template) => template.name.toLowerCase() === name.toLowerCase(),
  );

/** The kind's template of that name, without regard to case. */
export const templateNamed = (
  kind: CreatableKind,
  name: string,
): Either.Either<Template, TemplateNotFound> => {
  const found = named(kind, name);
  return found === undefined
    ? Either.left(
        new TemplateNotFound({
          name,
          available: templatesFor(kind).map((template) => template.name),
        }),
      )
    : Either.right(found);
};

/** The template a kind gets when none is chosen. Every kind has one. */
export const defaultTemplate = (kind: CreatableKind): Template => {
  const found = named(kind, EMPTY);
  if (found === undefined) throw new Error(`No default template for ${kind}`);
  return found;
};

/** The kind a project has when a repository is given and no kind is: whoever names a repository knows what is in it. */
export const CUSTOM_TEMPLATE_KIND: CreatableKind = "standalone";

// `owner/repo`, GitHub's shorthand. `./tpl` and `../tpl` match it too and become GitHub URLs: kept from the
// old command and pinned by a test.
const GITHUB_SHORTHAND = /^[\w.-]+\/[\w.-]+$/;

/** A repository the person names, as a template: a URL as given, or GitHub's `owner/repo` shorthand. */
export const customTemplate = (
  repository: string,
  kind: CreatableKind,
): Template => ({
  name: "Custom",
  description: "Custom template repository",
  repository: GITHUB_SHORTHAND.test(repository)
    ? `https://github.com/${repository}`
    : repository,
  kind,
  origin: "custom",
});
