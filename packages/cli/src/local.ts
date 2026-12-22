/**
 * The live adapters of the local ports (`@bunny.net/domain`'s `kernel/ports`)
 * that need this machine, and how the CLI provides them to every action:
 *
 * - `processLive`: Effect's `ChildProcessSpawner` (Node's, from the runtime).
 *   A child never inherits the CLI's credentials unless the request asks.
 * - `browserLive`: the platform's opener (`open`, `xdg-open`, `start`), run
 *   through the `Process` port.
 * - `progressLive`: a line on stderr when someone's watching.
 * - `workspaceLive`: Effect's `FileSystem`, inside the working directory,
 *   writing through the same safe writer as `bunny.jsonc` and `.env`.
 * - `vaultLive` (`vault.ts`): saved connections, in the OS keychain through
 *   the `Process` port, else a file only you can read.
 *
 * `Git` is `gitOverProcess`, and `Probe` and `Web` are `probeHttp` and
 * `webHttp` over the run's transport, all from the domain: they need no
 * Node of their own. Tests
 * swap the whole set through `LocalEffects`, as they swap the transport.
 */

import { createHash } from "node:crypto";
import { writeFileSafely } from "@bunny.net/config";
import {
  Browser,
  BrowserFailed,
  browserPlanning,
  type Git,
  gitOverProcess,
  gitPlanning,
  insideWorkspace,
  LocalFile,
  LocalFileFailed,
  type LocalPlan,
  NEVER_READ,
  openable,
  Planning,
  type Probe,
  Process,
  ProcessFailed,
  type ProcessRequest,
  Progress,
  type ProgressService,
  probeHttp,
  processPlanning,
  remotePlanning,
  sqlPlanning,
  studioPlanning,
  terminalPlanning,
  type Vault,
  vaultPlanning,
  type Web,
  Workspace,
  WorkspaceFailed,
  webHttp,
  webPlanning,
  workspacePlanning,
} from "@bunny.net/domain";
import { Context, Duration, Effect, FileSystem, Layer, Path, type PlatformError, Redacted, Stream } from "effect";
import type { HttpClient } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { say } from "./output.ts";
import { vaultLive } from "./vault.ts";

/** Variables that hold the CLI's own credentials (see credentials.ts): a child gets them only when asked. */
export const CREDENTIAL_ENV: ReadonlyArray<string> = ["BUNNYNET_API_KEY", "BUNNY_API_KEY"];

/** A child's environment: the parent's without the CLI's credentials (unless asked), then what the request sets. */
export const childEnv = (
  parent: Readonly<Record<string, string | undefined>>,
  request: Pick<ProcessRequest, "env" | "credentials">,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && (request.credentials === true || !CREDENTIAL_ENV.includes(name))) env[name] = value;
  }
  return { ...env, ...request.env };
};

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => Stream.mkString(Stream.decodeText(stream));

/**
 * The run's API key, for a child that asks for it on stdin (`credentials:
 * "stdin"`). Set with the run's clients (`credentialLayer`); unset, such a
 * child can't be started.
 */
export const RunCredential = Context.Reference<Redacted.Redacted<string> | undefined>("bunny/cli/RunCredential", {
  defaultValue: () => undefined,
});

/** Programs, through Effect's spawner. A non-zero exit is a result; not being able to start is `ProcessFailed`. */
export const processLive: Layer.Layer<Process, never, ChildProcessSpawner.ChildProcessSpawner> = Layer.effect(
  Process,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const key = yield* RunCredential;
    const stdinOf = (request: ProcessRequest, io: string): Effect.Effect<ChildProcess.CommandInput, ProcessFailed> => {
      if (request.input !== undefined) {
        return Effect.succeed(Stream.make(new TextEncoder().encode(Redacted.value(request.input))));
      }
      if (request.credentials !== "stdin") return Effect.succeed(io === "interactive" ? "inherit" : "ignore");
      if (key === undefined) {
        return Effect.fail(
          new ProcessFailed({ command: request.command, reason: "it needs the API key, and this run has none" }),
        );
      }
      return Effect.succeed(Stream.make(new TextEncoder().encode(Redacted.value(key))));
    };
    return {
      run: (request) => {
        const io = request.io ?? "capture";
        // Shown output goes to stderr, so stdout stays the command's own (text or JSON); a shell gets the terminal.
        const shown = io === "capture" ? "pipe" : io === "stream" ? 2 : "inherit";
        return Effect.scoped(
          Effect.gen(function* () {
            const stdin = yield* stdinOf(request, io);
            const handle = yield* spawner.spawn(
              ChildProcess.make(request.command, [...request.args], {
                ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
                env: childEnv(process.env, request),
                extendEnv: false,
                stdin,
                stdout: shown,
                stderr: io === "stream" ? "inherit" : shown,
              }),
            );
            const [stdout, stderr, exitCode] = yield* Effect.all(
              [text(handle.stdout), text(handle.stderr), handle.exitCode],
              { concurrency: "unbounded" },
            );
            return { exitCode: Number(exitCode), stdout, stderr };
          }),
        ).pipe(
          Effect.mapError((error) =>
            error._tag === "ProcessFailed"
              ? error
              : new ProcessFailed({
                  command: request.command,
                  reason: error.message,
                  ...(error.reason._tag === "NotFound" ? { missing: true } : {}),
                }),
          ),
        );
      },
    };
  }),
);

