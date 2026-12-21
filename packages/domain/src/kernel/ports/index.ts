/**
 * The ports to this machine, beside `Api` and `Files` (`@bunny.net/catalogue`),
 * which reach bunny.net. Each is an Effect service with a planning adapter
 * for dry runs and a test adapter here, and a live adapter where it can run:
 *
 * | Port       | Needs (IR)  | Live                                       | Dry run                         | Tests              |
 * | ---------- | ----------- | ------------------------------------------ | ------------------------------- | ------------------ |
 * | `Process`  | `process`   | `packages/cli` (Effect's spawner)          | `processPlanning`: records      | `processInMemory`  |
 * | `Git`      | `git`       | `gitOverProcess`                           | the same, over the planning one | `gitInMemory`      |
 * | `Browser`  | `browser`   | `packages/cli` (the platform's opener)     | `browserPlanning`: records      | `browserInMemory`  |
 * | `Probe`    | `probe`     | `probeHttp` (any `HttpClient`)             | the live one: it only reads     | `probeInMemory`    |
 * | `Workspace`| `workspace` | `packages/cli` (Effect's `FileSystem`)     | `workspacePlanning`: records    | `workspaceInMemory`|
 * | `Web`      | `web`       | `webHttp` (any `HttpClient`)               | `webPlanning`: reads, records   | `webInMemory`      |
 * | `Progress` | (none)      | `packages/cli` (stderr); default: quiet    | the same                        | `progressRecorder` |
 * | `Approval` | (none)      | `packages/cli` (a prompt); default: yes    | never asked                     | the default        |
 * | `Sql`      | `sql`       | `packages/cli` (libSQL, a minted token)    | `sqlPlanning`: reads run        | `sqlInMemory`      |
 * | `Terminal` | `terminal`  | `packages/cli` (exec WebSocket, raw mode)  | `terminalPlanning`: no session  | `terminalInMemory` |
 * | `LocalFile`| `local-files` | `packages/cli` (a file handle, by range) | the live one: it only reads     | `localFileInMemory`|
 * | `Remote`   | `remote`    | `packages/cli` (SSH and SFTP, `ssh2`)      | `remotePlanning`: lists, records| `remoteInMemory`   |
 * | `Vault`    | `vault`     | `packages/cli` (OS keychain, or 0600 file) | `vaultPlanning`: reads, records | `vaultInMemory`    |
 * | `Studio`   | `studio`    | `packages/cli` (a page on 127.0.0.1)       | `studioPlanning`: records       | `studioInMemory`   |
 *
 * Most `local` fields need no port: the interface reads the files before the
 * action runs (`LocalFiles`, `LocalDirectory`), with Effect's own
 * `FileSystem`. A `local: "ranges"` field (a video to upload) isn't read:
 * the action reads it a range at a time through `LocalFile`.
 */
import { Effect, Layer, Stream } from "effect";
import { Browser } from "./browser.ts";
import { Git } from "./git.ts";
import { LocalFile } from "./local-file.ts";
import type { Probe } from "./probe.ts";
import { Process } from "./process.ts";
import { Remote } from "./remote.ts";
import { Sql } from "./sql.ts";
import { Studio } from "./studio.ts";
import { Terminal } from "./terminal.ts";
import { Vault } from "./vault.ts";
import type { Web } from "./web.ts";
import { Workspace } from "./workspace.ts";

/** The capabilities the IR's `needs` names, for interfaces deciding what they offer. */
export { CAPABILITIES, type Capability, REMOTE_CAPABILITIES } from "@bunny.net/ir";
export * from "./approval.ts";
export * from "./browser.ts";
export * from "./git.ts";
export * from "./local-file.ts";
export * from "./plan.ts";
export * from "./probe.ts";
export * from "./process.ts";
export * from "./progress.ts";
export * from "./remote.ts";
export * from "./sql.ts";
export * from "./studio.ts";
export * from "./terminal.ts";
export * from "./vault.ts";
export * from "./web.ts";
export * from "./workspace.ts";

/** Every local port an action may reach. `Progress`, `Approval` and `Planning` have defaults, so they're never required. */
export type LocalPorts =
  | Process
  | Git
  | Browser
  | Probe
  | Workspace
  | Sql
  | Web
  | LocalFile
  | Terminal
  | Remote
  | Vault
  | Studio;

/**
 * The port each capability in the IR's `needs` opens. A handler is typed by
 * its actions' `needs` through this, so a use case that reaches a port its
 * action doesn't declare doesn't compile.
 */
export interface CapabilityPorts {
  readonly "local-files": LocalFile;
  readonly process: Process;
  readonly git: Git;
  readonly browser: Browser;
  readonly probe: Probe;
  readonly workspace: Workspace;
  readonly sql: Sql;
  readonly terminal: Terminal;
  readonly web: Web;
  readonly remote: Remote;
  readonly vault: Vault;
  readonly studio: Studio;
}

/** The ports an action needing `N` may reach. */
export type PortsFor<N extends keyof CapabilityPorts> = CapabilityPorts[N];

/**
 * `Process`, `Git`, `Browser`, `Workspace`, `Sql`, `LocalFile`, `Terminal`, `Remote`, `Vault` and `Studio` for an interface that
 * doesn't offer them (MCP; the stdio server's host may pass a `Vault` in over this one). It never mounts an action
 * that needs one, so a call is a bug, and dies saying where.
 */
export const localUnavailable = (
  where: string,
): Layer.Layer<Process | Git | Browser | Workspace | Sql | LocalFile | Terminal | Remote | Vault | Studio> => {
  const refuse = (capability: string) => Effect.die(new Error(`${capability} isn't available in ${where}`));
  return Layer.mergeAll(
    Layer.succeed(Process, { run: () => refuse("process") }),
    Layer.succeed(Git, { repository: () => refuse("git"), clone: () => refuse("git"), init: () => refuse("git") }),
    Layer.succeed(Browser, { open: () => refuse("browser") }),
    Layer.succeed(Workspace, {
      exists: () => refuse("workspace"),
      list: () => refuse("workspace"),
      files: () => refuse("workspace"),
      read: () => refuse("workspace"),
      write: () => refuse("workspace"),
      remove: () => refuse("workspace"),
    }),
    Layer.succeed(Sql, { run: () => refuse("sql"), transaction: () => refuse("sql") }),
    Layer.succeed(Terminal, {
      interactive: false,
      size: undefined,
      choose: () => refuse("terminal"),
      write: () => refuse("terminal"),
      say: () => refuse("terminal"),
      open: () => refuse("terminal"),
    }),
    Layer.succeed(Remote, {
      exec: () => refuse("remote"),
      shell: () => refuse("remote"),
      list: () => refuse("remote"),
      upload: () => refuse("remote"),
      download: () => refuse("remote"),
    }),
    Layer.succeed(Vault, {
      save: () => refuse("vault"),
      read: () => refuse("vault"),
      list: () => refuse("vault"),
      remove: () => refuse("vault"),
    }),
    Layer.succeed(Studio, { serve: () => refuse("studio") }),
    Layer.succeed(LocalFile, {
      read: () => refuse("local-files"),
      stream: () => Stream.die(new Error(`local-files isn't available in ${where}`)),
      sha256: () => refuse("local-files"),
    }),
  );
};
