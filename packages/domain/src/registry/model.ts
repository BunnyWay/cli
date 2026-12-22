/**
 * bunny.net's container registry (registry.bunny.net) as people see it:
 * repositories by the name they push to, without the account id every
 * repository is stored under, and their tags.
 */
import { Schema } from "effect";

export const RegistryRepositories = Schema.Array(Schema.String);
export type RegistryRepositories = typeof RegistryRepositories.Type;

export const RegistryTags = Schema.Struct({
  repository: Schema.String,
  tags: Schema.Array(Schema.String),
});
export type RegistryTags = typeof RegistryTags.Type;

export const RegistryPush = Schema.Struct({
  /** What was pushed: `registry.bunny.net/<account>/<repository>:<tag>`, what an app runs. */
  reference: Schema.String,
  repository: Schema.String,
  tag: Schema.String,
});
export type RegistryPush = typeof RegistryPush.Type;

/** The host an image names, when its first segment is one (has a `.` or `:`, or is localhost). */
const hostOf = (path: string) => {
  const [first, ...rest] = path.split("/");
  if (rest.length === 0 || !first) return undefined;
  return first.includes(".") || first.includes(":") || first === "localhost" ? first : undefined;
};

/**
 * A local image's repository and tag: any host and digest dropped (the
 * pushed copy gets its own tag), the tag the last `:` after the last `/`
 * (so `host:5000/app` has none), `latest` when there's none.
 */
export const parseImageRef = (ref: string) => {
  const [path = ref] = ref.split("@", 1);
  const slash = path.lastIndexOf("/");
  const colon = path.lastIndexOf(":");
  const tagged = colon > slash;
  const repository = tagged ? path.slice(0, colon) : path;
  const host = hostOf(repository);
  const name = host ? repository.slice(host.length + 1) : repository;
  return { name: name.toLowerCase(), tag: tagged ? path.slice(colon + 1) : "latest" };
};
