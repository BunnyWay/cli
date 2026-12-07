import { Brand, Data, type Option } from "effect";
import type { AssetPath, ShownName } from "./asset-path.ts";

/** The directory a project's assets are read from, as an absolute path of this machine. */
export type AssetsDirectory = string & Brand.Brand<"AssetsDirectory">;
const AssetsDirectory = Brand.nominal<AssetsDirectory>();

/**
 * The assets directory from its absolute path. It says only what the
 * value is for: what the directory may be within a project is the next
 * stage's to decide, and nothing is looked at here.
 */
export const assetsDirectoryFrom = (absolute: string): AssetsDirectory =>
  AssetsDirectory(absolute);

/** How many files a walk reads, at most. */
export const LOCAL_FILES_LIMIT = 10_000;

const CODE = /^[A-Z0-9_]{1,40}$/;

/**
 * The system's code for a refusal, as a failure may carry it: a word of
 * capitals, digits and underscores of at most 40 characters, or `UNKNOWN`
 * for anything else. Bounded as the storage client bounds its own, so
 * that nothing a file system or a runtime put in an error reaches a line
 * of output.
 */
export const boundedCode = (code: unknown): string =>
  typeof code === "string" && CODE.test(code) ? code : "UNKNOWN";

/**
 * What reading the assets directory fails with. Every path in one is made
 * of checked segments, relative to the directory; none is the directory
 * itself. **None keeps a cause.**
 */

/** The directory, or something in it, could not be read: with the system's code, bounded. */
export class AssetsUnreadable extends Data.TaggedError("AssetsUnreadable")<{
  readonly path: Option.Option<AssetPath>;
  readonly code: string;
}> {}

/** A symbolic link, at the directory's own name or below it. None is followed, wherever it leads. */
export class AssetLinkRefused extends Data.TaggedError("AssetLinkRefused")<{
  readonly path: Option.Option<AssetPath>;
}> {}

/** Something that is neither a file, a directory nor a link: a pipe, a socket, a device. */
export class AssetNotAFile extends Data.TaggedError("AssetNotAFile")<{
  readonly path: AssetPath;
}> {}

/** The directory holds more files than a walk reads. */
export class AssetsTooMany extends Data.TaggedError("AssetsTooMany") {}

/** A name the sync owns that is not one segment of a path. */
export class AssetNameRefused extends Data.TaggedError("AssetNameRefused")<{
  /** The directory the name is in; none is the assets directory. */
  readonly directory: Option.Option<AssetPath>;
  /** The name, bounded and escaped. */
  readonly name: ShownName;
}> {}

/** A file is shorter than it was when it was walked. */
export class AssetChanged extends Data.TaggedError("AssetChanged")<{
  readonly path: AssetPath;
}> {}

export type AssetsFailure =
  | AssetsUnreadable
  | AssetLinkRefused
  | AssetNotAFile
  | AssetsTooMany
  | AssetNameRefused
  | AssetChanged;
