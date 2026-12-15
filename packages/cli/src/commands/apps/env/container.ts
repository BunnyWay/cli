import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { getApp } from "../api.ts";
import { resolveContainerId } from "../config.ts";
import { ID_DESCRIBE } from "../shared.ts";

/** The flags every env command takes. */
export const ENV_FLAGS = {
  id: flag.string("id", ID_DESCRIBE),
  container: flag.string("container", "Container name (defaults to primary)"),
} as const;

/** One container of an app and its variables, as a flat map in the API's order. */
export const containerEnv = (
  appId: string,
  containerName: string | undefined,
) =>
  Effect.gen(function* () {
    const app = yield* getApp(appId);
    const containerId = yield* fromLegacy(() =>
      resolveContainerId(app, containerName),
    );
    const container = app.containerTemplates.find((c) => c.id === containerId);
    const vars = container?.environmentVariables ?? [];
    const map: Record<string, string> = {};
    for (const v of vars) map[v.name] = v.value ?? "";
    return { containerId, name: container?.name, vars, map };
  });
