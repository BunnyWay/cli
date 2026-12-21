/**
 * bunny.net's container registry: `bunny registry list|tags|push`. In
 * preview, behind a feature flag: every action fails with "isn't enabled on
 * this account" (`RegistryFailed`, exit 1) for an account without it.
 *
 * - `registry.list`, `registry.tags`: over the `Registry` port (the OCI
 *   distribution API on the registry's host), names shown without the
 *   account id they're stored under.
 * - `registry.push`: `docker tag`, `docker login` with the account key on
 *   stdin, `docker push`, through the Process port.
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { RegistryPush, RegistryRepositories, RegistryTags } from "./model.ts";
import { listRepositories, listTags, pushImage } from "./usecases.ts";

export * from "./model.ts";
export { listRepositories, listTags, pushImage, targetRef } from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { RegistryRepositories, RegistryTags, RegistryPush },
  actions: {
    "registry.list": () => listRepositories,
    "registry.tags": (_, __, input) => listTags(input),
    "registry.push": (_, __, input) => pushImage(input),
  },
};
