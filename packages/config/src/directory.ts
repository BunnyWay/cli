/**
 * A local directory, listed and not read: what a `local: "directory"` field
 * holds (`LocalDirectory`), for the CLI's flags and for bunny.jsonc's deploy
 * alike, so both see the same files.
 */
import { type LocalDirectory, NEVER_READ } from "@bunny.net/domain";
import { Effect, FileSystem, Path } from "effect";

/**
 * Every file under `given`, its path relative to it (with `/`) and its size,
 * sorted. `.git` and `node_modules` are never walked. Symbolic links are
 * followed and listed in `links`, for an action that mustn't publish through
 * one. Fails with what went wrong as text.
 */
export const listDirectory = (given: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const files: Array<{ readonly path: string; readonly size: number }> = [];
    const links: Array<string> = [];
    const walk = (dir: string, prefix: string): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        for (const entry of yield* fs.readDirectoryEntries(dir)) {
          const at = path.join(dir, entry.name);
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.type === "SymbolicLink") links.push(rel);
          const info = yield* fs.stat(at);
          if (info.type === "Directory" && !NEVER_READ.has(entry.name)) yield* walk(at, rel);
          else if (info.type === "File") files.push({ path: rel, size: Number(info.size) });
        }
      });
    yield* walk(given, "").pipe(Effect.mapError((error) => `couldn't be read (${String(error)})`));

    const listed: LocalDirectory = {
      path: given,
      files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      ...(links.length > 0 ? { links: links.sort() } : {}),
    };
    return listed;
  });
