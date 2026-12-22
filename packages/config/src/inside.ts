/** Paths bunny.jsonc gives: relative to it, and inside its directory once symbolic links are followed. */
import { Effect, FileSystem, Path } from "effect";

/**
 * `given` resolved against `root`, the directory of bunny.jsonc. Fails, as
 * text, when it's absolute or leads out of `root`, by `..` or through a link.
 * A path that doesn't exist resolves too: what reads it says so.
 */
export const insideProject = (root: string, given: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const outside = (from: string, to: string) => {
      const relative = path.relative(from, to);
      return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    };
    const resolved = path.resolve(root, given);
    const refused = `${given} isn't inside the project (${root})`;
    if (path.isAbsolute(given) || outside(path.resolve(root), resolved)) return yield* Effect.fail(refused);
    const real = yield* Effect.option(fs.realPath(resolved));
    if (real._tag === "Some") {
      const realRoot = yield* fs.realPath(root).pipe(Effect.mapError(() => refused));
      if (outside(realRoot, real.value)) return yield* Effect.fail(refused);
    }
    return resolved;
  });
