import { Effect, Either, type Option } from "effect";
import {
  type AssetsDirectory,
  AssetsDirectoryRefused,
  type AssetsDirectoryText,
  isAbsoluteRoot,
  judged,
} from "../domain/assets-directory.ts";
import type { AssetsUnreadable } from "../domain/local-failures.ts";
import { LocalAssets } from "../ports/local-assets.ts";

/**
 * The assets directory of a project, or why it may not be one.
 *
 * - `root` is the project's directory, absolute: a relative one is a
 *   defect of the caller, since it would be read against wherever the
 *   process happens to be.
 * - `text` is the configuration's text, already through the grammar
 *   (`assetsDirectoryTextFrom`).
 * - `mainDirectory` is the directory of the file that is deployed,
 *   relative to `root`, or none when that file is outside `root`. **It
 *   must be the plain relative form**: the names from `root` down joined
 *   by one `/` each, and the empty text when the file is directly in
 *   `root`. An absolute path, a drive, a backslash, a `.` or `..` segment
 *   and a doubled or trailing `/` are refused (`main-not-placed`): a
 *   caller that holds the file as it was typed resolves it against `root`
 *   first. None is accepted, and means only "outside `root`".
 *
 * It gathers what is on the machine (`LocalAssets.inspect`) and hands it
 * to the domain's `judged`, the one maker of an `AssetsDirectory`, which
 * holds every refusal (`acceptableDirectory`). It reads names only: no
 * file is opened, and nothing is sent.
 *
 * The root is looked at by its own name however it is spelled: a
 * separator or a `.` segment at its end is dropped before the look
 * (`rootItself`), so a root that is a symbolic link is refused in those
 * spellings too. The value holds the root as it was given.
 *
 * What it does not promise: that the directory is the same when it is
 * walked. The walk looks again at the directory's own name and refuses a
 * link there; a parent swapped for a link in between is followed.
 */
export const judgedDirectory = (
  root: string,
  text: AssetsDirectoryText,
  mainDirectory: Option.Option<string>,
): Effect.Effect<
  AssetsDirectory,
  AssetsDirectoryRefused | AssetsUnreadable,
  LocalAssets
> => {
  if (!isAbsoluteRoot(root)) {
    return Effect.dieMessage(
      "judgedDirectory was given a root that is not an absolute path.",
    );
  }
  return Effect.gen(function* () {
    const local = yield* LocalAssets;
    const facts = yield* local.inspect(root, text);
    const directory = judged(root, text, mainDirectory, facts);
    if (Either.isLeft(directory)) {
      return yield* Effect.fail(
        new AssetsDirectoryRefused({ reason: directory.left }),
      );
    }
    return directory.right;
  });
};
