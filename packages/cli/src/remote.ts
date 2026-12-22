/**
 * The `Remote` port, live (`@bunny.net/domain`'s `kernel/ports/remote.ts`):
 * a sandbox's shell and files over SSH, as the released CLI and
 * `@bunny.net/sandbox` reach one.
 *
 * - Where and how: the sandbox's app is read from the API (`GET
 *   /mc/apps/{app}`, the run's credential, `--verbose` withholding its
 *   variables): its Anycast endpoint is the SSH address (port 8023 unless
 *   it says), and its container's `AGENT_TOKEN` variable is root's
 *   password. Both stay here: never in a document, a plan, an argument or
 *   a child's environment. The account key never goes near the connection.
 * - SSH is `ssh2` (pure JavaScript, so no `ssh` binary, askpass helper or
 *   token on disk): `exec` for a command, with a pseudo-terminal for a
 *   shell; SFTP for files.
 * - The sandbox's host key is pinned the first time it's seen, per app, in
 *   `$XDG_CONFIG_HOME/bunny/sandbox_known_hosts` (the released CLI's file
 *   and its OpenSSH lines, with the app's id after the key), and a later
 *   connection offering another key for the same app is refused before the
 *   token is sent. A new sandbox at an old address is a new app, so its
 *   key replaces the old one's.
 *
 * `SshConnector` is what tests swap: no network, no SSH server.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type ApiError, sendRaw } from "@bunny.net/catalogue";
import { writeFileSafely } from "@bunny.net/config";
import { type Copied, Remote, type RemoteEntry, RemoteFailed, type RemoteTarget, remoteLine } from "@bunny.net/domain";
import { Context, Effect, FileSystem, Layer, Path } from "effect";
import { outputMode } from "./output.ts";
import { ConsoleIo } from "./terminal.ts";

/** The port the sandbox image's SSH server listens on, when its endpoint doesn't say. */
export const SSH_PORT = 8023;

/** What a command's output is handed to as it comes. */
export interface ExecIo {
  readonly stdout: (chunk: Uint8Array) => void;
  readonly stderr: (chunk: Uint8Array) => void;
}

/** A running command: its exit code once it ends, and a way to stop it. */
export interface RunningCommand {
  readonly done: Promise<number>;
  readonly kill: () => void;
}

/** One SSH connection to a sandbox, as the port uses it. */
export interface SshSession {
  readonly exec: (line: string, io: ExecIo) => RunningCommand;
  /** A command with a pseudo-terminal of this size; `input` and `resize` reach it. */
  readonly interactive: (
    line: string,
    size: { readonly cols: number; readonly rows: number },
    io: ExecIo,
  ) => RunningCommand & {
    readonly input: (bytes: Uint8Array) => void;
    readonly resize: (cols: number, rows: number) => void;
  };
  /** A path's entry, or `undefined` when there's nothing there. */
  readonly stat: (path: string) => Promise<RemoteEntry | undefined>;
  /** A directory's entries, or `undefined` when there's no such directory. */
  readonly readdir: (path: string) => Promise<ReadonlyArray<RemoteEntry> | undefined>;
  readonly readFile: (path: string) => Promise<Uint8Array | undefined>;
  readonly writeFile: (path: string, bytes: Uint8Array, mode?: number) => Promise<void>;
  readonly close: () => void;
}

/** Where to connect, and the app whose key is pinned. */
export interface SshAddress {
  readonly app: string;
  readonly host: string;
  readonly port: number;
  readonly password: string;
}

export type SshConnector = (address: SshAddress) => Promise<SshSession>;

// Host keys, pinned on first use ---------------------------------------------------------

/** The released CLI's known-hosts file for sandboxes. */
export const knownHostsPath = () =>
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "bunny", "sandbox_known_hosts");

const hostLabel = (host: string, port: number) => (port === 22 ? host : `[${host}]:${port}`);

/**
 * Whether `key` (the server's public key blob, of `type`) is the one pinned
 * for this app at this address. The first key seen is pinned; a line for the
 * address from another app (a sandbox since deleted) is replaced.
 */
