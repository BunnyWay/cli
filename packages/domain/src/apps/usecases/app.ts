/**
 * The app itself, and what every other use case starts from: reading it.
 *
 * `show` reads the app and its overview together. The overview is what's
 * running now; an app that was never deployed (or the API, briefly) may not
 * have one, so the app is shown without it rather than not at all.
 */
import { read } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import { InvalidObject, notFoundAs } from "../../kernel/errors.ts";
import { type AppId, ContainerId, idFrom } from "../../kernel/ids.ts";
import { appFromResources } from "../mapping.ts";

export const OBJECT = "App";

export const readWire = (id: AppId) => read("apps.get", { params: { appId: id } }).pipe(notFoundAs(OBJECT, id));

/** The app, with what's running now when the API can say. */
export const readApp = (id: AppId) =>
  Effect.gen(function* () {
    const [app, overview] = yield* Effect.all(
      [
        readWire(id),
        // Only the API saying no is left out: an unreachable API or a garbled answer still fails.
        read("apps.overview", { params: { appId: id } }).pipe(
          Effect.map(Option.some),
          Effect.catchIf(
            (error) => error._tag === "ApiRejected",
            () => Effect.succeed(Option.none()),
          ),
        ),
      ],
      { concurrency: 2 },
    );

    return yield* appFromResources(app, Option.getOrUndefined(overview));
  });

/** A container's id as the API's paths take it. */
export const containerIdOf = (id: AppId, container: { readonly id: string; readonly name: string }) =>
  Effect.gen(function* () {
    const containerId = Option.getOrUndefined(idFrom(ContainerId, container.id));
    if (containerId === undefined) {
      return yield* new InvalidObject({ object: OBJECT, id, issue: `container ${container.name} has no id` });
    }
    return containerId;
  });
