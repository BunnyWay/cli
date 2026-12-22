/**
 * The port to a sandbox's shell and files: `bunny sandbox exec`, `ssh` and
 * `files`. A sandbox is a Magic Containers app running an SSH server on an
 * Anycast port, whose root password is the agent token in its container's
 * variables (`AGENT_TOKEN`), as the released CLI and `@bunny.net/sandbox`
 * make one.
 *
 * The adapter reaches the sandbox: it reads the app (through the API, with
 * the run's credential) for its SSH address and token, connects, and keeps
 * both to itself. A use case names the app and gets a command's exit code,
 * a shell, or files: the token never reaches it, a plan, a result or
 * `--verbose`, and a remote command never gets the account key.
 *
 * | Adapter              | For                                                                  |
 * | -------------------- | -------------------------------------------------------------------- |
 * | live (`packages/cli`)| SSH and SFTP (`ssh2`), the host's key pinned on first use            |
 * | `remotePlanning`     | `--dry-run`: reads (listing) pass, the rest `would …`                |
 * | `remoteInMemory`     | Tests: a sandbox's files and commands, and this machine's files      |
 */
import type { ApiError } from "@bunny.net/catalogue";
import { Context, Data, Effect, Layer } from "effect";
import type { LocalPlan } from "./plan.ts";

/** Which sandbox: its app (by id), and its name for messages. */
export interface RemoteTarget {
  readonly app: string;
  readonly sandbox: string;
}

/** One entry of a directory in the sandbox. */
export interface RemoteEntry {
  readonly name: string;
  readonly type: "file" | "directory" | "symlink" | "other";
  /** Bytes. */
  readonly size: number;
  /** Unix permission bits. */
  readonly mode: number;
}

