/**
 * Magic Containers apps' code. Both objects (`apps` and `apps env`, their
 * fields, and the `apps` section a project links an app through) are data
 * in generator/overlay/apps.ts → the IR. What data can't say is registered here:
 *
 * - `apps.show`: the app and its overview, read together; the overview may be missing.
 * - `apps.env.list`, `apps.env.set`, `apps.env.remove`: one container's
 *   variables, picked by name or as the app's only container. The API
 *   replaces them as a whole, so a change reads them first.
 * - `apps.env.pull`, `apps.env.push`: the same variables to and from the
 *   project's `.env`, through the Workspace port (names only in results).
 * - `apps.create`, `apps.update`, `apps.deployed`: bunny.jsonc's `apps`
 *   section (deploy-only actions), its containers by name: each registry
 *   found by the image's host (or `bunny`), the app made in one request;
 *   containers added or changed per resource, then one rollout.
 * - `apps.deploy`: docker build, login and push through the Process port for
 *   each container bunny.jsonc builds, the commit for the tag through Git,
 *   each container pointed at its image (or added), one rollout, one wait.
 * - `apps.containers.list`, `apps.containers.add`: the app's containers;
 *   add takes an image as people write it.
 * - `apps.init`: the first-run walkthrough: a Dockerfile written for the
 *   project's language (the languages are data, in the action's `args`),
 *   the app in bunny.jsonc, and with `--deploy`, the app made from it.
 * - `apps.console`: a shell, or one command, in a running container through
 *   the Terminal port: the markers and pods in model/console.ts, the session in usecases/console.ts.
 *
 * The model and the use cases are folders, a file per concern.
 *
 * Each is typed by the generated input of the action naming it.
 */
import { Effect, Schema } from "effect";
import type { Handlers } from "../kernel/from-ir.ts";
import { App, AppContainers, AppEnv, AppEnvPull, AppEnvPush, DeployedApp } from "./model/app.ts";
import { AppConsole } from "./model/console.ts";
import { AppDeploy } from "./model/images.ts";
import { AppInit, DockerfileArgs } from "./model/init.ts";
import { readApp } from "./usecases/app.ts";
import { openConsole } from "./usecases/console.ts";
import { addContainer, listContainers } from "./usecases/containers.ts";
import { createApp, readDeployedApp, updateApp } from "./usecases/declared.ts";
import { deployApp } from "./usecases/deploy.ts";
import { pullEnv, pushEnv, readEnv, removeEnv, setEnv } from "./usecases/env.ts";
import { initApp } from "./usecases/init.ts";

export * from "./model/app.ts";
export * from "./model/console.ts";
export * from "./model/images.ts";
export * from "./model/init.ts";
export { readApp } from "./usecases/app.ts";
export { openConsole } from "./usecases/console.ts";
export { addContainer, listContainers } from "./usecases/containers.ts";
export { createApp, readDeployedApp, updateApp } from "./usecases/declared.ts";
export { deployApp } from "./usecases/deploy.ts";
export { pullEnv, pushEnv, readEnv, removeEnv, setEnv } from "./usecases/env.ts";
export { docker, dockerLogin } from "./usecases/images.ts";
export { initApp } from "./usecases/init.ts";

export const handlers: Handlers = {
  outputs: { App, AppEnv, AppEnvPull, AppEnvPush, AppInit, DeployedApp, AppDeploy, AppContainers, AppConsole },
  actions: {
    "apps.show": (_, id) => readApp(id),
    "apps.create": (_, __, input) => createApp(input),
    "apps.update": (_, id, input) => updateApp(id, input),
    "apps.deploy": (_, id, input) => deployApp(id, input),
    // The languages are the overlay's data (generator/overlay/content/apps/dockerfiles), in the action's `args`.
    "apps.init": (context, _, input) =>
      Effect.suspend(() => initApp(Schema.decodeUnknownSync(DockerfileArgs)(context.action.args).languages, input)),
    "apps.console": (_, id, input) => openConsole(id, input),
    "apps.containers.list": (_, id) => listContainers(id),
    "apps.containers.add": (_, id, input) => addContainer(id, input),
    "apps.env.list": (_, id, input) => readEnv(id, input),
    "apps.env.set": (_, id, input) => setEnv(id, input),
    "apps.env.remove": (_, id, input) => removeEnv(id, input),
    "apps.env.pull": (_, id, input) => pullEnv(id, input),
    "apps.env.push": (_, id, input) => pushEnv(id, input),
  },
  reads: { "apps.deployed": readDeployedApp },
};
