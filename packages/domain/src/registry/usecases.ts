/**
 * bunny.net's container registry, through the `Registry` port (its OCI
 * API) and, for a push, the `Process` port (docker).
 */
import { qualifyRepository, REGISTRY_PREVIEW_HINT, Registry, RegistryFailed } from "@bunny.net/catalogue";
import { Effect } from "effect";
import { docker, dockerLogin } from "../apps/index.ts";
import type { RegistryPushInput, RegistryTagsInput } from "../generated/inputs.ts";
import { repositoriesFrom, shortName, tagsFrom } from "./mapping.ts";
import { parseImageRef, RegistryPush } from "./model.ts";

/** Where a local image goes: the repository and tag it has unless they're given, under the account's id. */
export const targetRef = (
  host: string,
  namespace: string,
  source: string,
  repository: string | undefined,
  tag: string | undefined,
) => {
  const parsed = parseImageRef(source);
  const stored = qualifyRepository(repository ?? parsed.name, namespace);
  const finalTag = tag ?? parsed.tag;
  return {
    reference: `${host}/${stored}:${finalTag}`,
    repository: stored,
    display: shortName(stored, namespace),
    tag: finalTag,
  };
};

/** Every repository, by the name people push to, in order. */
export const listRepositories = Effect.gen(function* () {
  const registry = yield* Registry;
  const namespace = yield* registry.namespace;
  const stored = yield* registry.repositories;
  return repositoriesFrom(stored, namespace);
});

/**
 * One repository's tags. The registry answers 404 both for a repository it
 * doesn't have and for an account without the registry, so a 404 asks the
 * catalog which it is.
 */
export const listTags = (input: RegistryTagsInput) =>
  Effect.gen(function* () {
    const registry = yield* Registry;
    const namespace = yield* registry.namespace;
    const stored = qualifyRepository(input.repository, namespace);
    const display = shortName(stored, namespace);
    const tags = yield* registry.tags(stored).pipe(
      Effect.catchIf(
        (error) => error._tag === "RegistryFailed" && error.status === 404,
        (error) =>
          Effect.flatMap(registry.repositories, (all) =>
            all.includes(stored)
              ? Effect.fail(error)
              : Effect.fail(
                  new RegistryFailed({
                    reason: `There's no repository ${display} in bunny.net's container registry`,
                    status: 404,
                    hint: "See the repositories with `bunny registry list`.",
                  }),
                ),
          ),
      ),
    );
    return tagsFrom(stored, namespace, tags);
  });

/** Push a local image: tag it for the registry, log docker in with the account key, push. */
export const pushImage = (input: RegistryPushInput) =>
  Effect.gen(function* () {
    const registry = yield* Registry;
    // Asking for the namespace first also says, before docker runs, whether the account has the registry.
    const namespace = yield* registry.namespace;
    yield* registry.repositories;
    const target = targetRef(registry.host, namespace, input.image, input.repository, input.tag);
    yield* docker(
      ["tag", input.image, target.reference],
      `Check that ${input.image} exists locally: \`docker images\`.`,
      {
        io: "capture",
      },
    );
    yield* dockerLogin(registry.host);
    yield* docker(["push", target.reference], `Try again; if it keeps failing: ${REGISTRY_PREVIEW_HINT}`);
    return RegistryPush.make({ reference: target.reference, repository: target.display, tag: target.tag });
  });