/** A command to run, as words: run in `cwd`, with `env` set for it alone. */
export interface RemoteCommand {
  readonly command: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/** What a command did: its exit code, and what it printed (shown as it came, when someone's watching). */
export interface RemoteResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** A copy's end: where it landed, and how many bytes went. */
export interface Copied {
  readonly path: string;
  readonly bytes: number;
}

/** The sandbox couldn't be reached or used: not running yet, no SSH address, a host key that changed, a missing file. */
export class RemoteFailed extends Data.TaggedError("RemoteFailed")<{
  readonly reason: string;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export interface RemoteService {
  /** Run a command to its end. Its output is shown on this terminal as it comes, when someone's watching. */
  readonly exec: (target: RemoteTarget, command: RemoteCommand) => Effect.Effect<RemoteResult, RemoteFailed | ApiError>;
  /** A login shell in `cwd` on this terminal, until it exits: its exit code. */
  readonly shell: (
    target: RemoteTarget,
    session: Omit<RemoteCommand, "command">,
  ) => Effect.Effect<{ readonly exitCode: number }, RemoteFailed | ApiError>;
  /** A directory's entries, by name; `undefined` when there's no such directory. */
  readonly list: (
    target: RemoteTarget,
    path: string,
  ) => Effect.Effect<ReadonlyArray<RemoteEntry> | undefined, RemoteFailed | ApiError>;
  /** Copy a file on this machine to `remote`: into it, keeping the name, when it's a directory or ends in `/`. */
  readonly upload: (
    target: RemoteTarget,
    local: string,
    remote: string,
  ) => Effect.Effect<Copied, RemoteFailed | ApiError>;
  /** Copy a file in the sandbox to `local` here: into it, keeping the name, when it's a directory or ends in `/`. */
  readonly download: (
    target: RemoteTarget,
    remote: string,
    local: string,
  ) => Effect.Effect<Copied, RemoteFailed | ApiError>;
}

export class Remote extends Context.Service<Remote, RemoteService>()("@bunny.net/domain/Remote") {}

/** Single-quoted for a POSIX shell. */
export const shellWord = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * The line a sandbox's shell runs for a command: into its directory, its
 * variables set for it alone, the words quoted. What every adapter sends.
 */
export const remoteLine = (command: RemoteCommand) =>
  [
    `cd ${shellWord(command.cwd)} &&`,
    ...Object.entries(command.env).map(([key, value]) => `${key}=${shellWord(value)}`),
    ...command.command.map(shellWord),
  ].join(" ");

/** How a plan names a command: its words, never its variables' values. */
const described = (command: ReadonlyArray<string>) => command.join(" ");

/**
 * The port for a dry run, over the one it wraps: a listing still reads
 * (it changes nothing); a command, a shell and a copy are recorded and not
 * made. A command planned exits 0.
 */
export const remotePlanning = (plan: LocalPlan): Layer.Layer<Remote, never, Remote> =>
  Layer.effect(
    Remote,
    Effect.map(Remote, (through) => ({
      ...through,
      exec: (target, command) =>
        Effect.sync(() => {
          plan.steps.push(`would run \`${described(command.command)}\` in sandbox ${target.sandbox}`);
          return { exitCode: 0, stdout: "", stderr: "" };
        }),
      shell: (target) =>
        Effect.sync(() => {
          plan.steps.push(`would open a shell in sandbox ${target.sandbox}`);
          return { exitCode: 0 };
        }),
      upload: (target, local, remote) =>
        Effect.sync(() => {
          plan.steps.push(`would copy ${local} to ${target.sandbox}:${remote}`);
          return { path: remote, bytes: 0 };
        }),
      download: (target, remote, local) =>
        Effect.sync(() => {
          plan.steps.push(`would copy ${target.sandbox}:${remote} to ${local}`);
          return { path: local, bytes: 0 };
        }),
    })),
  );

/** A sandbox for tests: its files, how it answers a command, and this machine's files. */
export interface RemoteScript {
  /** The sandbox's files by absolute path, and its directories. */
  readonly files?: Map<string, Uint8Array>;
  readonly dirs?: Set<string>;
  /** This machine's files, by path as given. */
  readonly local?: Map<string, Uint8Array>;
  readonly localDirs?: Set<string>;
  /** How a command answers. Default: exit 0, nothing printed. */
  readonly answer?: (command: RemoteCommand) => Partial<RemoteResult>;
  /** Never answers (a command that hangs), for timeouts. */
  readonly hang?: (command: RemoteCommand) => boolean;
  /** Fails to connect, as the live adapter would (no SSH address yet, a host key that changed). */
  readonly refuse?: RemoteFailed;
}

/** What the in-memory sandbox saw, for assertions. */
export interface RemoteLog {
  readonly commands: Array<RemoteTarget & RemoteCommand>;
  readonly shells: Array<RemoteTarget & Omit<RemoteCommand, "command">>;
  readonly interrupted: Array<string>;
}

export const remoteLog = (): RemoteLog => ({ commands: [], shells: [], interrupted: [] });

const into = (path: string, name: string, isDir: (path: string) => boolean) =>
  path.endsWith("/") || isDir(path) ? `${path.replace(/\/+$/, "")}/${name}` : path;

const baseName = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** The port for tests: a scripted sandbox and this machine's files, in memory. */
export const remoteInMemory = (script: RemoteScript = {}, log: RemoteLog = remoteLog()) => {
  const files = script.files ?? new Map<string, Uint8Array>();
  const dirs = script.dirs ?? new Set<string>(["/workplace"]);
  const local = script.local ?? new Map<string, Uint8Array>();
  const localDirs = script.localDirs ?? new Set<string>(["."]);
  const connect = script.refuse ? Effect.fail(script.refuse) : Effect.void;
  return Layer.succeed(Remote, {
    exec: (target, command) =>
      Effect.gen(function* () {
        yield* connect;
        log.commands.push({ ...target, ...command });
        if (script.hang?.(command)) {
          return yield* Effect.never.pipe(
            Effect.onInterrupt(() => Effect.sync(() => log.interrupted.push(command.command.join(" ")))),
          );
        }
        return { exitCode: 0, stdout: "", stderr: "", ...script.answer?.(command) };
      }),
    shell: (target, session) =>
      Effect.gen(function* () {
        yield* connect;
        log.shells.push({ ...target, ...session });
        return { exitCode: 0 };
      }),
    list: (_, path) =>
      Effect.gen(function* () {
        yield* connect;
        if (!dirs.has(path)) return undefined;
        const prefix = `${path.replace(/\/+$/, "")}/`;
        const names = new Map<string, RemoteEntry>();
        for (const [file, bytes] of files) {
          if (!file.startsWith(prefix)) continue;
          const [name, ...rest] = file.slice(prefix.length).split("/");
          if (!name) continue;
          names.set(
            name,
            rest.length > 0
              ? { name, type: "directory", size: 0, mode: 0o755 }
              : { name, type: "file", size: bytes.length, mode: 0o644 },
          );
        }
        for (const dir of dirs) {
          if (!dir.startsWith(prefix)) continue;
          const [name] = dir.slice(prefix.length).split("/");
          if (name) names.set(name, { name, type: "directory", size: 0, mode: 0o755 });
        }
        return [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
      }),
    upload: (_, from, to) =>
      Effect.gen(function* () {
        yield* connect;
        const bytes = local.get(from);
        if (!bytes) return yield* new RemoteFailed({ reason: `${from} doesn't exist here` });
        const path = into(to, baseName(from), (each) => dirs.has(each));
        files.set(path, bytes);
        return { path, bytes: bytes.length };
      }),
    download: (_, from, to) =>
      Effect.gen(function* () {
        yield* connect;
        const bytes = files.get(from);
        if (!bytes) return yield* new RemoteFailed({ reason: `${from} doesn't exist in the sandbox` });
        const path = into(to, baseName(from), (each) => localDirs.has(each));
        local.set(path, bytes);
        return { path, bytes: bytes.length };
      }),
  });
};
