import { Effect, Either, Option } from "effect";
import {
  type AssetsDirectory,
  AssetsDirectoryRefused,
  type AssetsDirectoryText,
  isAbsoluteRoot,
  judged,
  mainDirectoryAt,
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
 * - `deployed` is the file that is deployed, as an absolute path of this
 *   machine, however it was typed or named: through a symbolic link, in
 *   another case, from elsewhere. Where it really is against where the
 *   root really is is asked of the port (`LocalAssets.realPlace`), and
 *   that place, never the path's text, is what the assets directory is
 *   held against. A relative one is a defect of the caller, as a
 *   relative root is. None is accepted, and means only that no file is
 *   deployed beside the assets.
 *
 * It gathers what is on the machine (`LocalAssets.inspect`) and hands it
 * to the domain's `judged`, the one maker of an `AssetsDirectory`, which
 * holds every refusal (`acceptableDirectory`). It reads names only: no
 * content is read, and nothing is sent. A deployed file that is not there
 * any more, or that cannot be looked at, is `AssetsUnreadable`.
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
  deployed: Option.Option<string>,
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
  if (Option.exists(deployed, (file) => !isAbsoluteRoot(file))) {
    return Effect.dieMessage(
      "judgedDirectory was given a deployed file that is not an absolute path.",
    );
  }
  return Effect.gen(function* () {
    const local = yield* LocalAssets;
    const facts = yield* local.inspect(root, text);
    // A root that is no directory is refused whatever is deployed, and has no real place to hold a file against: the file is placed only under a root that is one.
    const placed =
      facts.components[0] === "directory"
        ? yield* Effect.transposeMapOption(deployed, (file) =>
            local.realPlace(root, file),
          )
        : Option.none();
    // Outside the real root, the file has no directory the assets directory could hold.
    const mainDirectory = Option.map(Option.flatten(placed), mainDirectoryAt);
    const directory = judged(root, text, mainDirectory, facts);
    if (Either.isLeft(directory)) {
      return yield* Effect.fail(
        new AssetsDirectoryRefused({ reason: directory.left }),
      );
    }
    return directory.right;
  });
};
