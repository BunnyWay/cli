import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import {
  isPlainFileName,
  PLAIN_FILE_LIMIT,
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
  PROJECT_STATE_DIRECTORY,
  UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { SCRIPT_LINK_FILE } from "../domain/link.ts";
import {
  directoriesBelow,
  NESTED_BUDGET,
  type NestedEntry,
  type NestedFile,
  type NestedWalk,
  nestedRead,
} from "../domain/nested.ts";
import { type FetchedProject, ignoring, spent } from "../domain/scaffold.ts";
import type { ProjectFilesService } from "../ports/project-files.ts";
import { landingPath } from "./landing.ts";

const GITIGNORE = ".gitignore";

/** Whether anything is at `path`, a link that leads nowhere included. */
const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

// Not followed at the name, not waited for, never a controlling terminal. A system without a flag has zero for it: there the look at the name before the open is what holds.
const READ_PLAIN =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0) |
  (constants.O_NOCTTY ?? 0);

/** The entries of a directory by their own names, a link as a link; none when it cannot be listed. */
const entriesOf = (directory: string): ReadonlyArray<NestedEntry> => {
  try {
    return readdirSync(directory, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      kind: entry.isSymbolicLink()
        ? "link"
        : entry.isDirectory()
          ? "directory"
          : entry.isFile()
            ? "file"
            : "other",
    }));
  } catch {
    return [];
  }
};

/** Whether `path` itself is a real directory, not a link to one. */
const isRealDirectory = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** What a read below the project gave: the text and its size in bytes, nothing to read, or a file over what remains of the budget. */
type BelowRead =
  | { readonly kind: "text"; readonly text: string; readonly bytes: number }
  | { readonly kind: "pass" }
  | { readonly kind: "stop" };

const PASS: BelowRead = { kind: "pass" };
const STOP: BelowRead = { kind: "stop" };

/**
 * The text of a plain file of at most `limit` bytes when `left` bytes of
 * the walk's budget remain; a pass for anything else, or for what cannot
 * be read; a stop for a file over what remains (`nestedRead`, judged on
 * the name's size, the descriptor's and the bytes read). Looked at by its
 * own name first, then opened without following a link at the name and
 * without waiting, and judged again on the descriptor; at most one byte
 * past the bound is read.
 *
 * Held by reading only, as no test can stage them (there is no seam for the
 * open or the read): `O_NONBLOCK`, for a FIFO put at the name between the
 * look and the open, and the re-check of a file that grew past the bound
 * after the `fstat`. A FIFO already at the name is passed over by the look,
 * and that is held on disk (`adapters.test.ts`).
 */
const plainRead = (path: string, limit: number, left: number): BelowRead => {
  const judged = (size: number): Option.Option<BelowRead> => {
    switch (nestedRead(size, limit, left)) {
      case "pass":
        return Option.some(PASS);
      case "stop":
        return Option.some(STOP);
      case "read":
        return Option.none();
    }
  };
  try {
    const looked = lstatSync(path);
    if (!looked.isFile()) return PASS;
    const byName = judged(looked.size);
    if (Option.isSome(byName)) return byName.value;
    const descriptor = openSync(path, READ_PLAIN);
    try {
      const opened = fstatSync(descriptor);
      if (!opened.isFile()) return PASS;
      const byDescriptor = judged(opened.size);
      if (Option.isSome(byDescriptor)) return byDescriptor.value;
      const buffer = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < buffer.length) {
        const read = readSync(
          descriptor,
          buffer,
          length,
          buffer.length - length,
          null,
        );
        if (read === 0) break;
        length += read;
      }
      return Option.getOrElse(judged(length), () => ({
        kind: "text" as const,
        text: buffer.subarray(0, length).toString("utf-8"),
        bytes: length,
      }));
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return PASS;
  }
};

/** A turn of the event loop, where a signal's handler runs: an interrupt sent by Ctrl-C reaches the walk here. */
const turn = Effect.async<void>((resume) => {
  const handle = setImmediate(() => resume(Effect.void));
  return Effect.sync(() => clearImmediate(handle));
});

/**
 * `ProjectFiles` on the file system. `rmSync` removes a symbolic link as a
 * link, whatever it points at, which is what `strip` and `discard` promise.
 * A file-system error is a defect: nothing here is expected to fail on a
 * directory that was made a moment before. So is a project this package's
 * domain did not make (`spent`): nothing is removed or written for one.
 */
export const fsProjectFiles: ProjectFilesService = {
  exists: (path) => Effect.sync(() => present(path)),
  strip: (given, names) =>
    Effect.suspend(() => {
      const project = spent(given);
      const unsafe = names.find((name) => !isPlainFileName(name));
      if (unsafe !== undefined) {
        return Effect.fail(
          new UnsafeProjectPath({ path: join(project.directory, unsafe) }),
        );
      }
      return Effect.sync(() => {
        for (const name of names) {
          rmSync(join(project.directory, name), {
            recursive: true,
            force: true,
          });
        }
      });
    }),
  discard: (given) =>
    Effect.sync(() =>
      rmSync(spent(given).directory, { recursive: true, force: true }),
    ),
  hasPackageJson: (project) =>
    Effect.sync(() => existsSync(join(project.directory, "package.json"))),
  ignore: (given, entry) =>
    Effect.suspend(() => {
      const project = spent(given);
      const path = join(project.directory, GITIGNORE);
      const landing = landingPath(path);
      if (!landing.startsWith(`${landingPath(project.directory)}${sep}`)) {
        return Effect.fail(new UnsafeProjectPath({ path }));
      }
      return Effect.sync(() => {
        const existing = existsSync(landing)
          ? readFileSync(landing, "utf-8")
          : "";
        const text = ignoring(existing, entry);
        if (Option.isSome(text)) writeFileSync(landing, text.value);
      });
    }),
  filesBelow: <A>(
    given: FetchedProject,
    judge: (file: NestedFile) => Option.Option<A>,
  ): Effect.Effect<NestedWalk<A>> =>
    Effect.gen(function* () {
      const project = spent(given);
      const found: A[] = [];
      let left = NESTED_BUDGET;
      for (const directory of directoriesBelow(
        project.directory,
        join,
        entriesOf,
      )) {
        yield* turn;
        const state = join(directory, PROJECT_STATE_DIRECTORY);
        const names: ReadonlyArray<
          readonly [NestedFile["kind"], string, number]
        > = [
          [
            "config",
            join(directory, PROJECT_CONFIG_FILE),
            PROJECT_CONFIG_READ_LIMIT,
          ],
          ...(isRealDirectory(state)
            ? [
                [
                  "link",
                  join(state, SCRIPT_LINK_FILE),
                  PLAIN_FILE_LIMIT,
                ] as const,
              ]
            : []),
        ];
        for (const [kind, path, limit] of names) {
          const read = plainRead(path, limit, left);
          switch (read.kind) {
            case "stop":
              return { found, cut: true };
            case "pass":
              continue;
            case "text": {
              left -= read.bytes;
              const judged = judge({ kind, path, directory, text: read.text });
              if (Option.isSome(judged)) found.push(judged.value);
              continue;
            }
          }
          // Every case above leaves the loop's turn, so a read with no case would arrive here, and it does not compile.
          read satisfies never;
        }
      }
      return { found, cut: false };
    }),
};
