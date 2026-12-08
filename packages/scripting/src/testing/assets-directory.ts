import { Effect, Either, Layer, Option, Stream } from "effect";
import {
  type AssetsDirectory,
  assetsDirectoryTextFrom,
  type ComponentKind,
  directoryNames,
} from "../storage/domain/assets-directory.ts";
import {
  LocalAssets,
  type LocalAssetsService,
} from "../storage/ports/local-assets.ts";
import { judgedDirectory } from "../storage/usecases/judged-directory.ts";

/**
 * An `AssetsDirectory` for a test that needs the value and not the
 * judging: `root` and `relative` as they are given, with nothing on any
 * machine looked at. It is made the one way one is made, by
 * `judgedDirectory`, over a port whose `inspect` answers a directory at
 * every component; the port's other operations are never reached.
 *
 * For tests only: it says a directory was judged that no one looked at.
 * It throws on a text the grammar refuses and on a root that is not
 * absolute.
 */
export const assetsDirectoryForTest = (
  root: string,
  relative: string,
): AssetsDirectory => {
  const text = Either.getOrThrow(assetsDirectoryTextFrom(relative));
  const agreeable: LocalAssetsService = {
    inspect: (_root, checked) => {
      const components: ComponentKind[] = [
        "directory",
        ...directoryNames(checked).map((): ComponentKind => "directory"),
      ];
      return Effect.succeed({
        components,
        real: Option.some(directoryNames(checked)),
      });
    },
    realPlace: () => Effect.dieMessage("assetsDirectoryForTest only inspects."),
    walk: () => Effect.dieMessage("assetsDirectoryForTest only inspects."),
    read: () => Stream.dieMessage("assetsDirectoryForTest only inspects."),
  };
  return Effect.runSync(
    Effect.provide(
      judgedDirectory(root, text, Option.none()),
      Layer.succeed(LocalAssets, agreeable),
    ),
  );
};
