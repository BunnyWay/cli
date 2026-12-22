/**
 * Run the whole CLI in-process against a fake bunny.net API.
 *
 * The fake routes requests by the catalogue: a request whose method and
 * path match no generated command fails the run, so a test can't pass on a
 * route the API spec doesn't have. Each answer is keyed by command id
 * (`pullzones.list`), and the generated client still decodes it with the
 * spec's schema, so a fake answer that drifts from the spec shows up too.
 *
 * With `recordings`, requests a route doesn't answer are served from
 * answers recorded from the real API (`pnpm record`), so the shapes a
 * scenario sees are the API's own rather than invented ones.
 *
 * This machine is faked too (`machine`): git (and the templates a clone
 * copies), the edge a probe reaches, programs, the browser. Files in the
 * working directory are real: a test runs in a temporary directory. And the run's clock moves instantly, so a command
 * that waits (for the edge to serve a deploy) takes no time.
 *
 * What comes back is everything a person or a script would see: the
 * requests sent, stdout, stderr and the exit code. What reached this
 * machine's ports lands in `machine.log`, if a test asks.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Catalogue, type CommandMeta, collectBody } from "@bunny.net/catalogue";
import { type Cassette, cassetteResponse, findCassette } from "@bunny.net/catalogue/testing";
import {
  Browser,
  browserInMemory,
  engineSession,
  gitInMemory,
  instantClock,
  localFileRecording,
  type MemoryConnection,
  type ProbeAnswer,
  ProcessFailed,
  type ProcessRequest,
  type ProcessResult,
  probeInMemory,
  processInMemory,
  type RangeRead,
  type Repository,
  type SqlEngine,
  vaultInMemory,
  type WebCall,
  WebFailed,
  type WebFake,
  type WebRequest,
  webInMemory,
} from "@bunny.net/domain";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Console, Effect, Layer, Option, Redacted, type Stream } from "effect";
import { Command, TerminalCapabilities } from "effect/cli";
import { HttpClient, HttpClientError, type HttpClientRequest, HttpClientResponse } from "effect/http";
import { DefaultTimeout, Transport } from "../api.ts";
import { bunny } from "../cli.ts";
import { LocalEffects, type LocalLayer, localFileLive, workspaceLive } from "../local.ts";
import { BrowserReach } from "../login.ts";
import { ExitCode, Terminals } from "../output.ts";
import { type SshConnector as Connector, SshConnector, type SshSession } from "../remote.ts";
import { Stdin } from "../session.ts";
import { SqlConnector } from "../sql.ts";
import { ConsoleConnector, ConsoleIo } from "../terminal.ts";

/** A browser for `RunOptions.browser`: `bunny login`'s fake dashboard follows the URL it's sent to. */
export interface FakeBrowser {
  readonly unavailable: Effect.Effect<string | undefined>;
  readonly open: (url: string) => Effect.Effect<void>;
}

export interface FakeAnswer {
  readonly status?: number;
  /** An object or array is sent as JSON; a string as it is (an HTML error page). */
  readonly body?: unknown;
  /** More response headers (`Retry-After`). */
  readonly headers?: Readonly<Record<string, string>>;
}

export type Route = FakeAnswer | ((request: SentRequest, call: number) => FakeAnswer);

