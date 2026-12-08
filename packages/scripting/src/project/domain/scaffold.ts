import { Data, Option } from "effect";
import type { Template } from "./template.ts";

/** Held by this module alone: a constructor that asks for it can be called from nowhere else. */
const made: unique symbol = Symbol("made by the project domain");

/**
 * A directory `init` made, with the template it came from. Only a fetch
 * makes one, so whatever removes or rewrites files of a project can be
 * handed nothing else: not a path a person typed, not the working
 * directory.
 *
 * A class with a private field, and not an interface: a copy made by a
 * spread (`{ ...project, directory: other }`) lacks the field and is not
 * one, and an instance is frozen, so its directory is not changed in
 * place.
 *
 * The compiler does not refuse every copy: `Object.assign({}, project,
 * { directory })` type-checks, and so do a structured clone, a `Proxy`
 * and what goes through `any`. So whatever spends one of these values, a
 * use case or an adapter's writing method, asks `spent` first, which looks
 * for the private field and dies on a value that lacks it: a forged copy
 * is a bug in the caller, found where it would have done harm.
 */
export class FetchedProject {
  readonly #made = made;
  constructor(
    token: typeof made,
    /** Absolute. */
    readonly directory: string,
    readonly template: Template,
  ) {
    if (token !== this.#made) {
      throw new Error("a FetchedProject is made by a fetch");
    }
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static made(value: unknown): value is FetchedProject {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** For an adapter of `TemplateSource`, and nothing else: the package's entry does not export it. */
export const fetchedProject = (
  directory: string,
  template: Template,
): FetchedProject => new FetchedProject(made, directory, template);

/** The directory a project was to be made in is already there. Nothing was fetched. */
export class DirectoryExists extends Data.TaggedError("DirectoryExists")<{
  readonly directory: string;
}> {}

/** The template could not be fetched. `words` is what git said, which names the repository; an adapter redacts what it can recognise as a secret in them before it fails with this. */
export class TemplateFetchFailed extends Data.TaggedError(
  "TemplateFetchFailed",
)<{
  readonly words: string;
}> {}

export const PACKAGE_MANAGERS = ["bun", "pnpm", "yarn", "npm"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

/**
 * Consent to install one fetched project's dependencies, which runs the
 * template's install scripts. It carries its project, so a consent given
 * for one cannot be spent on another: a copy with another project is not
 * a consent, for the reason `FetchedProject` gives.
 */
export class InstallConsent {
  readonly #made = made;
  constructor(
    token: typeof made,
    readonly project: FetchedProject,
  ) {
    if (token !== this.#made) {
      throw new Error("an InstallConsent is given for a fetched project");
    }
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static made(value: unknown): value is InstallConsent {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** A catalogue template is installed without asking; a custom repository gives no consent of its own. */
export const catalogueConsent = (
  project: FetchedProject,
): Option.Option<InstallConsent> =>
  project.template.origin === "catalogue"
    ? Option.some(new InstallConsent(made, project))
    : Option.none();

/** The consent of a person who answered yes, or passed the flag that says so. */
export const givenConsent = (project: FetchedProject): InstallConsent =>
  new InstallConsent(made, project);

/**
 * The package manager an install will run, for a project there is consent
 * for. `lockfile` is the manager the template's lockfile names when it is
 * another one than the manager chosen.
 */
export class ManagerChoice {
  readonly #made = made;
  constructor(
    token: typeof made,
    readonly project: FetchedProject,
    readonly manager: PackageManager,
    readonly lockfile: Option.Option<PackageManager>,
  ) {
    if (token !== this.#made) {
      throw new Error("a ManagerChoice is made by chooseManager");
    }
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static made(value: unknown): value is ManagerChoice {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/** For `chooseManager`, and nothing else: the package's entry does not export it. */
export const managerChoice = (
  consent: InstallConsent,
  manager: PackageManager,
  lockfile: Option.Option<PackageManager>,
): ManagerChoice => new ManagerChoice(made, consent.project, manager, lockfile);

/** The lockfile each manager writes. Bun's first, so a template that ships two is installed with bun. */
const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
];

/** The manager a directory's lockfile names, given a way to ask whether a file of that name is in it. */
export const lockfileManagerAmong = (
  holds: (fileName: string) => boolean,
): Option.Option<PackageManager> =>
  Option.fromNullable(LOCKFILES.find(([name]) => holds(name))?.[1]);

/**
 * A `.gitignore`'s text once it ignores `entry`, or none when it needs no
 * change: the file already holds the entry's name (the entry without a
 * trailing slash) anywhere, a comment or a longer path included. The line
 * is added after a line break when the last line has none.
 */
export const ignoring = (
  existing: string,
  entry: string,
): Option.Option<string> =>
  existing.includes(entry.replace(/\/$/, ""))
    ? Option.none()
    : Option.some(
        `${existing}${existing === "" || existing.endsWith("\n") ? "" : "\n"}${entry}\n`,
      );

/**
 * `value` if it is one this module made; a defect otherwise. Called at the
 * moment a project, a consent or a choice is spent: before a file is
 * removed or written, a package manager is looked for, or an install is
 * run.
 */
export const spent = <
  A extends FetchedProject | InstallConsent | ManagerChoice,
>(
  value: A,
): A => {
  const genuine =
    FetchedProject.made(value) ||
    InstallConsent.made(value) ||
    ManagerChoice.made(value);
  // What a consent or a choice carries is spent with it.
  const carried =
    FetchedProject.made(value) || FetchedProject.made(value.project);
  if (!genuine || !carried) {
    throw new Error(
      "a project, a consent or a choice that the project domain did not make",
    );
  }
  return value;
};
