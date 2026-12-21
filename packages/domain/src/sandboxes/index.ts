/**
 * Sandboxes' code. The four objects (`sandbox`, `sandbox files`, `sandbox
 * env`, `sandbox url`) are data in generator/overlay/sandbox.ts → the IR, with
 * what a sandbox is made of (image, volume, SSH port) in each action's
 * `args`. What data can't say is registered here:
 *
 * - `sandbox.create`, `sandbox.list`, `sandbox.delete`: the Magic Containers
 *   app a sandbox is, found by name among the account's apps; create makes
 *   its agent token and waits for its SSH address.
 * - `sandbox.exec`, `sandbox.ssh`, `sandbox.files.list`, `sandbox.files.cp`:
 *   its shell and files through the `Remote` port (SSH, the token kept there).
 * - `sandbox.env.*`: its container's variables, the token kept and hidden.
 * - `sandbox.url.*`: CDN endpoints for its ports, without the image's own.
 *
 * Each is typed by the generated input of the action naming it.
 */
import { ir } from "@bunny.net/ir/data";
import { Effect, Schema } from "effect";
import type { HandlerContext, Handlers } from "../kernel/from-ir.ts";
import {
  Sandbox,
  SandboxArgs,
  SandboxCopy,
  SandboxDeleted,
  SandboxEnv,
  SandboxExec,
  Sandboxes,
  SandboxFiles,
  SandboxShell,
  type SandboxSpec,
  SandboxUrls,
} from "./model.ts";
import {
  addSandboxUrl,
  copySandboxFile,
  createSandbox,
  deleteSandbox,
  execInSandbox,
  listSandboxes,
  listSandboxFiles,
  listSandboxUrls,
  readSandboxEnv,
  removeSandboxEnv,
  removeSandboxUrl,
  sandboxChoices,
  setSandboxEnv,
  sshIntoSandbox,
} from "./usecases.ts";

export * from "./model.ts";
export * from "./usecases.ts";

/** What a sandbox is made of, from the action's `args`. */
const specOf = (context: HandlerContext): SandboxSpec =>
  Schema.decodeUnknownSync(SandboxArgs)(context.action.args).sandbox;

/** For picking one, which no action's `args` reach: the same data, from `sandbox list` in the IR. */
const listedSpec = () =>
  Schema.decodeUnknownSync(SandboxArgs)(
    ir.objects.find((object) => object.path.join(" ") === "sandbox")?.actions.find((action) => action.name === "list")
      ?.args,
  ).sandbox;

const using =
  <I, A, E, R>(run: (spec: SandboxSpec, input: I) => Effect.Effect<A, E, R>) =>
  (context: HandlerContext, _: unknown, input: I) =>
    Effect.suspend(() => run(specOf(context), input));

export const handlers: Handlers = {
  outputs: {
    Sandbox,
    Sandboxes,
    SandboxDeleted,
    SandboxExec,
    SandboxShell,
    SandboxFiles,
    SandboxCopy,
    SandboxEnv,
    SandboxUrl: SandboxUrls,
    SandboxUrls,
  },
  actions: {
    "sandbox.create": using(createSandbox),
    "sandbox.list": (context) => Effect.suspend(() => listSandboxes(specOf(context))),
    "sandbox.delete": using(deleteSandbox),
    "sandbox.exec": using(execInSandbox),
    "sandbox.ssh": using(sshIntoSandbox),
    "sandbox.files.list": using(listSandboxFiles),
    "sandbox.files.cp": using(copySandboxFile),
    "sandbox.env.list": using(readSandboxEnv),
    "sandbox.env.set": using(setSandboxEnv),
    "sandbox.env.remove": using(removeSandboxEnv),
    "sandbox.url.add": using(addSandboxUrl),
    "sandbox.url.list": using(listSandboxUrls),
    "sandbox.url.remove": using(removeSandboxUrl),
  },
  choices: { "sandbox.choices": () => Effect.suspend(() => sandboxChoices(listedSpec())) },
};