export interface SentRequest {
  readonly command: string;
  readonly method: string;
  readonly path: string;
  /** A storage PUT whose body was streamed: the Content-Length it declared, and the bytes that came. */
  readonly streamed?: { readonly contentLength: number | undefined; readonly received: number };
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export interface RunOptions {
  /** Answers by command id. A matched command with no answer (here or in `recordings`) gets a 501. */
  readonly routes?: Readonly<Record<string, Route>>;
  /**
   * Answers to requests no spec describes, by `METHOD host/path`: the
   * console's `POST api.bunny.net/mc/apps/{id}/exec`, `GET api.bunny.net/user`,
   * bunny.net's registry (`GET registry.bunny.net/v2/_catalog`). They land in
   * `requests` with that key as their command.
   */
  readonly offSpec?: Readonly<Record<string, Route>>;
  /** Recorded answers from the real API, used for any request `routes` doesn't answer. */
  readonly recordings?: ReadonlyArray<Cassette>;
  /** Make every request fail as if the network were down. */
  readonly offline?: boolean;
  /**
   * Edge Storage, in memory: `zone/path` → bytes. Requests to a storage host
   * (`storage.bunnycdn.com`, `ny.storage.bunnycdn.com`) are served from it
   * and land in `requests` as `storage.files.get` / `put` / `list` / `delete`. An
   * upload whose `Checksum` doesn't match its bytes is refused, as the real
   * API does. Without it, a storage request fails the run.
   */
  readonly storage?: Map<string, Uint8Array>;
  /** Which ends are terminals. Default: neither, like a script or an agent. */
  readonly terminal?: { readonly stdout?: boolean; readonly stderr?: boolean };
  /**
   * A browser on this machine: whether one would reach the person, and what
   * opening a URL does (after `machine.log.opened` records it). Default:
   * none ("no browser in tests"), so login never opens one or waits on it.
   * A run with one keeps the real clock, since login races a timeout.
   */
  readonly browser?: FakeBrowser;
  /** Environment variables the run sees (nothing else from the real environment). */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * This machine, faked: the git repository every directory is in (none by
   * default), what the edge answers a probe with (nothing by default, as if
   * unreachable), and how programs answer (a run that starts one fails by
   * default). Nothing real is spawned, opened or fetched.
   */
  readonly machine?: {
    readonly git?: Repository;
    /**
     * What `git clone` copies, by repository URL: path → text, written into
     * the clone's directory for real. A URL not here fails the clone.
     */
    readonly templates?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    readonly edge?: (url: string, call: number) => ProbeAnswer | undefined;
    readonly programs?: (request: ProcessRequest) => Partial<ProcessResult> | ProcessFailed;
    /** How web APIs outside the catalogue answer (another video platform, Stream's upload endpoint). Default: unreachable. */
    readonly web?: (request: WebRequest, call: number) => WebFake;
    /**
     * The connections saved on this machine, by `source:name`, in memory: a
     * run's saves and removals change the map. Default: none saved. Nothing
     * reaches a real keychain or the real config directory.
     */
    readonly vault?: Map<string, MemoryConnection>;
    /** Filled with what reached the ports, and every pause the run asked for (`machineLog()`). Not part of the result. */
    readonly log?: MachineLog;
  };
  /**
   * Standard input: text piped in (the default: nothing), or lines typed at
   * a terminal, one per prompt, then Ctrl+D.
   */
  readonly stdin?: string | { readonly typed: ReadonlyArray<string> };
  /**
   * Bunny Databases' rows, by database id: what the `Sql` port reaches once
   * it has the database's address and a token from the fake API (`db.get`,
   * `db.tokens.create`). Each connection lands in `machine.log.databases`.
   */
  readonly databases?: Readonly<Record<string, SqlEngine>>;
  /**
   * The container `bunny apps console` reaches, behind the session's
   * socket: how it answers each frame sent (the token first), and whether
   * the socket opens at all. Each connection lands in `machine.log.consoles`.
   * This terminal isn't one (no raw mode, no picks); its output is stdout.
   */
  readonly console?: {
    readonly refuse?: { readonly code: number; readonly reason?: string };
    readonly answer: (
      frame: string,
      sent: ReadonlyArray<string>,
    ) =>
      | {
          readonly output?: ReadonlyArray<string>;
          readonly close?: { readonly code: number; readonly reason?: string };
        }
      | undefined;
    /** Ctrl-C reaches the process after this many frames have been sent. */
    readonly interruptAfter?: number;
  };
  /**
   * The sandbox `bunny sandbox exec`, `ssh` and `files` reach over SSH: its
   * files by absolute path, and how a command line answers. Each connection
   * (address, password, the lines run) lands in `machine.log.ssh`. Without
   * it, connecting fails the run.
   */
  readonly sandbox?: {
    readonly files?: Map<string, Uint8Array>;
    readonly answer?: (line: string) => {
      readonly stdout?: string;
      readonly stderr?: string;
      readonly exitCode?: number;
    };
  };
  /** Sees each request's host and headers as sent, for tests about credentials. Not part of the result. */
  readonly onRequest?: (request: {
    readonly command: string;
    readonly host: string;
    readonly headers: Readonly<Record<string, string>>;
  }) => void;
}

export interface RunResult {
  readonly exit: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly requests: ReadonlyArray<SentRequest>;
}

/** What reached this machine's ports in a run, and every pause it asked for (its clock moves instantly). */
export interface MachineLog {
  /** Directories git was asked about. */
  readonly git: string[];
  readonly probed: string[];
  readonly ran: ProcessRequest[];
  readonly opened: string[];
  /** Clones, as `url → dir`, and directories made repositories. */
  readonly cloned: Array<{ readonly url: string; readonly dir: string }>;
  readonly initialised: string[];
  /** Requests through the `Web` port. */
  readonly web: WebCall[];
  /** Byte ranges read through the `LocalFile` port. */
  readonly reads: RangeRead[];
  /** Milliseconds. */
  readonly sleeps: number[];
  /** Connections to databases: the address and the token the port made for each. */
  readonly databases: Array<{ readonly database: string; readonly url: string; readonly token: string }>;
  /** Lines the shell prompted with, in order. */
  readonly prompts: string[];
  /** Console sessions: the socket's URL, and every frame sent on it (text). */
  readonly consoles: Array<{ readonly url: string; readonly sent: string[] }>;
  /** SSH connections to sandboxes: where, as whom (the token), and each command line run. */
  readonly ssh: Array<{
    readonly host: string;
    readonly port: number;
    readonly password: string;
    readonly lines: string[];
  }>;
}

export const machineLog = (): MachineLog => ({
  git: [],
  probed: [],
  ran: [],
  opened: [],
  cloned: [],
  initialised: [],
  web: [],
  reads: [],
  sleeps: [],
  databases: [],
  prompts: [],
  consoles: [],
  ssh: [],
});

/** A fake clone: the template's files, written into `dir` (with a `.git`, as a real clone has). */
const cloneTemplate =
  (templates: Readonly<Record<string, Readonly<Record<string, string>>>> = {}) =>
  (url: string, dir: string) => {
    const template = templates[url];
    if (!template) return `repository '${url}' not found`;
    for (const [path, text] of Object.entries({ ...template, ".git/HEAD": "ref: refs/heads/main\n" })) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return undefined;
  };

/** The local ports over fakes, recording what reached them. */
const fakeMachine = (options: RunOptions["machine"] = {}, log: MachineLog, browser?: FakeBrowser): LocalLayer =>
  Layer.mergeAll(
    gitInMemory(options.git, log.git, { log, onClone: cloneTemplate(options.templates) }),
    workspaceLive,
    // Over the real (temporary) files, recording each range an upload reads.
    localFileRecording(log.reads).pipe(Layer.provide(localFileLive)),
    probeInMemory(options.edge ?? (() => undefined), log.probed),
    webInMemory(
      options.web ?? ((request) => new WebFailed({ url: request.url, reason: "no fake web API in this test" })),
      log.web,
    ),
    processInMemory(
      options.programs ??
        ((request) => new ProcessFailed({ command: request.command, reason: "no fake program in this test" })),
      log.ran,
    ),
    browser
      ? Layer.succeed(Browser, {
          open: (url) =>
            Effect.andThen(
              Effect.sync(() => log.opened.push(url)),
              browser.open(url),
            ),
        })
      : browserInMemory(log.opened),
    vaultInMemory(options.vault ?? new Map(), { store: "memory (test)", now: () => new Date(Date.UTC(2026, 11, 16)) }),
  );

const templates = Catalogue.commands.map((command) => ({
  command,
  pattern: new RegExp(`^${command.httpPath.replace(/\{\w+\}/g, "[^/]+")}$`),
}));

/** The most specific match: `/storagezone/{id}` before `/{a}/{b}`. */
const commandFor = (method: string, path: string): CommandMeta | undefined =>
  templates
    .filter((entry) => entry.command.method === method && entry.pattern.test(path))
    .sort(
      (a, b) => b.command.httpPath.replace(/\{\w+\}/g, "").length - a.command.httpPath.replace(/\{\w+\}/g, "").length,
    )[0]?.command;

const bodyOf = (request: { readonly body: { readonly _tag: string } }) => {
  if (request.body._tag !== "Uint8Array") return undefined;
  const bytes = request.body as unknown as { readonly text?: string; readonly body: Uint8Array };
  const text = bytes.text ?? new TextDecoder().decode(bytes.body);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

/** The Edge Storage API's file endpoints over a map. */
const fakeStorage = (
  store: Map<string, Uint8Array>,
  request: HttpClientRequest.HttpClientRequest,
  url: URL,
  requests: SentRequest[],
) =>
  Effect.gen(function* () {
    const key = decodeURIComponent(url.pathname.slice(1));
    const respond = (status: number, body?: string | Uint8Array<ArrayBuffer> | null) =>
      HttpClientResponse.fromWeb(request, new Response(body ?? null, { status }));
    if (!request.headers.accesskey) return respond(401, JSON.stringify({ HttpCode: 401, Message: "Unauthorized" }));
    if (request.method === "PUT") {
      // A large file arrives streamed, with its length: collected here as the storage API would receive it.
      const body = request.body as unknown as
        | { readonly _tag: "Uint8Array"; readonly body: Uint8Array }
        | { readonly _tag: "Stream"; readonly contentLength?: number; readonly stream: Stream.Stream<Uint8Array> };
      const bytes =
        body._tag === "Stream" ? yield* Effect.orDie(collectBody({ size: 0, stream: body.stream })) : body.body;
      requests.push({
        command: "storage.files.put",
        method: "PUT",
        path: url.pathname,
        ...(body._tag === "Stream" ? { streamed: { contentLength: body.contentLength, received: bytes.length } } : {}),
      });
      const checksum = request.headers.checksum;
      if (checksum) {
        const digest = new Uint8Array(
          yield* Effect.promise(() => crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)),
        );
        const hex = [...digest]
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("")
          .toUpperCase();
        if (hex !== checksum.toUpperCase()) return respond(400);
      }
      store.set(key, bytes);
      return respond(201);
    }
    if (request.method === "DELETE") {
      requests.push({ command: "storage.files.delete", method: "DELETE", path: url.pathname });
      const gone = [...store.keys()].filter((stored) => (key.endsWith("/") ? stored.startsWith(key) : stored === key));
      for (const stored of gone) store.delete(stored);
      return respond(gone.length > 0 ? 200 : 404);
    }
    if (key.endsWith("/")) {
      // A folder's listing: what's directly in it, as the storage API's `StorageObject`s.
      requests.push({ command: "storage.files.list", method: "GET", path: url.pathname });
      const entries = new Map<
        string,
        { ObjectName: string; IsDirectory: boolean; Length: number; Checksum: string | null }
      >();
      for (const [stored, bytes] of store) {
        if (!stored.startsWith(key)) continue;
        const [name = "", ...deeper] = stored.slice(key.length).split("/");
        entries.set(name, {
          ObjectName: name,
          IsDirectory: deeper.length > 0,
          Length: deeper.length > 0 ? 0 : bytes.length,
          // The storage API keeps each file's SHA-256, upper case.
          Checksum: deeper.length > 0 ? null : createHash("sha256").update(bytes).digest("hex").toUpperCase(),
        });
      }
      const listing = [...entries.values()].map((entry) => ({ ...entry, LastChanged: "2026-12-01T10:00:00" }));
      return respond(200, JSON.stringify(listing));
    }
    requests.push({ command: "storage.files.get", method: "GET", path: url.pathname });
    const found = store.get(key);
    return found
      ? respond(200, found as Uint8Array<ArrayBuffer>)
      : respond(404, JSON.stringify({ HttpCode: 404, Message: "Object Not Found" }));
  });

const fakeTransport = (options: RunOptions, requests: SentRequest[]) => {
  const calls = new Map<string, number>();

  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.gen(function* () {
        if (options.offline) {
          return yield* new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: "ECONNREFUSED" }),
          });
        }
        if (/(^|\.)storage\.bunnycdn\.com$/.test(url.host)) {
          if (!options.storage) return yield* Effect.die(new Error(`${request.method} ${url.href}: no fake storage`));
          return yield* fakeStorage(options.storage, request, url, requests);
        }
        const off = options.offSpec?.[`${request.method} ${url.host}${url.pathname}`];
        if (off) {
          const sent: SentRequest = {
            command: `${request.method} ${url.host}${url.pathname}`,
            method: request.method,
            path: url.pathname,
            ...(bodyOf(request) !== undefined ? { body: bodyOf(request) } : {}),
          };
          requests.push(sent);
          options.onRequest?.({
            command: sent.command,
            host: url.host,
            headers: request.headers as Record<string, string>,
          });
          const answer = typeof off === "function" ? off(sent, 0) : off;
          const status = answer.status ?? 200;
          return HttpClientResponse.fromWeb(
            request,
            new Response(answer.body === undefined || status === 204 ? null : JSON.stringify(answer.body), {
              status,
              headers: { "content-type": "application/json", ...answer.headers },
            }),
          );
        }
        const command = commandFor(request.method, url.pathname);
        if (!command) {
          return yield* Effect.die(new Error(`${request.method} ${url.pathname} is not in the API spec`));
        }
        const query = Object.fromEntries(url.searchParams);
        const sent: SentRequest = {
          command: command.id,
          method: request.method,
          path: url.pathname,
          ...(Object.keys(query).length > 0 ? { query } : {}),
          ...(bodyOf(request) !== undefined ? { body: bodyOf(request) } : {}),
        };
        requests.push(sent);
        options.onRequest?.({
          command: command.id,
          host: url.host,
          headers: request.headers as Record<string, string>,
        });
        const call = calls.get(command.id) ?? 0;
        calls.set(command.id, call + 1);
        const route = options.routes?.[command.id];
        const recorded = route
          ? undefined
          : findCassette(options.recordings ?? [], request.method, url.pathname, query);
        if (recorded) return HttpClientResponse.fromWeb(request, cassetteResponse(recorded));
        const answer: FakeAnswer =
          typeof route === "function"
            ? route(sent, call)
            : (route ?? { status: 501, body: { Message: `No fake answer for ${command.id}` } });
        const status = answer.status ?? 200;
        const text =
          answer.body === undefined
            ? null
            : typeof answer.body === "string"
              ? answer.body
              : JSON.stringify(answer.body);

        return HttpClientResponse.fromWeb(
          request,
          new Response(status === 204 ? null : text, {
            status,
            headers: {
              "content-type": typeof answer.body === "string" ? "text/html" : "application/json",
              ...answer.headers,
            },
          }),
        );
      }),
    ),
  );
};