/** How this platform opens a URL in the default browser. */
export const opener = (platform: string, url: string): ProcessRequest =>
  platform === "darwin"
    ? { command: "open", args: [url] }
    : platform === "win32"
      ? // `start`'s first quoted argument is a window title; the empty one keeps the URL from being taken as it.
        { command: "cmd", args: ["/c", "start", '""', url.replace(/&/g, "^&")] }
      : { command: "xdg-open", args: [url] };

/** The browser, through the platform's opener and the `Process` port. Only http(s) URLs. */
export const browserLive: Layer.Layer<Browser, never, Process> = Layer.effect(
  Browser,
  Effect.map(Process, (processes) => ({
    open: (url) =>
      Effect.gen(function* () {
        const href = yield* openable(url);
        const opened = yield* processes
          .run(opener(process.platform, href))
          .pipe(Effect.mapError((error) => new BrowserFailed({ url: href, reason: error.message })));
        if (opened.exitCode !== 0) {
          return yield* new BrowserFailed({ url: href, reason: `the opener exited with ${opened.exitCode}` });
        }
      }),
  })),
);

/** `1.5 GB`: a byte count for a person. */
export const bytes = (count: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = count;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
};

/** Waits, work moving on, and notes as lines on stderr, only when someone's watching (`say`). A dry run's plan says it instead. */
export const progressLive: ProgressService = {
  report: (event) => {
    switch (event._tag) {
      case "Noted":
        return say(event.message);
      case "Advanced": {
        const percent = event.total > 0 ? ` (${Math.floor((event.done / event.total) * 100)}%)` : "";
        const amount =
          event.unit === "bytes" ? `${bytes(event.done)} of ${bytes(event.total)}` : `${event.done} of ${event.total}`;
        return say(`${event.what}: ${amount}${percent}`);
      }
      case "Started":
        return say(`Waiting for ${event.what}...`);
      case "Polled":
        return Effect.void;
      case "Finished": {
        const took = Duration.format(Duration.millis(Math.round(event.elapsed / 100) * 100));
        return event.outcome === "ready"
          ? say(`Done waiting for ${event.what} (${took})`)
          : event.outcome === "timed-out"
            ? say(`Gave up waiting for ${event.what} after ${took}`)
            : Effect.void;
      }
    }
  },
};

/**
 * The working directory's files, through Effect's `FileSystem`. Every path
 * is checked to stay inside the working directory first; writes are atomic
 * and never follow a symbolic link out of it (`writeFileSafely`).
 */
export const workspaceLive: Layer.Layer<Workspace, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
  Workspace,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const failed = (at: string) => (error: { readonly message: string }) =>
      new WorkspaceFailed({ path: at, reason: error.message });
    const at = <A>(
      given: string,
      use: (clean: string) => Effect.Effect<A, { readonly message: string }>,
      root = false,
    ) => Effect.flatMap(insideWorkspace(given, root), (clean) => Effect.mapError(use(clean), failed(clean)));

    return {
      exists: (given) => at(given, (clean) => fs.exists(clean)),
      list: (given) =>
        at(
          given,
          (clean) =>
            Effect.flatMap(fs.exists(clean), (there) =>
              there ? Effect.map(fs.readDirectory(clean), (names) => [...names].sort()) : Effect.succeed([]),
            ),
          true,
        ),
      files: (given) =>
        at(
          given,
          (clean) =>
            Effect.gen(function* () {
              const found: Array<{ readonly path: string; readonly size: number }> = [];
              if (!(yield* fs.exists(clean))) return found;
              const walk = (dir: string, prefix: string): Effect.Effect<void, PlatformError.PlatformError> =>
                Effect.gen(function* () {
                  for (const entry of yield* fs.readDirectoryEntries(dir)) {
                    const full = path.join(dir, entry.name);
                    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
                    const info = yield* fs.stat(full);
                    if (info.type === "Directory" && !NEVER_READ.has(entry.name)) yield* walk(full, rel);
                    else if (info.type === "File") found.push({ path: rel, size: Number(info.size) });
                  }
                });
              yield* walk(clean, "");
              return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
            }),
          true,
        ),
      read: (given) =>
        at(given, (clean) =>
          Effect.flatMap(fs.exists(clean), (there) =>
            there ? fs.readFileString(clean) : Effect.succeed(undefined as string | undefined),
          ),
        ),
      write: (given, text, options) =>
        at(given, (clean) =>
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.dirname(clean), { recursive: true });
            yield* writeFileSafely(clean, text, {
              root: ".",
              ...(options?.private ? { mode: 0o600, exactMode: true } : {}),
            });
          }).pipe(Effect.provideService(Path.Path, path), Effect.provideService(FileSystem.FileSystem, fs)),
        ),
      remove: (given) => at(given, (clean) => fs.remove(clean, { recursive: true, force: true })),
    };
  }),
);

