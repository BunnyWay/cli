import { Brand, Data, Either, Option } from "effect";
import { isInvisible } from "./invisible.ts";
import { folded } from "./sync-plan.ts";

/**
 * The assets directory as a project's configuration names it: a relative
 * text that passed the grammar. Not the directory itself: what is at that
 * path is not known yet, and only a judgment (`judged`, below, called by
 * the use case `judgedDirectory`) makes the value the walk takes.
 */
export type AssetsDirectoryText = string & Brand.Brand<"AssetsDirectoryText">;
const AssetsDirectoryText = Brand.nominal<AssetsDirectoryText>();

/** Why a configuration's text is not a path an assets directory may have. A reason, not a sentence: the command words it. */
export type DirectoryTextRefusal =
  | "empty"
  | "invisible-character"
  | "ill-formed"
  | "backslash"
  | "absolute"
  | "drive"
  | "parent"
  | "project-directory"
  | "trailing-dot-or-space";

const namesIn = (text: string): ReadonlyArray<string> =>
  text.split("/").filter((segment) => segment !== "" && segment !== ".");

/**
 * The grammar of an assets directory's text, or why the text is refused.
 *
 * On the text alone, with no path arithmetic, so that it decides the same
 * on every machine; it is the grammar a configuration's `main` has, but
 * for what names a directory:
 * - a character that is not seen is refused anywhere: the path is printed;
 * - text that is not well formed (a lone surrogate) is refused;
 * - a backslash is refused anywhere, since it is a separator on one system and part of a name on another;
 * - a leading `/` and a drive (`C:`) are refused: the path is relative to the project;
 * - a `..` segment is refused wherever it is, `a/../b` too;
 * - a text that names the project's own directory is refused (`.`, `./`): the configuration, the sources and the built script are there;
 * - a segment that ends with a dot or a space is refused: Windows drops them, so `".. "` would be `..` there;
 * - a leading `./`, a `.` segment, a doubled `/` and a trailing `/` are accepted, as is a name that starts with a dot.
 *
 * It looks at nothing on the machine.
 */
export const assetsDirectoryTextFrom = (
  text: string,
): Either.Either<AssetsDirectoryText, DirectoryTextRefusal> => {
  if (text === "") return Either.left("empty");
  if ([...text].some(isInvisible)) return Either.left("invisible-character");
  if (!text.isWellFormed()) return Either.left("ill-formed");
  if (text.includes("\\")) return Either.left("backslash");
  if (text.startsWith("/")) return Either.left("absolute");
  if (/^[A-Za-z]:/.test(text)) return Either.left("drive");
  if (text.split("/").includes("..")) return Either.left("parent");
  const names = namesIn(text);
  if (names.length === 0) return Either.left("project-directory");
  if (names.some((name) => name.endsWith(".") || name.endsWith(" "))) {
    return Either.left("trailing-dot-or-space");
  }
  return Either.right(AssetsDirectoryText(text));
};

/** The names of an assets directory's path, from the project's root down: the text's segments, without the empty ones and the `.` ones. Never empty. */
export const directoryNames = (
  relative: AssetsDirectoryText,
): ReadonlyArray<string> => namesIn(relative);

/** Whether a text is an absolute path of some system: a leading `/`, a drive with a separator, or a network share. On the text alone. */
export const isAbsoluteRoot = (text: string): boolean =>
  /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(text);

/**
 * The project's root as the text whose last name is the root's own: the
 * separators and the `.` segments at its end are dropped, so that a look
 * at it is a look at that name and a symbolic link there is seen as one.
 * With a separator or a `.` after it, the system follows the link and
 * answers for what it leads to.
 *
 * On the text alone. A root that starts with `/` has `/` for its
 * separator; any other (a drive, a network share) has `\` too. What is
 * left of a root that was nothing but separators and dots is the root
 * directory itself (`/`, `C:/`). A `..` segment is kept where it is: it
 * is not resolved here, and what is before the last name is followed.
 */
