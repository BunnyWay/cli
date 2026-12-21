/**
 * `apps init`: the released CLI's first run, as questions and data.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import { AppsCreateInput, type AppsInitInput } from "../../generated/inputs.ts";
import { Workspace } from "../../kernel/ports/index.ts";
import { declareEntry, sectionEntries } from "../../kernel/project.ts";
import { BUNNY } from "../model/images.ts";
import {
  type AppInit,
  appNameFrom,
  containerNameFrom,
  type DockerfileLanguage,
  detectLanguage,
  dockerignore,
  exposedPorts,
  fitting,
  type ProjectFiles,
  projectNameOf,
  projectReads,
  renderDockerfile,
} from "../model/init.ts";
import { createApp } from "./declared.ts";
import { buildImage, newTag } from "./images.ts";

/** bunny.jsonc's section for apps. */
const APPS = "apps";

/** What the languages read of the project, read once: each file they name, and each directory a pattern lists. */
const readProject = (languages: ReadonlyArray<DockerfileLanguage>) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const wanted = projectReads(languages);
    const dirs = new Map<string, ReadonlyArray<string>>();
    for (const dir of wanted.dirs) dirs.set(dir, yield* workspace.list(dir));
    const globbed = wanted.patterns.flatMap((pattern) =>
      fitting(pattern, dirs.get(pattern.slice(0, Math.max(pattern.lastIndexOf("/"), 0)) || ".") ?? []),
    );
    const files = new Map<string, string>();
    for (const path of new Set([...wanted.files, ...globbed])) {
      // A directory, or anything unreadable, isn't a file the languages look at.
      const text = yield* workspace.read(path).pipe(Effect.orElseSucceed(() => undefined));
      if (text !== undefined) files.set(path, text);
    }
    const project: ProjectFiles = { files, dirs };
    return project;
  });

/** What `apps init` declares for the app, in bunny.jsonc's words. */
interface Declaration {
  readonly name: string;
  readonly container: string;
  readonly entry: Readonly<Record<string, unknown>>;
  readonly source: "build" | "image";
  readonly image?: string;
  readonly dockerfile?: string;
  readonly language?: string;
  readonly port?: number;
  readonly wrote: ReadonlyArray<string>;
}

/** The Dockerfile a build uses: the one there, else one written for the project's language. */
const declare = (languages: ReadonlyArray<DockerfileLanguage>, input: AppsInitInput) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const wrote: Array<string> = [];
    const project = yield* readProject(languages);
    const chosen =
      input.language !== undefined
        ? languages.find((language) => language.key === input.language)
        : detectLanguage(languages, project);
    const detected = input.language !== undefined ? detectLanguage(languages, project) : chosen;
    const projectName =
      (chosen ? projectNameOf(chosen, project) : undefined) ??
      (detected ? projectNameOf(detected, project) : undefined);
    const name = input.name ?? (projectName ? appNameFrom(projectName) : "");
    if (name === "") {
      return yield* new CommandInputError({
        message: "Give the app a name with --name: the project's files don't say one",
      });
    }
    const container = input.container ?? containerNameFrom(name);
    let port = input.port;
    let generated: DockerfileLanguage | undefined;
    const dockerfile = input.image === undefined ? (input.dockerfile ?? "Dockerfile") : undefined;
    if (dockerfile !== undefined) {
      const existing = yield* workspace.read(dockerfile);
      if (existing !== undefined && input.language !== undefined) {
        return yield* new CommandInputError({
          message: `${dockerfile} is there already, so there's nothing to write for --language`,
          hint: "Leave out --language to build it, or remove it to have one written.",
        });
      }
      if (existing !== undefined) {
        port ??= exposedPorts(existing)[0];
      } else {
        if (input.dockerfile !== undefined && input.dockerfile !== "Dockerfile" && input.language === undefined) {
          return yield* new CommandInputError({ message: `--dockerfile: ${input.dockerfile} doesn't exist` });
        }
        if (!chosen) {
          return yield* new CommandInputError({
            message: "There's no Dockerfile here, and the project's files don't show a language to write one for",
            hint: `Give --language (${languages.map((language) => language.key).join(", ")}), write a Dockerfile, or give a prebuilt image.`,
          });
        }
        generated = chosen;
        port ??= chosen.port;
        yield* workspace.write(dockerfile, renderDockerfile(chosen, project, port).text);
        wrote.push(dockerfile);
        const ignore = dockerignore(chosen, yield* workspace.read(".dockerignore"));
        if (ignore !== undefined) {
          yield* workspace.write(".dockerignore", ignore);
          wrote.push(".dockerignore");
        }
      }
    }
    const registry = input.registry ?? (input.image === undefined ? BUNNY : undefined);
    const entry = {
      containers: {
        [container]: {
          ...(input.image !== undefined ? { image: input.image } : { dockerfile }),
          ...(registry !== undefined ? { registry } : {}),
          ...(port !== undefined ? { port } : {}),
        },
      },
      regions: [input.region],
    };
    const declaration: Declaration = {
      name,
      container,
      entry,
      source: input.image === undefined ? "build" : "image",
      ...(input.image !== undefined ? { image: input.image } : {}),
      ...(dockerfile !== undefined ? { dockerfile } : {}),
      ...(generated ? { language: generated.label } : {}),
      ...(port !== undefined ? { port } : {}),
      wrote,
    };
    return declaration;
  });

/**
 * Make the app bunny.jsonc declares: each container with a Dockerfile and
 * no image built and pushed as `apps deploy` builds (one tag for all), then
 * the app created with its images in one request, which rolls it out.
 * Variables naming other entries are left for `bunny deploy`.
 */
