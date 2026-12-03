import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  type ProjectDirectorySubject,
  projectDirectoryContract,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect, Option, type Scope } from "effect";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { liveProjectDirectory } from "./project-directory.ts";

const onDisk: Effect.Effect<ProjectDirectorySubject, never, Scope.Scope> =
  Effect.map(temporaryDirectory("project-directory"), (sandbox) => {
    const root = join(sandbox, "project");
    const nested = join(root, "packages", "app");
    const outside = join(sandbox, "elsewhere");
    const sibling = join(sandbox, "project-backup");
    mkdirSync(nested, { recursive: true });
    mkdirSync(outside, { recursive: true });
    return {
      projects: liveProjectDirectory(() => nested),
      root,
      nested,
      outside,
      sibling,
      relative,
      join,
      plantFile: (path, content, mode) =>
        Effect.sync(() => {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, content);
          chmodSync(path, mode);
        }),
      plantLink: (path, target) =>
        Effect.sync(() => {
          mkdirSync(dirname(path), { recursive: true });
          symlinkSync(target, path);
        }),
      inspect: (path) =>
        Effect.sync(() =>
          existsSync(path)
            ? Option.some({
                content: readFileSync(path, "utf-8"),
                mode: statSync(path).mode & 0o777,
              })
            : Option.none(),
        ),
    };
  });

runContract(projectDirectoryContract, { "on disk": onDisk });
