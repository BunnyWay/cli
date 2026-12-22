/**
 * Sandboxes: Linux machines with a persistent /workplace, for you or an
 * agent to run commands and keep files in. There's no API of their own: a
 * sandbox is a Magic Containers app made and read through the generated
 * `apps` commands, and its shell and files are reached over SSH through the
 * `Remote` port, which reads the agent token from the app and keeps it.
 * Nothing about a sandbox is kept on this machine (bunny.jsonc included):
 * the account's apps are the list.
 *
 * Owner: the Magic Containers team (see .github/CODEOWNERS).
 * Spec: none of its own; built on specs/containers.json.
 */
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

/**
 * What a sandbox is made of, as the released CLI and `@bunny.net/sandbox`
 * make one: a Magic Containers app named `sandbox-<name>` running bunny.net's
 * sandbox agent image (an SSH server on an Anycast port, root's password
 * the agent token in its `AGENT_TOKEN` variable), with a volume at the
 * workplace. Data the handlers take, so a new image or port is a change here.
 */
const SANDBOX = {
  prefix: "sandbox-",
  container: "agent",
  image: { registryId: "1156", namespace: "bunnyway", name: "sandbox-agent", tag: "latest" },
  volume: "workplace",
  workplace: "/workplace",
  sshPort: 8023,
  sshEndpoint: "ssh",
  tokenVariable: "AGENT_TOKEN",
  /** Endpoints the image needs, which `sandbox url list` doesn't show. */
  hiddenEndpoints: ["ssh", "api"],
} as const;

const SANDBOX_NAME = {
  regex: "[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?",
  message: "a sandbox's name: lowercase letters, digits and '-', at most 40",
};

/** Which sandbox, by name: picked from the account's sandboxes at a terminal. */
const sandboxName: FieldOverlay = {
  key: "name",
  type: "string",
  required: true,
  positional: true,
  pattern: SANDBOX_NAME,
  description: "The sandbox, by name",
  ask: { message: "Sandbox", choices: { handler: "sandbox.choices" } },
};

const sandboxArgs = { sandbox: SANDBOX };

const sandbox: ObjectOverlay = {
  path: ["sandbox"],
  singular: "sandbox",
  description: "Cloud sandboxes: Linux machines on Magic Containers to run commands and keep files in",
  id: { name: "sandbox", schema: "TextId" },
  actions: [
    {
      name: "create",
      summary: "Create a sandbox and wait until it can be reached",
      target: "none",
      readOnly: false,
      fields: [
        { ...sandboxName, ask: { message: "Sandbox name" }, description: "Its name" },
        {
          key: "region",
          type: "string",
          default: "AMS",
          description: "The region it runs in, e.g. AMS, NY, LA (bunny apps regions list)",
        },
        { key: "disk", type: "integer", default: 10, description: "The size of its /workplace volume, in GB" },
        { key: "env", type: "map", description: "Environment variables it starts with" },
      ],
      handler: "sandbox.create",
      args: sandboxArgs,
      output: "Sandbox",
    },
    {
      name: "list",
      summary: "List your sandboxes",
      target: "none",
      readOnly: true,
      handler: "sandbox.list",
      args: sandboxArgs,
      output: "Sandboxes",
    },
    {
      name: "delete",
      summary: "Delete a sandbox and its /workplace",
      target: "none",
      readOnly: false,
      destructive: true,
      fields: [sandboxName],
      handler: "sandbox.delete",
      args: sandboxArgs,
      output: "SandboxDeleted",
    },
    {
      name: "exec",
      summary: "Run a command in a sandbox and exit with its code",
      target: "none",
      readOnly: false,
      fields: [
        sandboxName,
        {
          key: "command",
          type: "list",
          required: true,
          positional: true,
          description: "The command, after `--`: run as words (no shell), its output shown as it comes",
        },
        { key: "cwd", type: "string", default: "/workplace", description: "The directory it runs in" },
        {
          // The CLI's own --timeout is each API request's.
          key: "limit",
          flag: "time-limit",
          type: "integer",
          description: "Seconds it may run for; past them it's stopped and the CLI exits 124",
        },
      ],
      handler: "sandbox.exec",
      args: sandboxArgs,
      output: "SandboxExec",
      needs: ["remote"],
      exitCode: "exitCode",
      streams: true,
    },
    {
      name: "ssh",
      summary: "Open a shell in a sandbox, in /workplace",
      target: "none",
      readOnly: false,
      fields: [sandboxName],
      handler: "sandbox.ssh",
      args: sandboxArgs,
      output: "SandboxShell",
      needs: ["remote"],
      exitCode: "exitCode",
      streams: true,
    },
  ],
};

/** `<sandbox>:<path>` in a sandbox, anything else a path here. */
const copyEnd = (key: "source" | "destination", description: string): FieldOverlay => ({
  key,
  type: "string",
  required: true,
  positional: true,
  description,
});

