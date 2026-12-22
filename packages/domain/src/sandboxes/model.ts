/**
 * A sandbox as people see it: a name, where it runs, whether it's up, and
 * how to reach it. Never its agent token: that's root's SSH password, read
 * from the app by the `Remote` port when it connects, and nowhere else.
 *
 * Pure: what a sandbox is made of (the overlay's `args`), `<sandbox>:<path>`
 * references, paths in /workplace, `NAME=value` pairs, a new token.
 */
import { Schema } from "effect";

/** What a sandbox is made of: generator/overlay/sandbox.ts's `SANDBOX`, in each action's `args`. */
export const SandboxSpec = Schema.Struct({
  prefix: Schema.String,
  container: Schema.String,
  image: Schema.Struct({
    registryId: Schema.String,
    namespace: Schema.String,
    name: Schema.String,
    tag: Schema.String,
  }),
  volume: Schema.String,
  workplace: Schema.String,
  sshPort: Schema.Int,
  sshEndpoint: Schema.String,
  tokenVariable: Schema.String,
  hiddenEndpoints: Schema.Array(Schema.String),
});
export type SandboxSpec = typeof SandboxSpec.Type;

export const SandboxArgs = Schema.Struct({ sandbox: SandboxSpec });

export const Sandbox = Schema.Struct({
  name: Schema.String,
  /** Its Magic Containers app. */
  id: Schema.String,
  status: Schema.optionalKey(Schema.String),
  region: Schema.optionalKey(Schema.String),
  /** Where its SSH server answers (`host:port`): none until it's assigned. */
  ssh: Schema.optionalKey(Schema.String),
  workplace: Schema.String,
  /** What to run next. */
  next: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Sandbox = typeof Sandbox.Type;

export const Sandboxes = Schema.Array(
  Schema.Struct({ name: Schema.String, id: Schema.String, status: Schema.optionalKey(Schema.String) }),
);
export type Sandboxes = typeof Sandboxes.Type;

export const SandboxDeleted = Schema.Struct({ name: Schema.String, id: Schema.String, deleted: Schema.Boolean });

export const SandboxExec = Schema.Struct({
  sandbox: Schema.String,
  command: Schema.Array(Schema.String),
  cwd: Schema.String,
  /** The command's: 124 when `--time-limit` stopped it. */
  exitCode: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.optionalKey(Schema.Boolean),
});
export type SandboxExec = typeof SandboxExec.Type;

export const SandboxShell = Schema.Struct({ sandbox: Schema.String, exitCode: Schema.Int });

export const SandboxEntry = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(["file", "directory", "symlink", "other"]),
  size: Schema.Number,
  /** Permission bits, as `ls` writes them: `644`. */
  mode: Schema.String,
});

export const SandboxFiles = Schema.Struct({
  sandbox: Schema.String,
  path: Schema.String,
  entries: Schema.Array(SandboxEntry),
});

export const SandboxCopy = Schema.Struct({
  sandbox: Schema.String,
  direction: Schema.Literals(["up", "down"]),
  from: Schema.String,
  to: Schema.String,
  bytes: Schema.Number,
});

export const SandboxEnv = Schema.Struct({
  sandbox: Schema.String,
  variables: Schema.Record(Schema.String, Schema.String),
});
export type SandboxEnv = typeof SandboxEnv.Type;

export const SandboxUrl = Schema.Struct({
  name: Schema.String,
  port: Schema.optionalKey(Schema.Int),
  /** None until the CDN assigns its host. */
  url: Schema.optionalKey(Schema.String),
});

export const SandboxUrls = Schema.Struct({ sandbox: Schema.String, urls: Schema.Array(SandboxUrl) });
export type SandboxUrls = typeof SandboxUrls.Type;

/** A `<sandbox>:<path>` reference. */
export interface RemoteRef {
  readonly sandbox: string;
  readonly path: string;
}

/**
 * A `<sandbox>:<path>` reference, or `undefined` for a path here: an
 * absolute or relative path, a `~` path, or anything before the colon that
 * looks like a directory (`./a:b`, `C:\\x`) rather than a sandbox's name.
 */
export const remoteRef = (text: string): RemoteRef | undefined => {
  const colon = text.indexOf(":");
  if (colon <= 0) return undefined;
  const sandbox = text.slice(0, colon);
  const path = text.slice(colon + 1);
  if (
    path === "" ||
    sandbox.includes("/") ||
    sandbox.includes(".") ||
    sandbox.startsWith("~") ||
    path.startsWith("\\")
  ) {
    return undefined;
  }
  return { sandbox, path };
};

/** A path in the sandbox: a relative one is in the workplace; a trailing `/` is kept (it means "into"). */
export const inWorkplace = (path: string, workplace: string) => {
  if (path === "." || path === "./") return workplace;
  if (path.startsWith("/")) return path;
  const relative = path.replace(/^\.\//, "");
  return `${workplace.replace(/\/+$/, "")}/${relative}`;
};

/** `NAME=value` pairs, in order; the problem when one isn't. */
export const parsePairs = (
  pairs: ReadonlyArray<string>,
): { readonly variables: Record<string, string> } | { readonly problem: string } => {
  const variables: Record<string, string> = {};
  for (const pair of pairs) {
    const equals = pair.indexOf("=");
    const name = equals > 0 ? pair.slice(0, equals) : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      return { problem: `${JSON.stringify(pair.split("=")[0])} isn't NAME=value with a variable's name` };
    }
    variables[name] = pair.slice(equals + 1);
  }
  return { variables };
};

/** A new agent token: 32 random bytes, base64url, as `@bunny.net/sandbox` makes one. */
export const agentToken = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Permission bits as `ls` writes them. */
export const octal = (mode: number) => (mode & 0o777).toString(8).padStart(3, "0");
