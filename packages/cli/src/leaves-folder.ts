import { Effect, FileSystem, Path } from "effect";

/** Whether a path in this folder is, once links are followed, somewhere else. */
export const leavesFolder = (given: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const outside = (from: string, to: string) => {
      const relative = path.relative(from, to);
      return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    };
    const here = path.resolve(".");
    if (outside(here, path.resolve(given))) return false;
    return outside(yield* fs.realPath(here), yield* fs.realPath(given));
  }).pipe(Effect.orElseSucceed(() => true));
