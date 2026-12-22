/**
 * `apps deploy`: build, push, roll out, wait.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Duration, Effect, Option } from "effect";
import type { AppsDeployInput } from "../../generated/inputs.ts";
import { stoppedAt } from "../../kernel/errors.ts";
import type { AppId } from "../../kernel/ids.ts";
import { waitFor } from "../../kernel/wait.ts";
import { type AppWire, appDeployOf, type ContainerWire } from "../mapping.ts";
import { pickContainer } from "../model/app.ts";
import { imageParts, rolloutOf, sameImage } from "../model/images.ts";
import { containerIdOf, readWire } from "./app.ts";
import { containerRequest, registryOf } from "./containers.ts";
import type { Declared } from "./declared.ts";
import { buildImage, newTag } from "./images.ts";

/** How long a rollout may take before `apps deploy` stops waiting. */
const ROLLOUT_TIMEOUT = Duration.minutes(10);

/** One container `apps deploy` deploys: on the app already, or only in bunny.jsonc so far. */
interface Target {
  readonly name: string;
  readonly existing?: ContainerWire;
  readonly declared?: Declared;
  readonly dockerfile: string;
  readonly context: string;
}

/**
 * Which containers to deploy: the one named (`--container`), else every
 * container bunny.jsonc builds (has a dockerfile), else the app's only one.
 */
const targetsOf = (app: AppWire, input: AppsDeployInput) =>
  Effect.gen(function* () {
    const declared = input.containers ?? {};
    const of = (name: string, existing: ContainerWire | undefined): Target => ({
      name,
      ...(existing ? { existing } : {}),
      ...(declared[name] ? { declared: declared[name] } : {}),
      dockerfile: input.dockerfile ?? declared[name]?.dockerfile ?? "Dockerfile",
      context: input.context ?? declared[name]?.context ?? ".",
    });
    const named = input.container;
    if (named !== undefined) {
      const existing = app.containerTemplates.find((each) => each.name === named || each.id === named);
      if (existing) return [of(existing.name, existing)];
      if (declared[named] && input.image === undefined) return [of(named, undefined)];
      const { problem } = pickContainer(app.containerTemplates, named);
      return yield* new CommandInputError({ message: problem ?? `No container ${named}` });
    }
    const building = Object.entries(declared).filter(([, each]) => each.dockerfile !== undefined);
    if (input.image === undefined && building.length > 0) {
      if (building.length > 1 && (input.dockerfile !== undefined || input.context !== undefined)) {
        return yield* new CommandInputError({
          message: `bunny.jsonc builds ${building.length} containers; --dockerfile and --context are for one`,
          hint: `Pick it with --container: ${building.map(([name]) => name).join(", ")}`,
        });
      }
      return building.map(([name]) =>
        of(
          name,
          app.containerTemplates.find((each) => each.name === name),
        ),
      );
    }
    const { found, problem } = pickContainer(app.containerTemplates, undefined);
    if (!found) return yield* new CommandInputError({ message: problem ?? "No container" });
    return [of(found.name, found)];
  });

/**
 * `bunny apps deploy`: build and push an image for each container with
 * docker (or take the one given), point each container at its image (adding
 * one bunny.jsonc has and the app lacks), roll the app out once, and wait
 * until every instance of them is ready on its new image. Once a container
 * points at its new image, a failure is `Incomplete`, with the images it
 * ran before.
 */
