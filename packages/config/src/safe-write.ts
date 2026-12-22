/**
 * How the CLI writes files in a project (`.env`, `bunny.jsonc`):
 *
 * - Atomically: a temporary file beside the target, then a rename, so a
 *   crash never leaves half a file.
 * - Never through a symbolic link that leads out of the project.
 * - New files get `mode` (`.env` is `0o600`); existing files keep theirs,
 *   unless the write asks for `exactMode` (a file about to hold a secret).
 * - Text or bytes (`storage files download` writes what it fetched). With
 *   `makeDirectories`, missing parent folders are made first.
 */
import { Data, Effect, FileSystem, Option, Path } from "effect";
import type { PlatformError } from "effect/PlatformError";

export class UnsafeWrite extends Data.TaggedError("UnsafeWrite")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message() {
    return `Refusing to write ${this.path}: ${this.reason}`;
  }
}

export interface SafeWriteOptions {
  /** Mode for a file that doesn't exist yet. */
  readonly mode?: number;
  /** A symlink may only resolve inside this directory. Default: the target's directory. */
  readonly root?: string;
  /** Apply `mode` to an existing file too: the content holds a secret, so a looser mode mustn't survive. */
  readonly exactMode?: boolean;
  /** Make the target's missing parent folders first (a download into `out/a/b.txt`). */
  readonly makeDirectories?: boolean;
}

/** What a write did to the file's permissions. `previousMode` is set only when an existing file's mode changed. */
export interface SafeWriteResult {
  readonly mode?: number;
  readonly previousMode?: number;
}

export const writeFileSafely = (
  target: string,
  content: string | Uint8Array,
  options: SafeWriteOptions = {},
): Effect.Effect<SafeWriteResult, UnsafeWrite | PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const absolute = path.resolve(target);
    const root = path.resolve(options.root ?? path.dirname(absolute));
    const unsafe = (reason: string) => new UnsafeWrite({ path: target, reason });

    let destination = absolute;
    if (Option.isSome(yield* Effect.option(fs.readLink(absolute)))) {
      const real = yield* fs.realPath(absolute).pipe(Effect.mapError(() => unsafe("it's a broken symbolic link")));
      const realRoot = yield* fs.realPath(root).pipe(Effect.orElseSucceed(() => root));
      if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) {
        return yield* unsafe("it's a symbolic link leading outside the project");
      }
      destination = real;
    }

    if (options.makeDirectories) yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
    const existing = yield* Effect.option(fs.stat(destination));
    if (Option.isSome(existing) && existing.value.type !== "File") return yield* unsafe("it isn't a file");
    const current = Option.isSome(existing) ? existing.value.mode & 0o777 : undefined;
    const mode = current !== undefined && !(options.exactMode && options.mode !== undefined) ? current : options.mode;

    const temporary = `${destination}.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    yield* Effect.gen(function* () {
      const fileMode = mode === undefined ? {} : { mode };
      yield* typeof content === "string"
        ? fs.writeFileString(temporary, content, fileMode)
        : fs.writeFile(temporary, content, fileMode);
      // The umask can loosen a mode given at creation; set it exactly.
      if (mode !== undefined) yield* fs.chmod(temporary, mode);
      yield* fs.rename(temporary, destination);
    }).pipe(Effect.onError(() => fs.remove(temporary).pipe(Effect.ignore)));

    return {
      ...(mode === undefined ? {} : { mode }),
      ...(current !== undefined && mode !== current ? { previousMode: current } : {}),
    };
  });
