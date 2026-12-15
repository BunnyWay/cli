import { stat } from "node:fs/promises";
import { basename, posix } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { connectSandbox, parseRemoteRef } from "@/commands/sandbox/resolve.ts";
import {
  fromSdk,
  refuse,
  required,
  sandboxCommands,
} from "@/commands/sandbox/shared.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";

interface CpArgs {
  source: string;
  dest: string;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolve where a copied file lands. A trailing slash or an existing
 * directory destination means "into it", keeping the source filename.
 * The trailing-slash check comes first so it never probes the destination.
 */
export async function resolveCopyDest(
  dest: string,
  sourceName: string,
  isDir: (path: string) => Promise<boolean>,
): Promise<string> {
  return dest.endsWith("/") || (await isDir(dest))
    ? posix.join(dest, sourceName)
    : dest;
}

export const sandboxFilesCpLeaf = toLeaf(
  sandboxCommands.native<CpArgs>()({
    command: "cp <source> <dest>",
    describe: "Copy files between your machine and a sandbox.",
    examples: [
      [
        "$0 sandbox files cp ./app.js my-sandbox:/workplace/app.js",
        "Upload a file",
      ],
      [
        "$0 sandbox files cp ./app.js my-sandbox:app.js",
        "Upload (relative to workplace)",
      ],
      ["$0 sandbox files cp my-sandbox:out.log ./out.log", "Download a file"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const srcRemote = parseRemoteRef(args.source);
        const destRemote = parseRemoteRef(args.dest);
        if (srcRemote && destRemote)
          return yield* refuse(
            "Sandbox-to-sandbox copies are not supported. One side must be a local path.",
          );
        const ref = srcRemote ?? destRemote;
        if (!ref)
          return yield* refuse(
            "One path must reference a sandbox as <sandbox>:<path>.",
          );
        const sandbox = yield* fromLegacy(() =>
          connectSandbox(ref.sandbox, args.profile, args.apiKey, args.verbose),
        );
        return {
          ref,
          sandbox,
          uploading: Boolean(destRemote),
          source: args.source,
          dest: args.dest,
        };
      }),
    program: ({ ref, sandbox, uploading, source, dest }) =>
      Progress.step(uploading ? "Uploading..." : "Downloading...")(
        fromSdk(async () => {
          try {
            if (uploading) {
              const info = await stat(source).catch(() => null);
              if (!info) throw new UserError(`Local file not found: ${source}`);
              if (info.isDirectory())
                throw new UserError(
                  `${source} is a directory. Only single files can be copied.`,
                );
              const remotePath = await resolveCopyDest(
                ref.path,
                basename(source),
                async (path) =>
                  (await sandbox.stat(path))?.type === "directory",
              );
              const content = Buffer.from(await Bun.file(source).arrayBuffer());
              await sandbox.writeFiles([
                { path: remotePath, content, mode: info.mode & 0o777 },
              ]);
              return { from: source, to: `${ref.sandbox}:${remotePath}` };
            }
            const content = await sandbox.readFile(ref.path);
            if (content === null)
              throw new UserError(`File not found in sandbox: ${ref.path}`);
            const localPath = await resolveCopyDest(
              dest,
              basename(ref.path),
              isDirectory,
            );
            await Bun.write(localPath, content);
            return { from: `${ref.sandbox}:${ref.path}`, to: localPath };
          } finally {
            sandbox.disconnect();
          }
        }),
      ),
    render: ({ from, to }) =>
      Effect.flatMap(Output, (output) => output.log(`Copied ${from} -> ${to}`)),
    json: (copied) => copied,
    errors: {},
  }),
  {
    positionals: {
      source: required(
        positional.string("source", "Source path (local, or <sandbox>:<path>)"),
      ),
      dest: required(
        positional.string(
          "dest",
          "Destination path (local, or <sandbox>:<path>)",
        ),
      ),
    },
  },
);