/** Standard input as `RunOptions.stdin` says: piped text, or lines typed at a terminal. */
const fakeStdin = (stdin: RunOptions["stdin"], log: MachineLog) => {
  const typed = typeof stdin === "object" ? [...stdin.typed] : undefined;
  return {
    isTerminal: typed !== undefined,
    readAll: Effect.succeed(typeof stdin === "string" ? stdin : ""),
    lines: (before: ReadonlyArray<string>) =>
      Effect.sync(() => {
        const history = [...before];
        const next = (prompt: string) => {
          log.prompts.push(prompt);
          return typed?.shift();
        };
        return {
          read: (prompt: string) =>
            Effect.sync(() => {
              const line = next(prompt);
              if (line?.trim()) history.unshift(line);
              return Option.fromUndefinedOr(line);
            }),
          confirm: (question: string) => Effect.sync(() => next(question) === "y"),
          history: () => history,
          forget: Effect.sync(() => void history.splice(0)),
          stopped: Effect.never,
        };
      }),
  };
};

/** Databases by id, as `RunOptions.databases` says; a connection to another fails as unreachable. */
const fakeDatabases =
  (databases: RunOptions["databases"] = {}, log: MachineLog): SqlConnector =>
  (database, url, token) => {
    log.databases.push({ database, url, token: Redacted.value(token) });
    const engine = databases[database];
    if (!engine) throw new Error(`No fake database ${database} in this test`);
    return engineSession(database, engine);
  };