const sandboxFiles: ObjectOverlay = {
  path: ["sandbox", "files"],
  singular: "sandbox",
  description: "Files in a sandbox",
  id: { name: "sandbox", schema: "TextId" },
  actions: [
    {
      name: "list",
      summary: "List a directory in a sandbox: <sandbox> for /workplace, or <sandbox>:<path>",
      target: "none",
      readOnly: true,
      fields: [
        {
          key: "target",
          type: "string",
          required: true,
          positional: true,
          description: "The sandbox, or <sandbox>:<path>; a relative path is in /workplace",
        },
      ],
      handler: "sandbox.files.list",
      args: sandboxArgs,
      output: "SandboxFiles",
      needs: ["remote"],
    },
    {
      name: "cp",
      summary: "Copy a file into or out of a sandbox: one end is <sandbox>:<path>",
      target: "none",
      readOnly: false,
      fields: [
        copyEnd("source", "What to copy: a file here, or <sandbox>:<path>"),
        copyEnd(
          "destination",
          "Where to: <sandbox>:<path>, or a path here. A directory, or a path ending in /, keeps the file's name",
        ),
      ],
      handler: "sandbox.files.cp",
      args: sandboxArgs,
      output: "SandboxCopy",
      needs: ["remote"],
    },
  ],
};

const variableNames: FieldOverlay = {
  key: "names",
  type: "list",
  required: true,
  positional: true,
  description: "The variables' names",
};

/**
 * A sandbox's environment variables: its container's, without the agent
 * token, which can't be set or removed. Changing them restarts the sandbox
 * (the API replaces them as a whole, and rolls the app out); /workplace is kept.
 */
const sandboxEnv: ObjectOverlay = {
  path: ["sandbox", "env"],
  singular: "sandbox",
  description: "A sandbox's environment variables",
  id: { name: "sandbox", schema: "TextId" },
  actions: [
    {
      name: "list",
      summary: "List a sandbox's environment variables",
      target: "none",
      readOnly: true,
      fields: [sandboxName],
      handler: "sandbox.env.list",
      args: sandboxArgs,
      output: "SandboxEnv",
      secrets: ["variables"],
    },
    {
      name: "set",
      summary: "Set a sandbox's environment variables, keeping the others (it restarts; /workplace is kept)",
      target: "none",
      readOnly: false,
      fields: [
        sandboxName,
        { key: "variables", type: "list", required: true, positional: true, description: "NAME=value, one or more" },
      ],
      handler: "sandbox.env.set",
      args: sandboxArgs,
      output: "SandboxEnv",
      secrets: ["variables"],
    },
    {
      name: "remove",
      summary: "Remove some of a sandbox's environment variables (it restarts; /workplace is kept)",
      target: "none",
      readOnly: false,
      destructive: true,
      fields: [sandboxName, variableNames],
      handler: "sandbox.env.remove",
      args: sandboxArgs,
      output: "SandboxEnv",
      secrets: ["variables"],
    },
  ],
};

/** A sandbox's public URLs: a CDN endpoint per port, over plain HTTP into the sandbox. */
const sandboxUrl: ObjectOverlay = {
  path: ["sandbox", "url"],
  singular: "sandbox",
  description: "Public URLs for ports in a sandbox",
  id: { name: "sandbox", schema: "TextId" },
  actions: [
    {
      name: "add",
      summary: "Serve a port in a sandbox at a public URL, and wait for its address",
      target: "none",
      readOnly: false,
      fields: [
        sandboxName,
        {
          key: "port",
          type: "integer",
          required: true,
          positional: true,
          description: "The port a server in the sandbox listens on",
        },
        {
          key: "label",
          type: "string",
          pattern: { regex: "[A-Za-z0-9-]{1,50}", message: "a label: letters, digits and '-', at most 50" },
          description: "The URL's name. Default: port-<port>",
        },
      ],
      handler: "sandbox.url.add",
      args: sandboxArgs,
      output: "SandboxUrl",
    },
    {
      name: "list",
      summary: "List a sandbox's public URLs",
      target: "none",
      readOnly: true,
      fields: [sandboxName],
      handler: "sandbox.url.list",
      args: sandboxArgs,
      output: "SandboxUrls",
    },
    {
      name: "remove",
      summary: "Stop serving a sandbox's port at a public URL",
      target: "none",
      readOnly: false,
      destructive: true,
      fields: [
        sandboxName,
        {
          key: "url",
          type: "string",
          required: true,
          positional: true,
          description: "The URL's name, as `bunny sandbox url list` shows it (port-3000)",
        },
      ],
      handler: "sandbox.url.remove",
      args: sandboxArgs,
      output: "SandboxUrls",
    },
  ],
};

export const overlay: ProductOverlay = { objects: [sandbox, sandboxFiles, sandboxEnv, sandboxUrl] };
