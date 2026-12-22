/**
 * Images as people write them, the registries serving them, the tags and
 * repositories `apps deploy` builds to, and how far a rollout has got.
 */
import { Schema } from "effect";
import { AppId } from "../../kernel/ids.ts";

/** One container `apps deploy` deployed: the image it runs now, how it got there, and how to go back. */
export const DeployedImage = Schema.Struct({
  container: Schema.Struct({ id: Schema.String, name: Schema.String }),
  image: Schema.NonEmptyString,
  /** Built here with docker, rather than given. */
  built: Schema.Boolean,
  pushed: Schema.Boolean,
  /** The app didn't have it: `apps deploy` added it, from bunny.jsonc. */
  added: Schema.optionalKey(Schema.Boolean),
  /** The image it ran before, and the command that goes back to it. */
  previous: Schema.optionalKey(Schema.String),
  rollback: Schema.optionalKey(Schema.String),
});
export type DeployedImage = typeof DeployedImage.Type;

/** What `apps deploy` did: each container's new image, one rollout, one wait. */
export const AppDeploy = Schema.Struct({
  app: Schema.Struct({ id: AppId, name: Schema.String }),
  containers: Schema.NonEmptyArray(DeployedImage),
  /** The app was rolled out to the images (not with --no-push). */
  rolledOut: Schema.Boolean,
  /** Every instance of those containers runs its new image: `true`, or `false` with --no-wait, or not rolled out. */
  running: Schema.Boolean,
  address: Schema.optionalKey(Schema.String),
  /** Variables of an added container that name other bunny.jsonc entries: `bunny deploy` sets them. */
  later: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type AppDeploy = typeof AppDeploy.Type;

/** What `--registry` and bunny.jsonc call bunny.net's own registry. */
export const BUNNY = "bunny";

/** bunny.net's registry's id, as the released CLI has it, when the account's list doesn't say. */
export const BUNNY_REGISTRY_ID = "9808";

/** Docker Hub, by every name an image or a registry gives it. */
const DOCKER_HUB = new Set(["docker.io", "index.docker.io", "registry-1.docker.io", "registry.hub.docker.com"]);

/**
 * The registry host an image names, or none for Docker Hub's short form
 * (`nginx`, `acme/api`): only a first segment with a `.` or `:`, or
 * `localhost`, is a host.
 */
export const imageHost = (ref: string): string | undefined => {
  const [first, ...rest] = ref.split("/");
  if (rest.length === 0 || !first) return undefined;
  return first.includes(".") || first.includes(":") || first === "localhost" ? first : undefined;
};

/**
 * An image as the API takes it: `ghcr.io/acme/api:v1` is namespace `acme`,
 * name `api`, tag `v1`. Docker Hub's official images (`postgres`) are in
 * `library`, which the API wants said; no tag is `latest`.
 */
export const imageParts = (ref: string) => {
  const [path = ref, digest] = ref.split("@", 2);
  const slash = path.lastIndexOf("/");
  const colon = path.lastIndexOf(":");
  const tagged = colon > slash;
  const repository = tagged ? path.slice(0, colon) : path;
  const host = imageHost(repository);
  const segments = (host ? repository.slice(host.length + 1) : repository).split("/");
  const name = segments.pop() ?? repository;

  return {
    image: ref,
    imageName: name,
    imageNamespace: segments.length > 0 ? segments.join("/") : "library",
    imageTag: tagged ? path.slice(colon + 1) : "latest",
    ...(digest ? { imageDigest: digest } : {}),
  };
};

/** One image, however it's written: Docker Hub's host and `library/` are implied, a digest pins the same tag. */
const canonical = (ref: string) => {
  const [path = ref] = ref.split("@", 1);
  const host = imageHost(path);
  const rest = host ? path.slice(host.length + 1) : path;
  const hub = host === undefined || DOCKER_HUB.has(host);
  const named = hub && !rest.includes("/") ? `library/${rest}` : rest;
  const slash = named.lastIndexOf("/");
  const withTag = named.lastIndexOf(":") > slash ? named : `${named}:latest`;

  return `${hub ? "docker.io" : host}/${withTag}`.toLowerCase();
};

export const sameImage = (a: string, b: string) => canonical(a) === canonical(b);

/** A registry record that serves an image's host: one whose user owns the image's namespace first. */
export const registryFor = <
  R extends { readonly hostName?: string | undefined; readonly userName?: string | null | undefined },
>(
  registries: ReadonlyArray<R>,
  ref: string,
): R | undefined => {
  const host = imageHost(ref) ?? "docker.io";
  const hub = DOCKER_HUB.has(host);
  const serving = registries.filter((registry) => {
    const theirs = (registry.hostName ?? "").toLowerCase();
    return theirs === host.toLowerCase() || (hub && DOCKER_HUB.has(theirs));
  });
  const owner = imageParts(ref).imageNamespace.toLowerCase();

  return serving.find((registry) => registry.userName?.toLowerCase() === owner) ?? serving[0];
};

/** A name as an image repository takes it: lowercase, words joined by `-`. */
const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** Where a build goes on a registry: under its user (or namespace), named for the app and container. */
export const buildRepository = (owner: string | undefined, app: string, container: string) =>
  [owner ? slug(owner) : undefined, slug(`${app}-${container}`)].filter(Boolean).join("/");

/** A build's tag: the commit and the time, as the released CLI tags (`a1b2c3d-1709312000`), or the time alone. */
export const buildTag = (sha: string | undefined, unixSeconds: number) =>
  sha ? `${sha.slice(0, 7)}-${unixSeconds}` : String(unixSeconds);

/** Where a rollout stands: the app, and every instance of one container on one image. */
export const rolloutOf = (
  overview: {
    readonly status?: string | undefined;
    readonly regions?:
      | ReadonlyArray<{
          readonly pods?:
            | ReadonlyArray<{
                readonly containers?:
                  | ReadonlyArray<{
                      readonly name?: string | undefined;
                      readonly status?: string | undefined;
                      readonly image?: string | null | undefined;
                    }>
                  | undefined;
              }>
            | undefined;
        }>
      | undefined;
  },
  container: string,
  image: string,
) => {
  const instances = (overview.regions ?? [])
    .flatMap((region) => region.pods ?? [])
    .flatMap((pod) => pod.containers ?? [])
    .filter((each) => each.name === container);
  const done = instances.filter(
    (each) => each.status === "ready" && (each.image == null || sameImage(each.image, image)),
  ).length;

  return {
    ready: overview.status === "active" && instances.length > 0 && done === instances.length,
    note: `${overview.status ?? "unknown"}, ${done} of ${instances.length} ready on the new image`,
  };
};
