/**
 * Building and pushing a container's image with docker, through the Process
 * port: where it's pushed, its tag, and logging in to bunny.net's registry.
 * `apps deploy` and `apps init --deploy` build the same way.
 */
import { CommandInputError, REGISTRY_USER, Registry, RegistryId, read } from "@bunny.net/catalogue";
import { Clock, Effect, Option } from "effect";
import { InvalidObject } from "../../kernel/errors.ts";
import { idFrom } from "../../kernel/ids.ts";
import { commandLine, Git, type ProcessRequest, runProcess } from "../../kernel/ports/index.ts";
import { BUNNY, buildRepository, buildTag } from "../model/images.ts";
import { platformRegistry } from "./containers.ts";

/** Run docker; a non-zero exit stops the deploy with what docker said last and what to do. */
export const docker = (args: ReadonlyArray<string>, hint: string, extra: Partial<ProcessRequest> = {}) =>
  Effect.gen(function* () {
    const request: ProcessRequest = { command: "docker", args, io: "stream", ...extra };
    const result = yield* runProcess(request);
    if (result.exitCode !== 0) {
      const said = result.stderr.trim().split("\n").pop()?.trim();
      return yield* new CommandInputError({
        message: `\`${commandLine(request)}\` failed (exit ${result.exitCode})${said ? `: ${said}` : ""}`,
        hint,
      });
    }
  });

/** Log docker in to bunny.net's registry with the account key, sent on stdin. */
export const dockerLogin = (host: string) =>
  docker(["login", host, "-u", REGISTRY_USER, "--password-stdin"], "Check the API key with `bunny whoami`.", {
    io: "capture",
    credentials: "stdin",
  });

/** Magic Containers runs amd64 images, whatever this machine builds by default. */
const PLATFORM = "linux/amd64";

/** Where one container's build goes: the registry's host and id, under whom, and whether it's bunny.net's. */
const pushTarget = (registryText: string | undefined, name: string) =>
  Effect.gen(function* () {
    const resolved = registryText === BUNNY ? yield* platformRegistry : registryText;
    const registryId = Option.getOrUndefined(idFrom(RegistryId, Number(resolved ?? "")));
    if (registryId === undefined) {
      return yield* new CommandInputError({
        message: `${name} has no registry to push to`,
        hint: "Pick one with --registry (bunny apps registries list), or bunny for bunny.net's registry.",
      });
    }
    // From the list: getting one by id answers 404 for registries the account doesn't own, bunny.net's
    // and the public ones among them.
    const { items = [] } = yield* read("apps.registries.list", { params: {} });
    const registry = items.find((each) => String(each.id) === String(registryId));
    if (registry === undefined) {
      return yield* new CommandInputError({
        message: `There's no registry ${registryId} on this account`,
        hint: "Pick one from `bunny apps registries list`, or bunny for bunny.net's registry.",
      });
    }
    const host = registry.hostName;
    if (!host) {
      return yield* new InvalidObject({ object: "Registry", id: registryId, issue: "the registry has no host" });
    }
    // bunny.net's registry is the platform's record with no user: repositories are under the account's id,
    // and the account key logs in.
    const platform = registry.isPlatformManaged === true && !registry.userName;
    if (!registry.userName && !platform) {
      return yield* new CommandInputError({
        message: `${registry.displayName ?? registryId} (${host}) only pulls public images; nothing can be pushed to it`,
        hint: "Push to a registry you've connected, or bunny.net's: --registry bunny.",
      });
    }
    // The account may not have bunny.net's registry (it's in preview): asked before anything is built.
    if (platform) yield* (yield* Registry).repositories;
    const owner = platform ? yield* (yield* Registry).namespace : (registry.userName ?? registry.namespaceId);
    return { id: String(registryId), host, platform, owner, user: registry.userName };
  });

/** A new build's tag: `<commit>-<unix time>`, or the time alone outside a git repository. */
export const newTag = Effect.gen(function* () {
  const repository = yield* (yield* Git).repository(".");
  return buildTag(
    Option.getOrUndefined(Option.map(repository, (repo) => repo.sha)),
    Math.floor((yield* Clock.currentTimeMillis) / 1000),
  );
});

/** One container's build: where it comes from and goes, as `apps deploy` and `apps init --deploy` take it. */
interface Build {
  readonly app: string;
  readonly container: string;
  readonly dockerfile: string;
  readonly context: string;
  /** A registry's id, or `bunny`. */
  readonly registry: string | undefined;
  readonly repository?: string;
  readonly tag: string;
  readonly push: boolean;
}

/**
 * `docker build` for `linux/amd64`, then (with `push`) `docker push`,
 * logging in to bunny.net's registry first (once per host, through
 * `loggedIn`) with the account key on stdin.
 */
export const buildImage = (build: Build, loggedIn: Set<string>) =>
  Effect.gen(function* () {
    const where = yield* pushTarget(build.registry, build.container);
    const repository = build.repository ?? buildRepository(where.owner, build.app, build.container);
    const image = `${where.host}/${repository}:${build.tag}`;
    yield* docker(
      ["build", "--platform", PLATFORM, "-f", build.dockerfile, "-t", image, build.context],
      "Check the Dockerfile and the build output above, then try again.",
    );
    if (build.push) {
      if (where.platform && !loggedIn.has(where.host)) {
        yield* dockerLogin(where.host);
        loggedIn.add(where.host);
      }
      yield* docker(
        ["push", image],
        where.platform
          ? "Try again; if it keeps failing, check the API key with `bunny whoami`."
          : `Log docker in to the registry first: \`docker login ${where.host} -u ${where.user}\`, with a token that can push.`,
      );
    }
    return { image, registry: where.id, pushed: build.push };
  });