const launch = (name: string, entry: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const scaling = (entry.scaling ?? {}) as { readonly min?: unknown; readonly max?: unknown };
    const declared = yield* Schema.decodeUnknownEffect(AppsCreateInput)({
      name,
      containers: entry.containers ?? {},
      regions: entry.regions ?? [],
      ...(scaling.min !== undefined ? { min: scaling.min } : {}),
      ...(scaling.max !== undefined ? { max: scaling.max } : {}),
    }).pipe(
      Effect.mapError((error) => new CommandInputError({ message: `bunny.jsonc's ${APPS}.${name}: ${error.message}` })),
    );
    if (declared.regions.length === 0) {
      return yield* new CommandInputError({ message: `bunny.jsonc's ${APPS}.${name} has no regions: add one` });
    }
    const loggedIn = new Set<string>();
    const tag = yield* newTag;
    const later: Array<string> = [];
    const containers: Record<string, NonNullable<AppsCreateInput["containers"]>[string]> = {};
    for (const [container, each] of Object.entries(declared.containers)) {
      const env = Object.fromEntries(
        Object.entries(each.env ?? {}).filter(([key, value]) => {
          if (value.includes("${")) later.push(`${container}: ${key}`);
          return !value.includes("${");
        }),
      );
      if (each.image !== undefined) {
        containers[container] = { ...each, env };
        continue;
      }
      const built = yield* buildImage(
        {
          app: name,
          container,
          dockerfile: each.dockerfile ?? "Dockerfile",
          context: each.context ?? ".",
          registry: each.registry ?? BUNNY,
          tag,
          push: true,
        },
        loggedIn,
      );
      containers[container] = { ...each, env, image: built.image, registry: built.registry };
    }
    const app = yield* createApp({ ...declared, containers });
    return { app, later };
  });

/**
 * `bunny apps init`: set up an app in this directory, as the released
 * CLI's first-run walkthrough does. Its questions are the action's fields;
 * what's here is read through the Workspace port: a Dockerfile written for
 * the project's language when there's none (the languages are data, from
 * the action's `args`), and the app added to bunny.jsonc's `apps`. With
 * `--deploy`, the app is made from that entry (built and pushed first when
 * it builds), and the interface links the project to it.
 *
 * An entry already there without an id (set up, never deployed) isn't
 * changed: `--deploy` makes the app it declares, so `apps init --deploy
 * --name <name>` finishes what a first run without it started.
 */
export const initApp = (languages: ReadonlyArray<DockerfileLanguage>, input: AppsInitInput) =>
  Effect.gen(function* () {
    const existing = input.name !== undefined ? (yield* sectionEntries(APPS))?.[input.name] : undefined;
    if (existing !== undefined) {
      const linked = (existing as { readonly id?: unknown }).id;
      if (linked !== undefined || !input.deploy) {
        return yield* new CommandInputError({
          message: `bunny.jsonc already has ${APPS}.${input.name}${linked !== undefined ? `, linked to app ${String(linked)}` : ""}`,
          hint:
            linked !== undefined
              ? "Deploy it with `bunny apps deploy` or `bunny deploy`, or pick another --name."
              : `Make the app it declares with \`bunny apps init --deploy --name "${input.name}"\`, or pick another --name.`,
        });
      }
    }
    const declaration =
      existing === undefined
        ? yield* Effect.gen(function* () {
            if (input.region === undefined) {
              return yield* new CommandInputError({
                message: "--region: is required",
                hint: "Pick one from `bunny apps regions list`, e.g. --region DE.",
              });
            }
            const declared = yield* declare(languages, { ...input, region: input.region });
            if ((yield* sectionEntries(APPS))?.[declared.name] !== undefined) {
              return yield* new CommandInputError({
                message: `bunny.jsonc already has ${APPS}.${declared.name}`,
                hint: "Pick another --name.",
              });
            }
            const config = yield* declareEntry(APPS, declared.name, declared.entry, declared.name);
            return { ...declared, wrote: [...declared.wrote, config] };
          })
        : undefined;
    const name = declaration?.name ?? (input.name as string);
    const entry = declaration?.entry ?? (existing as Readonly<Record<string, unknown>>);
    const [container] = Object.keys((entry.containers ?? {}) as Record<string, unknown>);
    const summary = {
      name,
      container: declaration?.container ?? container ?? name,
      source: declaration?.source ?? "build",
      ...(declaration?.image !== undefined ? { image: declaration.image } : {}),
      ...(declaration?.dockerfile !== undefined ? { dockerfile: declaration.dockerfile } : {}),
      ...(declaration?.language !== undefined ? { language: declaration.language } : {}),
      ...(declaration?.port !== undefined ? { port: declaration.port } : {}),
      wrote: declaration?.wrote ?? [],
    } as const;
    if (!input.deploy) {
      const init: AppInit = {
        ...summary,
        next: [
          summary.source === "image"
            ? "Deploy it: bunny deploy"
            : `Build and deploy it: bunny apps init --deploy --name "${name}"`,
          ...(summary.language !== undefined ? [`Check ${summary.dockerfile} builds: docker build .`] : []),
          "Set its variables from .env: bunny apps env push",
        ],
      };
      return init;
    }
    const { app, later } = yield* launch(name, entry);
    const init: AppInit = {
      ...summary,
      id: app.id,
      ...(app.url !== undefined ? { url: app.url } : {}),
      next: [
        ...(later.length > 0 ? [`Variables naming other entries are set by bunny deploy: ${later.join(", ")}`] : []),
        "Watch it start: bunny apps show",
        "Ship a change: bunny apps deploy",
      ],
    };
    return init;
  });
