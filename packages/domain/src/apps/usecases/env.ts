/**
 * A container's variables: `apps env list`, `set` and `remove`, and the
 * project's .env through the Workspace port (`apps env pull` and `push`).
 *
 * A container's variables are replaced as a whole by the API, so setting or
 * removing one reads them, changes that one, and sends them all back.
 */
import { CommandInputError, read } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type {
  AppsEnvListInput,
  AppsEnvPullInput,
  AppsEnvPushInput,
  AppsEnvRemoveInput,
  AppsEnvSetInput,
} from "../../generated/inputs.ts";
import { pullDotenv, readDotenvFile, requireSet } from "../../kernel/dotenv.ts";
import { InvalidObject } from "../../kernel/errors.ts";
import { type AppId, ContainerId, idFrom } from "../../kernel/ids.ts";
import { type AppWire, appEnvFromResources, envBody, variablesOf } from "../mapping.ts";
import { type AppEnvPull, type AppEnvPush, pickContainer, pushedVariables } from "../model/app.ts";
import { OBJECT, readWire } from "./app.ts";

/** The app and the container named, or its only one. */
const containerOf = (id: AppId, wanted: string | undefined) =>
  Effect.gen(function* () {
    const app: AppWire = yield* readWire(id);
    const { found, problem } = pickContainer(app.containerTemplates, wanted);
    if (!found) return yield* new CommandInputError({ message: problem ?? "No container" });

    return { app, container: found };
  });

export const readEnv = (id: AppId, input: AppsEnvListInput) =>
  Effect.gen(function* () {
    const { app, container } = yield* containerOf(id, input.container);

    return yield* appEnvFromResources(app, container, variablesOf(container.environmentVariables));
  });

/** Send the container's whole list back, and show what the API kept. */
const replaceEnv = (
  id: AppId,
  app: Pick<AppWire, "id" | "name">,
  container: { readonly id: string; readonly name: string },
  variables: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const containerId = Option.getOrUndefined(idFrom(ContainerId, container.id));
    if (containerId === undefined) {
      return yield* new InvalidObject({ object: OBJECT, id, issue: `container ${container.name} has no id` });
    }
    const answer = yield* read("apps.containers.set-env", {
      params: { appId: id, containerId },
      body: envBody(variables),
    });
    // The answer is the container as changed; a dry run's stand-in has no variables, so it shows what was sent.
    const kept = answer.environmentVariables ? variablesOf(answer.environmentVariables) : variables;

    return yield* appEnvFromResources(app, container, kept);
  });

export const setEnv = (id: AppId, input: AppsEnvSetInput) =>
  Effect.gen(function* () {
    const { app, container } = yield* containerOf(id, input.container);
    const variables = { ...variablesOf(container.environmentVariables), [input.name]: input.value };

    return yield* replaceEnv(id, app, container, variables);
  });

export const removeEnv = (id: AppId, input: AppsEnvRemoveInput) =>
  Effect.gen(function* () {
    const { app, container } = yield* containerOf(id, input.container);
    const variables = variablesOf(container.environmentVariables);
    if (!(input.name in variables)) {
      return yield* new CommandInputError({ message: `${container.name} has no variable ${input.name}` });
    }
    const { [input.name]: _, ...rest } = variables;

    return yield* replaceEnv(id, app, container, rest);
  });

/**
 * Write the container's variables into the env file: each set where the
 * file has it, added where it doesn't, every other line kept, the file
 * readable by you only. Magic Containers has no secrets apart from its
 * variables, so every one is written; the result names them, never values.
 */
export const pullEnv = (id: AppId, input: AppsEnvPullInput) =>
  Effect.gen(function* () {
    const { app, container } = yield* containerOf(id, input.container);
    const variables = Object.entries(variablesOf(container.environmentVariables)).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const { added, changed } = yield* pullDotenv(input.file, variables);
    const pulled: AppEnvPull = {
      app: { id, name: app.name },
      container: { id: container.id, name: container.name },
      file: input.file,
      added,
      changed,
    };

    return pulled;
  });

/**
 * Set the container's variables from the env file, as the released CLI's
 * `apps env push`: merged with the ones it has (or, with `--replace`, the
 * file's alone), sent in one request, since the API replaces the list
 * whole. Nothing differing sends nothing, so the container isn't restarted
 * for nothing. Values are never in the result.
 */
export const pushEnv = (id: AppId, input: AppsEnvPushInput) =>
  Effect.gen(function* () {
    const entries = yield* readDotenvFile(input.file);
    const only = new Set(input.only ?? []);
    yield* requireSet(input.file, "--only", only, new Set(entries.map((entry) => entry.key)));
    const chosen = entries.filter((entry) => only.size === 0 || only.has(entry.key));
    if (chosen.length === 0) return yield* new CommandInputError({ message: `${input.file} sets no variables` });

    const { app, container } = yield* containerOf(id, input.container);
    const current = variablesOf(container.environmentVariables);
    const { next, added, changed, removed } = pushedVariables(
      current,
      chosen.map((entry) => [entry.key, entry.value] as const),
      input.replace,
    );
    const unchanged = added.length + changed.length + removed.length === 0;
    if (!unchanged) yield* replaceEnv(id, app, container, next);
    const pushed: AppEnvPush = {
      app: { id, name: app.name },
      container: { id: container.id, name: container.name },
      file: input.file,
      added,
      changed,
      removed,
      unchanged,
    };

    return pushed;
  });
