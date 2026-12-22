/**
 * What you can do with a sandbox: the app through the `Api` port (made,
 * listed, deleted, its variables and URLs), its shell and files through the
 * `Remote` port.
 *
 * A sandbox is found by name among the account's apps (every page): nothing
 * about one is kept on this machine, so a sandbox made elsewhere (by an
 * agent, the SDK, another laptop) is as reachable as one made here.
 *
 * Its agent token is made here (Web Crypto, so it's the same on Edge),
 * sent once in the app's variables (which `--verbose` and plans withhold),
 * and never returned: the `Remote` adapter reads it from the app when it
 * connects. Setting or removing variables sends it back unchanged.
 */
import { CommandInputError, read, run } from "@bunny.net/catalogue";
import { Duration, Effect, Option } from "effect";
import type {
  SandboxCreateInput,
  SandboxDeleteInput,
  SandboxEnvListInput,
  SandboxEnvRemoveInput,
  SandboxEnvSetInput,
  SandboxExecInput,
  SandboxFilesCpInput,
  SandboxFilesListInput,
  SandboxSshInput,
  SandboxUrlAddInput,
  SandboxUrlListInput,
  SandboxUrlRemoveInput,
} from "../generated/inputs.ts";
import { Incomplete, InvalidObject, notFoundAs } from "../kernel/errors.ts";
import { AppId, ContainerId, EndpointId, idFrom } from "../kernel/ids.ts";
import { Remote, type RemoteTarget } from "../kernel/ports/index.ts";
import { waitFor } from "../kernel/wait.ts";
import { agentOf, sandboxFrom, sandboxNameOf, shownVariables, sshAddressOf, urlsFrom, variablesOf } from "./mapping.ts";
import {
  agentToken,
  inWorkplace,
  octal,
  parsePairs,
  remoteRef,
  Sandbox,
  SandboxCopy,
  SandboxDeleted,
  SandboxEnv,
  SandboxExec,
  type Sandboxes,
  SandboxFiles,
  SandboxShell,
  type SandboxSpec,
} from "./model.ts";

const OBJECT = "Sandbox";

/** How long a new sandbox may take to get its SSH address, and a URL its host. */
const PROVISION_TIMEOUT = Duration.minutes(2);
const URL_TIMEOUT = Duration.minutes(1);

/** Exit code for a command `--time-limit` stopped, as `timeout(1)`'s. */
export const TIMED_OUT = 124;

const PAGE = 100;
const MAX_PAGES = 50;

/** Every app on the account, every page. */
const everyApp = Effect.gen(function* () {
  const apps: Array<{ readonly id: string; readonly name: string; readonly status?: string }> = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const answer = yield* read("apps.list", { params: { limit: PAGE, ...(cursor ? { nextCursor: cursor } : {}) } });
    const items = answer.items ?? [];
    for (const app of items) {
      if (app.id && app.name) apps.push({ id: app.id, name: app.name, ...(app.status ? { status: app.status } : {}) });
    }
    const next = answer.cursor ?? undefined;
    if (!next || next === cursor || items.length === 0) break;
    cursor = next;
  }
  return apps;
});

export const listSandboxes = (spec: SandboxSpec) =>
  Effect.map(
    everyApp,
    (apps): Sandboxes =>
      apps.flatMap((app) => {
        const name = sandboxNameOf(app.name, spec);
        return name === undefined ? [] : [{ name, id: app.id, ...(app.status ? { status: app.status } : {}) }];
      }),
  );

export const sandboxChoices = (spec: SandboxSpec) =>
  Effect.map(listSandboxes(spec), (sandboxes) =>
    sandboxes.map((sandbox) => ({ title: `${sandbox.name} (${sandbox.status ?? "unknown"})`, value: sandbox.name })),
  );

/** The sandbox's app id, by its name. */
const appIdOf = (name: string, spec: SandboxSpec) =>
  Effect.gen(function* () {
    const found = (yield* everyApp).find((app) => app.name === `${spec.prefix}${name}`);
    const id = found ? Option.getOrUndefined(idFrom(AppId, found.id)) : undefined;
    if (id === undefined) {
      return yield* new CommandInputError({
        message: `No sandbox named ${name}`,
        hint: `Run \`bunny sandbox list\` to see yours, or \`bunny sandbox create ${name}\` to make it.`,
      });
    }
    return id;
  });

const readSandboxApp = (id: AppId) => read("apps.get", { params: { appId: id } }).pipe(notFoundAs(OBJECT, id));

/** The app and the sandbox's name, for the `Remote` port. */
const targetOf = (name: string, spec: SandboxSpec) =>
  Effect.map(appIdOf(name, spec), (app): RemoteTarget => ({ app, sandbox: name }));

