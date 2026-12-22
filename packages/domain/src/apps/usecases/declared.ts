/**
 * bunny.jsonc's `apps` section: deploy's read (`apps.deployed`), and the
 * app made (`apps.create`) or changed (`apps.update`) to match it.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type { AppsCreateInput, AppsUpdateInput } from "../../generated/inputs.ts";
import { InvalidObject, stoppedAt } from "../../kernel/errors.ts";
import { AppId, idFrom } from "../../kernel/ids.ts";
import { Planning } from "../../kernel/ports/index.ts";
import { commandOf, deployedAppFromResources, envBody, variablesOf } from "../mapping.ts";
import type { DeployedApp } from "../model/app.ts";
import { imageParts, sameImage } from "../model/images.ts";
import { containerIdOf, OBJECT, readWire } from "./app.ts";
import { containerRequest, entryPointOf, registryOf, registryServing } from "./containers.ts";

/** The app as bunny.jsonc describes it: deploy's read. */
export const readDeployedApp = (id: AppId) => Effect.flatMap(readWire(id), deployedAppFromResources);

export type Declared = NonNullable<AppsUpdateInput["containers"]>[string];

/** A declared container that can be added: it names its image. */
const addable = (name: string, declared: Declared) =>
  declared.image !== undefined
    ? Effect.succeed({ ...declared, image: declared.image })
    : Effect.fail(
        new CommandInputError({
          message: `containers.${name} has no image, so it can't be added`,
          hint: "Give it an image, or build it first with `bunny apps deploy --container " + name + "`.",
        }),
      );

/**
 * Make the app with its containers in one request, which also rolls it out,
 * then read it back: the API answers with the id only.
 */
export const createApp = (input: AppsCreateInput) =>
  Effect.gen(function* () {
    const declared = Object.entries(input.containers ?? {});
    if (declared.length === 0) {
      return yield* new CommandInputError({ message: "An app needs at least one container" });
    }
    const containers = yield* Effect.forEach(declared, ([name, each]) =>
      Effect.gen(function* () {
        const container = yield* addable(name, each);
        return containerRequest(name, container, yield* registryOf(container.registry, container.image));
      }),
    );
    const min = input.min ?? 1;
    const created = yield* read("apps.create", {
      params: {},
      body: {
        name: input.name,
        runtimeType: "shared",
        autoScaling: { min, max: input.max ?? min },
        regionSettings: { allowedRegionIds: input.regions, requiredRegionIds: input.regions },
        containerTemplates: containers,
      },
    });
    const id = Option.getOrUndefined(idFrom(AppId, created.id));
    // A dry run: nothing made, so nothing to read back. The app as it would be made.
    if (id === undefined && (yield* Planning) !== undefined) {
      const planned: DeployedApp = {
        id: AppId.make(`<new app ${input.name}>`),
        name: input.name,
        status: "planned",
        containers: declared.map(([name, each]) => ({
          name,
          image: each.image ?? "",
          registry: each.registry ?? "",
          ...(each.port !== undefined ? { port: each.port } : {}),
          env: { ...(each.env ?? {}) },
        })),
        regions: [...input.regions],
        scaling: { min, max: input.max ?? min },
      };
      return planned;
    }
    if (id === undefined) {
      return yield* new InvalidObject({ object: OBJECT, id: created.id, issue: "the API didn't say the new app's id" });
    }

    return yield* readDeployedApp(id).pipe(
      Effect.mapError(stoppedAt("Reading the new app back", { app: { id, name: input.name } }, id)),
    );
  });

const sameWords = (a: ReadonlyArray<string> | undefined, b: ReadonlyArray<string> | undefined) =>
  JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/**
 * Change what bunny.jsonc says changed, then roll out once: containers it
 * names that the app lacks are added; for the others their image, registry
 * and command, then their variables (sent whole, the others kept); then the
 * app's regions and scaling, saved without a rollout of their own.
 * Containers bunny.jsonc doesn't name are left alone. A failure part-way is
 * `Incomplete`, with what's changed.
 */
export const updateApp = (id: AppId, input: AppsUpdateInput) =>
  Effect.gen(function* () {
    const app = yield* readWire(id);
    const completed: Record<string, unknown> = {};
    const step = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((error) =>
          Object.keys(completed).length === 0 ? error : stoppedAt(name, completed)(error as { message: string }),
        ),
        Effect.tap(() =>
          Effect.sync(() => {
            completed[name] = true;
          }),
        ),
      );

    for (const [name, declared] of Object.entries(input.containers ?? {})) {
      const container = app.containerTemplates.find((each) => each.name === name);
      if (!container) {
        const adding = yield* addable(name, declared);
        const registry = yield* registryOf(adding.registry, adding.image);
        yield* step(
          `Adding ${name}`,
          run("apps.containers.add", { params: { appId: id }, body: containerRequest(name, adding, registry) }),
        );
        continue;
      }
      const containerId = yield* containerIdOf(id, container);
      const image =
        declared.image !== undefined && !sameImage(declared.image, container.image) ? declared.image : undefined;
      const registry =
        declared.registry !== undefined
          ? yield* registryOf(declared.registry, declared.image ?? container.image)
          : image !== undefined
            ? yield* registryServing(image)
            : undefined;
      const command =
        declared.command !== undefined && !sameWords(declared.command, commandOf(container))
          ? declared.command
          : undefined;
      if (image !== undefined || (registry !== undefined && registry !== container.imageRegistryId) || command) {
        yield* step(
          `Changing ${name}`,
          run("apps.containers.update", {
            params: { appId: id, containerId },
            body: {
              ...(image !== undefined ? imageParts(image) : {}),
              ...(registry !== undefined ? { imageRegistryId: registry } : {}),
              ...(command ? { entryPoint: entryPointOf(command) } : {}),
            },
          }),
        );
      }
      if (declared.env !== undefined) {
        const now = variablesOf(container.environmentVariables);
        const wanted = { ...now, ...declared.env };
        if (Object.entries(wanted).some(([key, value]) => now[key] !== value)) {
          yield* step(
            `Setting ${name}'s variables`,
            run("apps.containers.set-env", { params: { appId: id, containerId }, body: envBody(wanted) }),
          );
        }
      }
    }
    if (input.regions !== undefined || input.min !== undefined || input.max !== undefined) {
      const min = input.min ?? app.autoScaling?.min ?? 1;
      yield* step(
        "Changing where it runs and how it scales",
        run("apps.update", {
          params: { appId: id },
          body: {
            ...(input.regions !== undefined
              ? { regionSettings: { allowedRegionIds: input.regions, requiredRegionIds: input.regions } }
              : {}),
            ...(input.min !== undefined || input.max !== undefined
              ? { autoScaling: { min, max: input.max ?? Math.max(min, app.autoScaling?.max ?? min) } }
              : {}),
            // One rollout for everything, below.
            deploy: false,
          },
        }),
      );
    }
    yield* step("Rolling it out", run("apps.rollout", { params: { appId: id } }));

    return yield* readDeployedApp(id);
  });