export const verifyHostKey = (address: SshAddress, type: string, key: string, path = knownHostsPath()) => {
  const label = hostLabel(address.host, address.port);
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
  }
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const mine = lines.filter((line) => line.trim().split(/\s+/)[0]?.split(",").includes(label));
  const pinned = mine.filter((line) => line.trim().split(/\s+/)[3] === address.app);
  if (pinned.length > 0) return pinned.some((line) => line.trim().split(/\s+/)[2] === key);
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    // Another app's (or an unlabelled) key for this address is a sandbox that's gone: drop it.
    const kept = lines.filter((line) => !mine.includes(line));
    if (kept.length !== lines.length) writeFileSync(path, kept.map((line) => `${line}\n`).join(""), { mode: 0o600 });
    appendFileSync(path, `${label} ${type} ${key} ${address.app}\n`, { mode: 0o600 });
  } catch {
    // Can't save it (a read-only home): trusted for this run only, as OpenSSH's accept-new.
  }
  return true;
};

// The live connection, over ssh2 -----------------------------------------------------

const entryOf = (name: string, attrs: { size?: number; mode: number }): RemoteEntry => {
  const kind = attrs.mode & 0o170000;
  return {
    name,
    type: kind === 0o040000 ? "directory" : kind === 0o120000 ? "symlink" : kind === 0o100000 ? "file" : "other",
    size: attrs.size ?? 0,
    mode: attrs.mode & 0o7777,
  };
};

const missing = (error: unknown) => {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === 2 || code === "ENOENT" || code === "NO_SUCH_FILE";
};