// Made, listed, deleted --------------------------------------------------------------

const randomBytes = (length: number) => Effect.sync(() => globalThis.crypto.getRandomValues(new Uint8Array(length)));

const ENDED = new Set(["failing", "suspended"]);

export const createSandbox = (spec: SandboxSpec, input: SandboxCreateInput) =>
  Effect.gen(function* () {
    const appName = `${spec.prefix}${input.name}`;
    if ((yield* everyApp).some((app) => app.name === appName)) {
      return yield* new CommandInputError({
        message: `There's a sandbox named ${input.name} already`,
        hint: `Use it (bunny sandbox exec ${input.name} -- <command>), or pick another name.`,
      });
    }
    const token = agentToken(yield* randomBytes(32));
    const variables = [
      { name: spec.tokenVariable, value: token },
      ...Object.entries(input.env ?? {})
        .filter(([name]) => name !== spec.tokenVariable)
        .map(([name, value]) => ({ name, value })),
    ];
    if (input.env && spec.tokenVariable in input.env) {
      return yield* new CommandInputError({
        message: `${spec.tokenVariable} is the sandbox's own; name yours another way`,
      });
    }
    const created = yield* read("apps.create", {
      params: {},
      body: {
        name: appName,
        runtimeType: "shared",
        autoScaling: { min: 1, max: 1 },
        regionSettings: { allowedRegionIds: [input.region], requiredRegionIds: [input.region] },
        volumes: [{ name: spec.volume, size: input.disk }],
        containerTemplates: [
          {
            name: spec.container,
            imageRegistryId: spec.image.registryId,
            imageNamespace: spec.image.namespace,
            imageName: spec.image.name,
            imageTag: spec.image.tag,
            imagePullPolicy: "always",
            environmentVariables: variables,
            volumeMounts: [{ name: spec.volume, mountPath: spec.workplace }],
            endpoints: [
              {
                displayName: spec.sshEndpoint,
                anycast: {
                  type: "iPv4",
                  portMappings: [{ containerPort: spec.sshPort, exposedPort: spec.sshPort, protocols: ["tcp"] }],
                },
              },
            ],
          },
        ],
      },
    });
    const id = Option.getOrUndefined(idFrom(AppId, created.id));
    if (id === undefined) {
      return yield* new InvalidObject({ object: OBJECT, id: created.id, issue: "the API didn't say the new app's id" });
    }
    const next = [`bunny sandbox exec ${input.name} -- <command>`, `bunny sandbox ssh ${input.name}`];

    // Up when it has its SSH address; failing or suspended, it won't be. Either way a sandbox that isn't
    // reachable is deleted, as `@bunny.net/sandbox` does, so a failed create doesn't leave one to pay for.
    const ready = yield* waitFor({
      what: `sandbox ${input.name} to start`,
      poll: () => readSandboxApp(id),
      until: (app) => ENDED.has(app.status) || sshAddressOf(app, spec) !== undefined,
      timeout: PROVISION_TIMEOUT,
      interval: Duration.seconds(3),
      backoff: 1,
      describe: (app) => app.status,
    }).pipe(
      Effect.tapError(() => run("apps.delete", { params: { appId: id } }).pipe(Effect.ignore)),
      Effect.mapError(
        (error) =>
          new Incomplete({
            step: `Waiting for sandbox ${input.name} to start`,
            reason: `${error.message}; it was deleted`,
            completed: {},
          }),
      ),
    );
    // A dry run: nothing made, so nothing to wait for.
    if (Option.isNone(ready)) return Sandbox.make({ name: input.name, id, workplace: spec.workplace, next });
    if (ENDED.has(ready.value.status)) {
      yield* run("apps.delete", { params: { appId: id } }).pipe(Effect.ignore);
      return yield* new Incomplete({
        step: `Starting sandbox ${input.name}`,
        reason: `it's ${ready.value.status}; it was deleted`,
        completed: {},
      });
    }
    return sandboxFrom(ready.value, spec, next);
  });

export const deleteSandbox = (spec: SandboxSpec, input: SandboxDeleteInput) =>
  Effect.gen(function* () {
    const id = yield* appIdOf(input.name, spec);
    yield* run("apps.delete", { params: { appId: id } });
    return SandboxDeleted.make({ name: input.name, id, deleted: true });
  });

// Its shell and files, through the Remote port --------------------------------------