export type LocalLayer = Layer.Layer<
  Process | Git | Browser | Probe | Workspace | Web | LocalFile | Vault,
  never,
  ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient | FileSystem.FileSystem | Path.Path
>;

/**
 * A large local file, a range at a time: opened for each read and read at
 * its position, so only the range is ever in memory, and a file that
 * changed size since the stat is noticed rather than read short.
 */
export const localFileLive: Layer.Layer<LocalFile, never, FileSystem.FileSystem> = Layer.effect(
  LocalFile,
  Effect.map(FileSystem.FileSystem, (fs) => ({
    read: (given: string, offset: number, length: number) =>
      Effect.gen(function* () {
        const file = yield* fs.open(given, { flag: "r" });
        const buffer = new Uint8Array(length);
        let filled = 0;
        while (filled < length) {
          const read = yield* file.read(buffer.subarray(filled), { position: BigInt(offset + filled) });
          if (read === 0) break;
          filled += read;
        }
        return filled === length ? buffer : buffer.slice(0, filled);
      }).pipe(
        Effect.scoped,
        Effect.mapError((error) => new LocalFileFailed({ path: given, reason: error.message })),
      ),
    // Opened when the stream runs, read in Effect's default pieces (64 KiB).
    stream: (given: string) =>
      fs.stream(given).pipe(Stream.mapError((error) => new LocalFileFailed({ path: given, reason: error.message }))),
    sha256: (given: string) =>
      Effect.suspend(() => {
        const hash = createHash("sha256");
        return fs.stream(given).pipe(
          Stream.runForEach((piece) => Effect.sync(() => void hash.update(piece))),
          Effect.map(() => hash.digest("hex")),
          Effect.mapError((error) => new LocalFileFailed({ path: given, reason: error.message })),
        );
      }),
  })),
);

/** Every local port, live. */
export const localLive: LocalLayer = Layer.mergeAll(gitOverProcess, browserLive, vaultLive).pipe(
  Layer.provideMerge(processLive),
  Layer.merge(probeHttp),
  Layer.merge(webHttp),
  Layer.merge(workspaceLive),
  Layer.merge(localFileLive),
);

/** The run's local ports. Live in real runs; tests swap in the in-memory ones. */
export const LocalEffects = Context.Reference<LocalLayer>("bunny/cli/LocalEffects", { defaultValue: () => localLive });

/** Progress on stderr for everything the effect waits for. */
export const withProgress = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, Progress, progressLive);

/**
 * The local ports for a dry run, over the run's own: programs that change
 * nothing still run (git reading), others are recorded (git cloning); nothing
 * is opened; files are read, never changed; `Probe` only reads, so it's the
 * run's; SQL that only reads runs (over a read-only token), the rest is
 * recorded; web requests that change nothing are sent, the rest recorded;
 * and `wait` plans instead of polling.
 */
export const withLocalPlan = <A, E, R>(effect: Effect.Effect<A, E, R>, plan: LocalPlan) =>
  effect.pipe(
    Effect.provide(
      Layer.mergeAll(
        processPlanning(plan),
        gitPlanning(plan),
        browserPlanning(plan),
        workspacePlanning(plan),
        sqlPlanning(plan),
        webPlanning(plan),
        terminalPlanning(plan),
        remotePlanning(plan),
        vaultPlanning(plan),
        studioPlanning(plan),
      ),
    ),
    Effect.provideService(Planning, plan),
  );