export const deployApp = (id: AppId, input: AppsDeployInput) =>
  Effect.gen(function* () {
    const app = yield* readWire(id);
    const targets = yield* targetsOf(app, input);
    const several = app.containerTemplates.length > 1;

    // The images: given, or built and pushed, one tag for all.
    const tag = input.image !== undefined ? undefined : (input.tag ?? (yield* newTag));
    const sources: Array<{ target: Target; image: string; registry: string; pushed: boolean }> = [];
    if (input.image !== undefined) {
      const [target] = targets as [Target];
      const registry = yield* registryOf(input.registry ?? target.declared?.registry, input.image);
      sources.push({ target, image: input.image, registry, pushed: false });
    } else {
      const loggedIn = new Set<string>();
      for (const target of targets) {
        const built = yield* buildImage(
          {
            app: app.name,
            container: target.name,
            dockerfile: target.dockerfile,
            context: target.context,
            // A container the app doesn't have yet goes where its first one does.
            registry:
              input.registry ??
              target.declared?.registry ??
              (target.existing ?? app.containerTemplates[0])?.imageRegistryId,
            ...(input.repository !== undefined && targets.length === 1 ? { repository: input.repository } : {}),
            tag: tag as string,
            push: input.push,
          },
          loggedIn,
        );
        sources.push({ target, ...built });
      }
    }
    const address = app.displayEndpoint?.address ? { address: app.displayEndpoint.address } : {};
    const built = input.image === undefined;
    if (built && !input.push) {
      return yield* appDeployOf({
        app: { id: app.id, name: app.name },
        containers: sources.map(({ target, image }) => ({
          container: { id: target.existing?.id ?? "", name: target.name },
          image,
          built,
          pushed: false,
        })) as [never],
        rolledOut: false,
        running: false,
        ...address,
      });
    }

    // Each container pointed at its image; one bunny.jsonc has and the app lacks is added.
    const done: Array<Record<string, unknown>> = [];
    const later: string[] = [];
    const completed: Record<string, unknown> = {};
    const incomplete = (step: string) => stoppedAt(step, completed);
    for (const { target, image, registry, pushed } of sources) {
      const failing = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        done.length === 0
          ? effect
          : effect.pipe(
              Effect.mapError((error) => incomplete(`Deploying ${target.name}`)(error as { message: string })),
            );
      if (target.existing) {
        const containerId = yield* containerIdOf(id, target.existing);
        yield* failing(
          run("apps.containers.update", {
            params: { appId: id, containerId },
            body: { ...imageParts(image), imageRegistryId: registry },
          }),
        );
        const previous = sameImage(target.existing.image, image) ? undefined : target.existing.image;
        const rollback = previous
          ? `bunny apps deploy ${previous} --app ${app.id}${several ? ` --container ${target.name}` : ""}`
          : undefined;
        completed[`${target.name}'s image`] = image;
        if (rollback) completed[`to put ${target.name} back`] = rollback;
        done.push({
          container: { id: target.existing.id, name: target.name },
          image,
          built,
          pushed,
          ...(previous ? { previous, rollback } : {}),
        });
        continue;
      }
      // Variables naming other bunny.jsonc entries (`${databases.main.url}`) are `bunny deploy`'s to set.
      const env: Record<string, string> = {};
      for (const [key, value] of Object.entries(target.declared?.env ?? {})) {
        if (value.includes("${")) later.push(`${target.name}: ${key}`);
        else env[key] = value;
      }
      yield* failing(
        run("apps.containers.add", {
          params: { appId: id },
          body: containerRequest(
            target.name,
            { image, port: target.declared?.port, command: target.declared?.command, env },
            registry,
          ),
        }),
      );
      completed[`${target.name}`] = `added, running ${image}`;
      done.push({ container: { id: "", name: target.name }, image, built, pushed, added: true });
    }

    yield* run("apps.rollout", { params: { appId: id } }).pipe(Effect.mapError(incomplete("Rolling the app out")));
    const ready = (overview: Parameters<typeof rolloutOf>[0]) =>
      sources.map(({ target, image }) => rolloutOf(overview, target.name, image));
    const running = input.wait
      ? Option.isSome(
          yield* waitFor({
            what: `${app.name} to run ${sources.length === 1 ? sources[0]?.image : "the new images"}`,
            poll: () => read("apps.overview", { params: { appId: id } }),
            until: (overview) => ready(overview).every((each) => each.ready),
            describe: (overview) =>
              ready(overview)
                .map((each, at) => (sources.length === 1 ? each.note : `${sources[at]?.target.name}: ${each.note}`))
                .join("; "),
            timeout: ROLLOUT_TIMEOUT,
            interval: Duration.seconds(2),
            maxInterval: Duration.seconds(10),
          }).pipe(Effect.mapError(incomplete("Waiting for the rollout"))),
        )
      : false;

    return yield* appDeployOf({
      app: { id: app.id, name: app.name },
      containers: done as [never],
      rolledOut: true,
      running,
      ...address,
      ...(later.length > 0 ? { later } : {}),
    });
  });