export const execInSandbox = (spec: SandboxSpec, input: SandboxExecInput) =>
  Effect.gen(function* () {
    const target = yield* targetOf(input.name, spec);
    const remote = yield* Remote;
    const cwd = inWorkplace(input.cwd, spec.workplace);
    const run = remote.exec(target, { command: input.command, cwd, env: {} });
    const done =
      input.limit === undefined
        ? Option.some(yield* run)
        : yield* Effect.timeoutOption(run, Duration.seconds(input.limit));
    const shown = { sandbox: input.name, command: [...input.command], cwd };
    if (Option.isNone(done)) {
      return SandboxExec.make({ ...shown, exitCode: TIMED_OUT, stdout: "", stderr: "", timedOut: true });
    }
    return SandboxExec.make({ ...shown, ...done.value });
  });

export const sshIntoSandbox = (spec: SandboxSpec, input: SandboxSshInput) =>
  Effect.gen(function* () {
    const target = yield* targetOf(input.name, spec);
    const { exitCode } = yield* (yield* Remote).shell(target, { cwd: spec.workplace, env: {} });
    return SandboxShell.make({ sandbox: input.name, exitCode });
  });

export const listSandboxFiles = (spec: SandboxSpec, input: SandboxFilesListInput) =>
  Effect.gen(function* () {
    const ref = remoteRef(input.target) ?? { sandbox: input.target, path: "." };
    const path = inWorkplace(ref.path, spec.workplace);
    const target = yield* targetOf(ref.sandbox, spec);
    const entries = yield* (yield* Remote).list(target, path);
    if (entries === undefined) {
      return yield* new CommandInputError({ message: `There's no directory ${path} in sandbox ${ref.sandbox}` });
    }
    return SandboxFiles.make({
      sandbox: ref.sandbox,
      path,
      entries: entries.map((entry) => ({ ...entry, mode: octal(entry.mode) })),
    });
  });

export const copySandboxFile = (spec: SandboxSpec, input: SandboxFilesCpInput) =>
  Effect.gen(function* () {
    const from = remoteRef(input.source);
    const to = remoteRef(input.destination);
    if ((from === undefined) === (to === undefined)) {
      return yield* new CommandInputError({
        message: from ? "Both ends are in a sandbox" : "Neither end is in a sandbox",
        hint: "One end is <sandbox>:<path>, the other a path here: bunny sandbox files cp ./app.js my-sandbox:app.js",
      });
    }
    const remote = yield* Remote;
    if (to) {
      const target = yield* targetOf(to.sandbox, spec);
      const copied = yield* remote.upload(target, input.source, inWorkplace(to.path, spec.workplace));
      return SandboxCopy.make({
        sandbox: to.sandbox,
        direction: "up",
        from: input.source,
        to: `${to.sandbox}:${copied.path}`,
        bytes: copied.bytes,
      });
    }
    const source = from as NonNullable<typeof from>;
    const target = yield* targetOf(source.sandbox, spec);
    const path = inWorkplace(source.path, spec.workplace);
    const copied = yield* remote.download(target, path, input.destination);
    return SandboxCopy.make({
      sandbox: source.sandbox,
      direction: "down",
      from: `${source.sandbox}:${path}`,
      to: copied.path,
      bytes: copied.bytes,
    });
  });

// Its variables ----------------------------------------------------------------------

const agentContainer = (name: string, spec: SandboxSpec) =>
  Effect.gen(function* () {
    const id = yield* appIdOf(name, spec);
    const app = yield* readSandboxApp(id);
    const agent = agentOf(app, spec);
    const containerId = agent ? Option.getOrUndefined(idFrom(ContainerId, agent.id)) : undefined;
    if (containerId === undefined) {
      return yield* new InvalidObject({ object: OBJECT, id: name, issue: "its app has no container" });
    }
    return { id, app, containerId, variables: variablesOf(app, spec) };
  });

const envOf = (name: string, variables: Readonly<Record<string, string>>, spec: SandboxSpec) =>
  SandboxEnv.make({ sandbox: name, variables: shownVariables(variables, spec) });

export const readSandboxEnv = (spec: SandboxSpec, input: SandboxEnvListInput) =>
  Effect.map(agentContainer(input.name, spec), ({ variables }) => envOf(input.name, variables, spec));

/** Send every variable back (the token among them, unchanged): the API replaces them as a whole. */
const replaceVariables = (
  name: string,
  spec: SandboxSpec,
  at: { readonly id: AppId; readonly containerId: ContainerId },
  variables: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    yield* read("apps.containers.set-env", {
      params: { appId: at.id, containerId: at.containerId },
      body: { ...variables },
    });
    return envOf(name, variables, spec);
  });

const reserved = (spec: SandboxSpec) =>
  new CommandInputError({ message: `${spec.tokenVariable} is the sandbox's own: it can't be set or removed` });