/**
 * A console session's socket, as `RunOptions.console` scripts the container
 * behind it. Everything happens at once (the test clock doesn't wait), so
 * the socket opens, and the container answers, as soon as it's asked.
 */
const fakeConsole =
  (
    script: RunOptions["console"],
    log: MachineLog,
    interrupt: { handler?: (() => void) | undefined },
  ): ConsoleConnector =>
  (url, on) => {
    if (!script) throw new Error("No fake console in this test");
    const sent: string[] = [];
    log.consoles.push({ url, sent });
    let closed = false;
    const close = (code: number, reason: string) => {
      if (closed) return;
      closed = true;
      on.close(code, reason);
    };
    if (script.refuse) close(script.refuse.code, script.refuse.reason ?? "");
    else on.open();
    return {
      send: (frame) => {
        if (closed) return;
        const text = typeof frame === "string" ? frame : new TextDecoder().decode(frame);
        sent.push(text);
        const reply = script.answer(text, sent);
        for (const output of reply?.output ?? []) if (!closed) on.message(new TextEncoder().encode(output));
        if (reply?.close) close(reply.close.code, reply.close.reason ?? "");
        if (script.interruptAfter === sent.length) interrupt.handler?.();
      },
      close: (code, reason) => close(code, reason),
    };
  };

