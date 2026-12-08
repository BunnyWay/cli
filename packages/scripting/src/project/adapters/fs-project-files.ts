import {
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { isPlainFileName, UnsafeProjectPath } from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { ignoring, spent } from "../domain/scaffold.ts";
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
};