export const setSandboxEnv = (spec: SandboxSpec, input: SandboxEnvSetInput) =>
  Effect.gen(function* () {
    const parsed = parsePairs(input.variables);
    if ("problem" in parsed) return yield* new CommandInputError({ message: parsed.problem });
    if (spec.tokenVariable in parsed.variables) return yield* reserved(spec);
    const at = yield* agentContainer(input.name, spec);
    return yield* replaceVariables(input.name, spec, at, { ...at.variables, ...parsed.variables });
  });

export const removeSandboxEnv = (spec: SandboxSpec, input: SandboxEnvRemoveInput) =>
  Effect.gen(function* () {
    if (input.names.includes(spec.tokenVariable)) return yield* reserved(spec);
    const at = yield* agentContainer(input.name, spec);
    const missing = input.names.filter((name) => !(name in at.variables));
    if (missing.length > 0) {
      return yield* new CommandInputError({ message: `Sandbox ${input.name} has no variable ${missing.join(", ")}` });
    }
    const kept = Object.fromEntries(Object.entries(at.variables).filter(([name]) => !input.names.includes(name)));
    return yield* replaceVariables(input.name, spec, at, kept);
  });

// Its public URLs --------------------------------------------------------------------

const endpointsOf = (id: AppId) =>
  Effect.map(read("apps.endpoints.list", { params: { appId: id } }), (answer) => answer.items ?? []);

export const listSandboxUrls = (spec: SandboxSpec, input: SandboxUrlListInput) =>
  Effect.gen(function* () {
    const id = yield* appIdOf(input.name, spec);
    return urlsFrom(input.name, yield* endpointsOf(id), spec);
  });

export const addSandboxUrl = (spec: SandboxSpec, input: SandboxUrlAddInput) =>
  Effect.gen(function* () {
    const label = input.label ?? `port-${input.port}`;
    if (spec.hiddenEndpoints.includes(label)) {
      return yield* new CommandInputError({ message: `${label} is the sandbox's own endpoint; pick another --label` });
    }
    const at = yield* agentContainer(input.name, spec);
    const existing = (yield* endpointsOf(at.id)).find(
      (endpoint) => endpoint.type === "cdn" && endpoint.displayName === label,
    );
    if (existing) {
      return yield* new CommandInputError({
        message: `Sandbox ${input.name} has a URL named ${label} already`,
        hint: existing.publicHost ? `It's http://${existing.publicHost}` : "Pick another --label.",
      });
    }
    const added = yield* read("apps.endpoints.add", {
      params: { appId: at.id, containerId: at.containerId },
      body: {
        displayName: label,
        cdn: { isSslEnabled: false, portMappings: [{ containerPort: input.port, protocols: ["Tcp"] }] },
      },
    });
    const host = yield* waitFor({
      what: `the URL for port ${input.port}`,
      poll: () => endpointsOf(at.id),
      until: (endpoints) => endpoints.some((endpoint) => endpoint.id === added.id && endpoint.publicHost !== ""),
      timeout: URL_TIMEOUT,
      interval: Duration.seconds(2),
      backoff: 1,
    }).pipe(
      Effect.map(Option.map((endpoints) => endpoints.find((endpoint) => endpoint.id === added.id)?.publicHost)),
      // Slow to get its host: it's made, and `url list` shows it once it has one.
      Effect.catchTag("WaitTimedOut", () => Effect.succeed(Option.none())),
    );
    const url = Option.getOrUndefined(host);
    return urlsFrom(
      input.name,
      [
        {
          id: added.id ?? label,
          displayName: label,
          type: "cdn",
          publicHost: url ?? "",
          portMappings: [{ containerPort: input.port }],
        },
      ],
      spec,
    );
  });

export const removeSandboxUrl = (spec: SandboxSpec, input: SandboxUrlRemoveInput) =>
  Effect.gen(function* () {
    const id = yield* appIdOf(input.name, spec);
    if (spec.hiddenEndpoints.includes(input.url)) {
      return yield* new CommandInputError({
        message: `${input.url} is the sandbox's own endpoint; it can't be removed`,
      });
    }
    const endpoints = yield* endpointsOf(id);
    const found = endpoints.find((endpoint) => endpoint.type === "cdn" && endpoint.displayName === input.url);
    const endpointId = found ? Option.getOrUndefined(idFrom(EndpointId, found.id)) : undefined;
    if (endpointId === undefined) {
      return yield* new CommandInputError({
        message: `Sandbox ${input.name} has no URL named ${input.url}`,
        hint: `Run \`bunny sandbox url list ${input.name}\` to see them.`,
      });
    }
    yield* run("apps.endpoints.remove", { params: { appId: id, endpointId } });
    return urlsFrom(
      input.name,
      endpoints.filter((endpoint) => endpoint.id !== found?.id),
      spec,
    );
  });