/** A sandbox over SSH, as `RunOptions.sandbox` scripts it: its files in memory, commands answered at once. */
const fakeSandbox =
  (script: RunOptions["sandbox"], log: MachineLog): Connector =>
  async (address) => {
    if (!script) throw new Error("No fake sandbox in this test");
    const lines: string[] = [];
    log.ssh.push({ host: address.host, port: address.port, password: address.password, lines });
    const files = script.files ?? new Map<string, Uint8Array>();
    const encode = (text: string | undefined) => new TextEncoder().encode(text ?? "");
    const isDir = (path: string) => [...files.keys()].some((file) => file.startsWith(`${path.replace(/\/+$/, "")}/`));
    const run: SshSession["exec"] = (line, io) => {
      lines.push(line);
      const answer = script.answer?.(line) ?? {};
      if (answer.stdout) io.stdout(encode(answer.stdout));
      if (answer.stderr) io.stderr(encode(answer.stderr));
      return { done: Promise.resolve(answer.exitCode ?? 0), kill: () => {} };
    };
    return {
      exec: run,
      interactive: (line, _, io) => ({ ...run(line, io), input: () => {}, resize: () => {} }),
      stat: async (path) =>
        files.has(path)
          ? { name: path, type: "file", size: files.get(path)?.length ?? 0, mode: 0o644 }
          : isDir(path)
            ? { name: path, type: "directory", size: 0, mode: 0o755 }
            : undefined,
      readdir: async (path) => {
        if (!isDir(path)) return undefined;
        const prefix = `${path.replace(/\/+$/, "")}/`;
        const names = new Set(
          [...files.keys()]
            .filter((file) => file.startsWith(prefix))
            .map((file) => file.slice(prefix.length).split("/")[0] ?? ""),
        );
        return [...names].sort().map((name) => {
          const bytes = files.get(`${prefix}${name}`);
          return bytes
            ? { name, type: "file" as const, size: bytes.length, mode: 0o644 }
            : { name, type: "directory" as const, size: 0, mode: 0o755 };
        });
      },
      readFile: async (path) => files.get(path),
      writeFile: async (path, bytes) => {
        files.set(path, bytes);
      },
      close: () => {},
    };
  };