/** ssh2, loaded when a sandbox is first reached, so nothing else pays for it. */
export const ssh2Connector: SshConnector = async (address) => {
  const { Client } = await import("ssh2");
  const client = new Client();
  let rejected = false;
  await new Promise<void>((resolve, reject) => {
    client
      .on("ready", () => resolve())
      .on("error", (error) => reject(rejected ? new Error("host key") : error))
      .connect({
        host: address.host,
        port: address.port,
        username: "root",
        password: address.password,
        readyTimeout: 15_000,
        hostVerifier: (key: Buffer) => {
          const length = key.readUInt32BE(0);
          const type = key.toString("ascii", 4, 4 + length);
          const ok = verifyHostKey(address, type, key.toString("base64"));
          rejected = !ok;
          return ok;
        },
      });
  });
  type Channel = import("ssh2").ClientChannel;
  const run = (line: string, io: ExecIo, pty?: { cols: number; rows: number }) => {
    let channel: Channel | undefined;
    const done = new Promise<number>((resolve, reject) => {
      client.exec(line, pty ? { pty: { term: process.env.TERM ?? "xterm-256color", ...pty } } : {}, (error, stream) => {
        if (error) return reject(error);
        channel = stream;
        let code = 0;
        stream.on("data", (chunk: Buffer) => io.stdout(new Uint8Array(chunk)));
        stream.stderr.on("data", (chunk: Buffer) => io.stderr(new Uint8Array(chunk)));
        stream.on("exit", (exit: number | null, signal?: string) => {
          code = exit ?? (signal ? 128 + 9 : 1);
        });
        stream.on("close", () => resolve(code));
      });
    });
    const kill = () => {
      try {
        channel?.signal("KILL");
      } catch {}
      channel?.close();
    };
    return { done, kill, channel: () => channel };
  };
  let sftp: Promise<import("ssh2").SFTPWrapper> | undefined;
  const files = () => {
    sftp ??= new Promise((resolve, reject) =>
      client.sftp((error, wrapper) => (error ? reject(error) : resolve(wrapper))),
    );
    return sftp;
  };
  return {
    exec: (line, io) => run(line, io),
    interactive: (line, size, io) => {
      const started = run(line, io, size);
      return {
        ...started,
        input: (bytes) => started.channel()?.write(bytes),
        resize: (cols, rows) => started.channel()?.setWindow(rows, cols, 0, 0),
      };
    },
    stat: async (path) => {
      const wrapper = await files();
      return new Promise((resolve, reject) =>
        wrapper.stat(path, (error, attrs) =>
          error ? (missing(error) ? resolve(undefined) : reject(error)) : resolve(entryOf(path, attrs)),
        ),
      );
    },
    readdir: async (path) => {
      const wrapper = await files();
      return new Promise((resolve, reject) =>
        wrapper.readdir(path, (error, list) =>
          error
            ? missing(error)
              ? resolve(undefined)
              : reject(error)
            : resolve(
                list.map((each) => entryOf(each.filename, each.attrs)).sort((a, b) => a.name.localeCompare(b.name)),
              ),
        ),
      );
    },
    readFile: async (path) => {
      const wrapper = await files();
      return new Promise((resolve, reject) =>
        wrapper.readFile(path, (error, data) =>
          error ? (missing(error) ? resolve(undefined) : reject(error)) : resolve(new Uint8Array(data)),
        ),
      );
    },
    writeFile: async (path, bytes, mode) => {
      const wrapper = await files();
      return new Promise((resolve, reject) =>
        wrapper.writeFile(path, Buffer.from(bytes), mode ? { mode } : {}, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
    },
    close: () => client.end(),
  };
};

/** How the port reaches a sandbox. Tests swap in a scripted one. */
export const SshConnector = Context.Reference<SshConnector>("bunny/cli/SshConnector", {
  defaultValue: () => ssh2Connector,
});

// The port ---------------------------------------------------------------------------

interface AppAnswer {
  readonly status?: unknown;
  readonly containerTemplates?: ReadonlyArray<{
    readonly environmentVariables?: ReadonlyArray<{ readonly name?: unknown; readonly value?: unknown }>;
    readonly endpoints?: ReadonlyArray<{
      readonly type?: unknown;
      readonly publicHost?: unknown;
      readonly portMappings?: ReadonlyArray<{ readonly exposedPort?: unknown; readonly containerPort?: unknown }>;
    }>;
  }>;
}

/** The sandbox's SSH address and token, from its app. */
const addressOf = (target: RemoteTarget) =>
  Effect.gen(function* () {
    const answer = yield* sendRaw({ method: "GET", path: `/mc/apps/${encodeURIComponent(target.app)}` });
    if (answer.status === 404) {
      return yield* new RemoteFailed({ reason: `Sandbox ${target.sandbox} is gone`, hint: "bunny sandbox list" });
    }
    if (answer.status >= 400) {
      return yield* new RemoteFailed({
        reason: `The API wouldn't say where sandbox ${target.sandbox} is (${answer.status})`,
      });
    }
    const app = (answer.body ?? {}) as AppAnswer;
    const templates = app.containerTemplates ?? [];
    const token = templates
      .flatMap((container) => container.environmentVariables ?? [])
      .find((variable) => variable.name === "AGENT_TOKEN")?.value;
    const anycast = templates
      .flatMap((container) => container.endpoints ?? [])
      .find(
        (endpoint) =>
          endpoint.type === "anycast" && typeof endpoint.publicHost === "string" && endpoint.publicHost !== "",
      );
    if (typeof token !== "string" || token === "") {
      return yield* new RemoteFailed({
        reason: `${target.sandbox} has no agent token, so it isn't a sandbox this CLI can reach`,
      });
    }
    if (!anycast) {
      return yield* new RemoteFailed({
        reason: `Sandbox ${target.sandbox} has no SSH address yet`,
        hint: "It's still starting: try again in a minute, or check `bunny sandbox list`.",
      });
    }
    const [host = "", given] = String(anycast.publicHost).split(":");
    const exposed = anycast.portMappings?.[0]?.exposedPort;
    const port = given ? Number(given) : typeof exposed === "number" ? exposed : SSH_PORT;
    return { app: target.app, host, port, password: token } satisfies SshAddress;
  });

const failed = (target: RemoteTarget, doing: string) => (error: unknown) =>
  new RemoteFailed(
    error instanceof Error && error.message === "host key"
      ? {
          reason: `Sandbox ${target.sandbox}'s host key isn't the one pinned for it`,
          hint: `If you trust it (the sandbox was rebuilt), remove its line from ${knownHostsPath()} and try again.`,
        }
      : {
          reason: `Couldn't ${doing} in sandbox ${target.sandbox}: ${error instanceof Error ? error.message : String(error)}`,
        },
  );

/** A connection for as long as `use` runs. */
const connected = <A>(
  connect: SshConnector,
  target: RemoteTarget,
  doing: string,
  use: (session: SshSession) => Promise<A>,
): Effect.Effect<A, RemoteFailed | ApiError> =>
  Effect.gen(function* () {
    const address = yield* addressOf(target);
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({ try: () => connect(address), catch: failed(target, `connect to reach ${doing}`) }),
      (session) => Effect.tryPromise({ try: () => use(session), catch: failed(target, doing) }),
      (session) => Effect.sync(() => session.close()),
    );
  });

const decoder = () => new TextDecoder();

/** The live port. */
export const remoteLive: Layer.Layer<Remote, never, FileSystem.FileSystem | Path.Path> = Layer.effect(
  Remote,
  Effect.gen(function* () {
    const connect = yield* SshConnector;
    const io = yield* ConsoleIo;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    // With JSON output the command's output goes in the document, not to the terminal as it comes.
    const shown = (yield* outputMode) === "text";

    return {
      exec: (target, command) =>
        Effect.gen(function* () {
          const address = yield* addressOf(target);
          const session = yield* Effect.tryPromise({
            try: () => connect(address),
            catch: failed(target, "connect"),
          });
          const out = decoder();
          const err = decoder();
          let stdout = "";
          let stderr = "";
          const running = session.exec(remoteLine(command), {
            stdout: (chunk) => {
              stdout += out.decode(chunk, { stream: true });
              if (shown) io.write(chunk);
            },
            stderr: (chunk) => {
              stderr += err.decode(chunk, { stream: true });
              if (shown) process.stderr.write(chunk);
            },
          });
          // Interrupted (a timeout, Ctrl-C): the command is killed, not left running.
          const exitCode = yield* Effect.tryPromise({ try: () => running.done, catch: failed(target, "run it") }).pipe(
            Effect.onInterrupt(() => Effect.sync(running.kill)),
            Effect.ensuring(Effect.sync(() => session.close())),
          );
          return { exitCode, stdout, stderr };
        }),
      shell: (target, session) =>
        Effect.gen(function* () {
          if (!io.interactive) {
            return yield* new RemoteFailed({
              reason: "A shell needs a terminal",
              hint: `Run one command instead: bunny sandbox exec ${target.sandbox} -- <command>`,
            });
          }
          const line = remoteLine({ ...session, command: [] }).replace(/ $/, "");
          return yield* connected(connect, target, "open a shell", async (ssh) => {
            const started = ssh.interactive(`${line} exec /bin/bash -l`, io.size() ?? { cols: 80, rows: 24 }, {
              stdout: (chunk) => io.write(chunk),
              stderr: (chunk) => io.write(chunk),
            });
            const restore = io.takeOver({ input: started.input, resize: started.resize });
            try {
              return { exitCode: await started.done };
            } finally {
              restore();
            }
          });
        }),
      list: (target, at) => connected(connect, target, `list ${at}`, (ssh) => ssh.readdir(at)),
      upload: (target, local, remote) =>
        Effect.gen(function* () {
          const bytes = yield* fs
            .readFile(local)
            .pipe(Effect.mapError(() => new RemoteFailed({ reason: `${local} isn't a file here` })));
          const stat = yield* fs.stat(local).pipe(Effect.orElseSucceed(() => undefined));
          return yield* connected(connect, target, `copy ${local}`, async (ssh): Promise<Copied> => {
            const into = remote.endsWith("/") || (await ssh.stat(remote))?.type === "directory";
            const destination = into ? `${remote.replace(/\/+$/, "")}/${path.basename(local)}` : remote;
            const parent = destination.slice(0, destination.lastIndexOf("/"));
            if (parent)
              await ssh.exec(`mkdir -p '${parent.replaceAll("'", `'\\''`)}'`, { stdout: () => {}, stderr: () => {} })
                .done;
            await ssh.writeFile(destination, bytes, stat ? Number(stat.mode) & 0o777 : undefined);
            return { path: destination, bytes: bytes.length };
          });
        }),
      download: (target, remote, local) =>
        Effect.gen(function* () {
          const bytes = yield* connected(connect, target, `copy ${remote}`, (ssh) => ssh.readFile(remote));
          if (bytes === undefined) {
            return yield* new RemoteFailed({ reason: `${remote} doesn't exist in sandbox ${target.sandbox}` });
          }
          const isDir = yield* fs.stat(local).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          );
          const destination = local.endsWith("/") || isDir ? path.join(local, path.basename(remote)) : local;
          yield* writeFileSafely(destination, bytes).pipe(
            Effect.provide(services),
            Effect.mapError((error) => new RemoteFailed({ reason: error.message })),
          );
          return { path: destination, bytes: bytes.length };
        }),
    };
  }),
);