export const rootItself = (root: string): string => {
  const posix = root.startsWith("/");
  const kept = root.replace(
    posix ? /(?:\/+\.)*\/*$/ : /(?:[\\/]+\.)*[\\/]*$/,
    "",
  );
  if (kept === "") return posix ? "/" : root;
  // A drive alone names the drive's current directory, not its root.
  return /^[A-Za-z]:$/.test(kept) ? `${kept}/` : kept;
};

/**
 * The names of the directory of the file that is deployed, from the
 * project's root down, or none when the text is not the plain relative
 * form: names joined by one `/` each, and the empty text for the root
 * itself. Not plain, and so none: a leading `/`, a drive, a backslash, a
 * `.` or `..` segment, an empty segment (a doubled or a trailing `/`).
 *
 * Nothing is resolved or tidied here: a text that would have to be is one
 * the comparison with the assets directory cannot be trusted on.
 */
export const mainDirectoryNames = (
  text: string,
): Option.Option<ReadonlyArray<string>> => {
  if (text === "") return Option.some([]);
  if (text.includes("\\") || /^[A-Za-z]:/.test(text)) return Option.none();
  const names = text.split("/");
  return names.some((name) => name === "" || name === "." || name === "..")
    ? Option.none()
    : Option.some(names);
};

/**
 * Where a real path is against a real root: the names from the root down
 * to it, none of them for the root itself, and none at all when the path
 * is not the root or below it.
 *
 * Both are real paths as names: every symbolic link resolved, each name as
 * the file system holds it. So the names are compared as they are, and a
 * path typed through a link or in another case is placed where the file
 * is. The one rule of that place, for the adapter and the in-memory
 * implementation alike.
 */
export const placedBelow = (
  root: ReadonlyArray<string>,
  path: ReadonlyArray<string>,
): Option.Option<ReadonlyArray<string>> =>
  path.length >= root.length && root.every((name, at) => name === path[at])
    ? Option.some(path.slice(root.length))
    : Option.none();

/**
 * The directory of the deployed file in the plain relative form
 * (`mainDirectoryNames`), from the real place of the file
 * (`LocalAssets.realPlace`): its names but the last, joined by `/`. A name
 * that holds what the plain form refuses (a backslash) stays as it is, and
 * is refused by the rule (`main-not-placed`).
 */
export const mainDirectoryAt = (place: ReadonlyArray<string>): string =>
  place.slice(0, -1).join("/");

/** What is at one component of a path, looked at by its own name and never through a link. */
export type ComponentKind =
  /** A directory. */
  | "directory"
  /** A symbolic link, wherever it leads. */
  | "link"
  /** Something else: a file, a pipe, a socket, a device. */
  | "other"
  /** Nothing. */
  | "absent";

/**
 * What `LocalAssets.inspect` found on the way to an assets directory: the
 * project's root first, then each name of the relative path, in order.
 *
 * It ends at the first component that is not a directory: what is below a
 * link cannot be looked at without following it, and nothing is below
 * anything else.
 */
export interface DirectoryFacts {
  readonly components: ReadonlyArray<ComponentKind>;
  /**
   * Where the directory really is against where the root really is
   * (`placedBelow`): its names from the real root down, each as the file
   * system holds it. Learned only when every component is a directory, so
   * that no link from the root down is followed to learn it: what is
   * resolved is the root's parents and the spelling of each name. None
   * when a component is not a directory, or when it was not learned.
   */
  readonly real: Option.Option<ReadonlyArray<string>>;
}

/**
 * Why a path is not one an assets directory may have. `at` is the names
 * from the root down to the component the refusal is about, each a name
 * of the checked text; empty is the root itself.
 */
export type DirectoryRefusal =
  /** The directory of the deployed file was not given in the plain relative form, or where the assets directory really is was not learned, so whether the assets directory holds it cannot be said. The caller's to fix, not the configuration's. */
  | { readonly kind: "main-not-placed" }
  /** The directory is the one the deployed file is in, or holds it: the script's code would be uploaded as an asset. */
  | { readonly kind: "holds-main" }
  /** A component is a symbolic link. None is followed. */
  | { readonly kind: "link"; readonly at: ReadonlyArray<string> }
  /** A component is there and is not a directory. */
  | { readonly kind: "not-a-directory"; readonly at: ReadonlyArray<string> }
  /** A component is not there. */
  | { readonly kind: "absent"; readonly at: ReadonlyArray<string> };

/** The assets directory a configuration names may not be one. Nothing was walked and nothing was sent. */
export class AssetsDirectoryRefused extends Data.TaggedError(
  "AssetsDirectoryRefused",
)<{ readonly reason: DirectoryRefusal }> {}

/**
 * What one component refuses by its kind, `at` being the names down to
 * it: nothing for a directory, and a refusal for anything else. The
 * declared answer is what keeps the switch whole: a kind with no case
 * would end the function without one, which does not compile, so a new
 * kind is never read as a directory.
 */
const componentRefusal = (
  kind: ComponentKind,
  at: ReadonlyArray<string>,
): Option.Option<DirectoryRefusal> => {
  switch (kind) {
    case "directory":
      return Option.none();
    case "link":
      return Option.some({ kind: "link", at });
    case "other":
      return Option.some({ kind: "not-a-directory", at });
    case "absent":
      return Option.some({ kind: "absent", at });
  }
};

/**
 * **Every refusal of an assets directory**, in one place: none when the
 * directory is one the sync may read.
 *
 * - `mainDirectory` is the directory of the file that is deployed,
 *   relative to the same root, or none when that file is outside the
 *   root. **It is where the file really is against where the root really
 *   is** (`LocalAssets.realPlace`, `mainDirectoryAt`), not a path as it
 *   was typed: a file typed through a symbolic link or in another case is
 *   elsewhere than its text says. The assets directory is refused when it
 *   is that directory or one that holds it, by its names as the
 *   configuration has them or by its names as the file system holds them
 *   (`facts.real`): compared name by name, each under `folded`, which
 *   refuses more than a file system that keeps cases apart would. With a
 *   deployed file and no `facts.real`, though every component is a
 *   directory, it refuses with `main-not-placed`: facts that say too
 *   little accept nothing. The reverse is accepted: assets in a directory
 *   below the file's.
 *   **What a caller must pass**: the plain relative form
 *   (`mainDirectoryNames`), which is the names from the root down joined
 *   by one `/` each, and the empty text when the file is directly in the
 *   root. Anything else (an absolute path, a drive, a backslash, a `.` or
 *   `..` segment, a doubled or a trailing `/`) refuses with
 *   `main-not-placed`, before anything else is looked at: such a text
 *   compared name by name would say "does not hold it" of a directory
 *   that does, and the script's source would be uploaded. A caller that
 *   has the file as it was typed resolves it against the root first, and
 *   passes none only when the file is outside the root.
 * - Then the components, from the root down, the root included: the first
 *   that is a link, is absent or is not a directory refuses. A fact that
 *   is missing is read as absent, so facts that say too little accept
 *   nothing.
 *
 * It is pure: what is on the machine is in `facts`, gathered by the port.
 */
export const acceptableDirectory = (
  relative: AssetsDirectoryText,
  mainDirectory: Option.Option<string>,
  facts: DirectoryFacts,
): Option.Option<DirectoryRefusal> => {
  const names = directoryNames(relative);
  if (Option.isSome(mainDirectory)) {
    const placed = mainDirectoryNames(mainDirectory.value);
    if (Option.isNone(placed)) return Option.some({ kind: "main-not-placed" });
    const main = placed.value;
    // A name past the end of main's is compared with nothing, which no name equals: a directory below main's does not hold it.
    const holds = (directory: ReadonlyArray<string>): boolean =>
      directory.every((name, at) => folded(name) === folded(main[at] ?? ""));
    if (holds(names) || Option.exists(facts.real, holds)) {
      return Option.some({ kind: "holds-main" });
    }
  }
  // The root, then each name: one fact for each.
  for (let at = 0; at <= names.length; at += 1) {
    const refused = componentRefusal(
      facts.components[at] ?? "absent",
      names.slice(0, at),
    );
    if (Option.isSome(refused)) return refused;
  }
  // Every component is a directory, and where the directory really is was not learned: it cannot be held against the deployed file.
  if (Option.isSome(mainDirectory) && Option.isNone(facts.real)) {
    return Option.some({ kind: "main-not-placed" });
  }
  return Option.none();
};

/** Held by this module alone: a constructor that asks for it can be called from nowhere else. */
const made: unique symbol = Symbol("made by the storage domain");

/**
 * The directory a project's assets are read from: the project's root, an
 * absolute path of this machine, and the directory's path below it, as
 * the configuration names it. Only `judged` builds one, so one that exists
 * was looked at and refused by none of this file's rules.
 *
 * A class with a private field, and not an interface: a copy made by a
 * spread lacks the field and is not one, and an instance is frozen, so
 * the directory that was judged is the one that is walked. A copy the
 * compiler does not refuse (`Object.assign`, a cast, `any`) is refused
 * where it is spent: `planZoneSync` and `planAssets` ask `is` and die on
 * anything else, before anything is read or sent.
 */
export class AssetsDirectory {
  readonly #made = made;
  readonly root: string;
  readonly relative: AssetsDirectoryText;

  /** @internal */
  constructor(token: typeof made, root: string, relative: AssetsDirectoryText) {
    if (token !== this.#made) {
      throw new Error("An AssetsDirectory is made by judgedDirectory.");
    }
    this.root = root;
    this.relative = relative;
    Object.freeze(this);
  }

  /** Whether `value` came out of this class's constructor: a copy, however it was made, did not. */
  static is(value: unknown): value is AssetsDirectory {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * The assets directory, judged on the facts as just gathered, or why it
 * may not be one (`acceptableDirectory`). The only maker of an
 * `AssetsDirectory`, for the use case `judgedDirectory` and nothing else,
 * and not part of the package's entry: a command gets one from that use
 * case, which gathers the facts through the port. A relative `root` is
 * the caller's defect, as it is there, and throws.
 */
export const judged = (
  root: string,
  relative: AssetsDirectoryText,
  mainDirectory: Option.Option<string>,
  facts: DirectoryFacts,
): Either.Either<AssetsDirectory, DirectoryRefusal> => {
  if (!isAbsoluteRoot(root)) {
    throw new Error("An assets directory is judged under an absolute root.");
  }
  return Option.match(acceptableDirectory(relative, mainDirectory, facts), {
    onNone: () => Either.right(new AssetsDirectory(made, root, relative)),
    onSome: (refusal) => Either.left(refusal),
  });
};