/** Run `bunny <args>` and collect what it printed and sent. */
export const runCli = async (args: ReadonlyArray<string>, options: RunOptions = {}): Promise<RunResult> => {
  const requests: SentRequest[] = [];
  const log = options.machine?.log ?? machineLog();
  const clock = instantClock(Date.parse("2026-12-16T12:00:00.000Z"));
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exit = 0;
  const interrupt: { handler?: (() => void) | undefined } = {};
  const write =
    (into: string[]) =>
    (...values: ReadonlyArray<unknown>) => {
      into.push(values.map(String).join(" "));
    };
  const quiet = () => {};
  const console = new Proxy({} as Console.Console, {
    get: (_, method) =>
      method === "log" || method === "info"
        ? write(stdout)
        : method === "error" || method === "warn"
          ? write(stderr)
          : quiet,
  });

  const program = Command.runWith(bunny, { version: "test" })(args).pipe(
    Effect.catch(() =>
      Effect.sync(() => {
        // A parse error, already rendered by the CLI library.
        if (exit === 0) exit = 1;
      }),
    ),
    Effect.provideService(Console.Console, console),
    Effect.provideService(Transport, fakeTransport(options, requests)),
    // No request timeout unless a test sets one: on the instant clock it would fire at once.
    Effect.provideService(DefaultTimeout, 0),
    Effect.provideService(LocalEffects, fakeMachine(options.machine, log, options.browser)),
    Effect.provideService(Stdin, fakeStdin(options.stdin, log)),
    Effect.provideService(SqlConnector, fakeDatabases(options.databases, log)),
    Effect.provideService(ConsoleConnector, fakeConsole(options.console, log, interrupt)),
    Effect.provideService(SshConnector, fakeSandbox(options.sandbox, log)),
    Effect.provideService(ConsoleIo, {
      interactive: false,
      size: () => undefined,
      write: (data) => stdout.push(typeof data === "string" ? data : new TextDecoder().decode(data)),
      takeOver: () => () => {},
      onInterrupt: (handler) => {
        interrupt.handler = handler;
        return () => {
          interrupt.handler = undefined;
        };
      },
    }),
    Effect.provideService(BrowserReach, options.browser?.unavailable ?? Effect.succeed("There's no browser in tests.")),
    // Login races its timeout against the browser's callback, so a run with a browser keeps real time.
    options.browser ? (effect) => effect : clock.provide,
    Effect.provideService(Terminals, {
      stdout: options.terminal?.stdout ?? false,
      stderr: options.terminal?.stderr ?? false,
    }),
    Effect.provideService(ExitCode, {
      set: (code) => {
        exit = code;
      },
    }),
    Effect.provideService(TerminalCapabilities.TerminalCapabilities, {
      canPrompt: false,
    } as TerminalCapabilities.TerminalCapabilities),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { ...options.env } })),
    Effect.provide(NodeServices.layer),
  ) as Effect.Effect<void>;

  await Effect.runPromise(program);

  log.sleeps.push(...clock.sleeps);

  return { exit, stdout: stdout.join("\n"), stderr: stderr.join("\n"), requests };
};
