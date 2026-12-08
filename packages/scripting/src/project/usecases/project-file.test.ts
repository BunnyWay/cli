import { expect } from "bun:test";
import {
  ProjectConfig,
  type ProjectConfigService,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryConfigFile,
  memoryProjectConfig,
} from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Exit } from "effect";
import { fetchedProject } from "../domain/scaffold.ts";
import { customTemplate } from "../domain/template.ts";
import { creatableInProject, madeInProject } from "./project-file.ts";

const ROOT = "/work";
const DIRECTORY = `${ROOT}/demo`;
const TEMPLATE = customTemplate("example-org/template", "standalone");

/** The in-memory service, every call noted in order, and the run's own file made unreachable: `creatableHere` and `createHere` die. */
const world = () => {
  const files = new Map<string, MemoryConfigFile>();
  const held = memoryProjectConfig(files, { cwd: ROOT });
  const asked: string[] = [];
  const noting =
    <Arguments extends ReadonlyArray<unknown>, A, E>(
      name: string,
      run: (...given: Arguments) => Effect.Effect<A, E>,
    ) =>
    (...given: Arguments): Effect.Effect<A, E> =>
      Effect.suspend(() => {
        asked.push(name);
        return run(...given);
      });
  const config: ProjectConfigService = {
    ...held,
    creatableIn: noting("creatableIn", held.creatableIn),
    createIn: noting("createIn", held.createIn),
    creatableHere: noting("creatableHere", () =>
      Effect.dieMessage("creatableHere was called"),
    ),
    createHere: noting("createHere", () =>
      Effect.dieMessage("createHere was called"),
    ),
  };
  const run = <A, E>(effect: Effect.Effect<A, E, ProjectConfig>) =>
    Effect.exit(Effect.provideService(effect, ProjectConfig, config));
  return { files, asked, run };
};

/** A copy of a fetched project has its fields and not the private mark the project domain gives it. */
const forged = () =>
  Object.assign({}, fetchedProject(DIRECTORY, TEMPLATE), {
    directory: DIRECTORY,
  });

effectTest(
  "creatableInProject: a project the domain did not make is a defect, and nothing is asked of the service",
  () =>
    Effect.gen(function* () {
      const w = world();
      const exit = yield* w.run(creatableInProject(forged()));
      expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      expect(w.asked).toEqual([]);
    }),
);

effectTest(
  "madeInProject: a project the domain did not make is a defect, and nothing is made",
  () =>
    Effect.gen(function* () {
      const w = world();
      const exit = yield* w.run(madeInProject(forged(), "text"));
      expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      expect(w.asked).toEqual([]);
      expect(w.files.size).toBe(0);
    }),
);

effectTest(
  "madeInProject: a fetched project's bunny.jsonc is made in its directory by createIn, with the text whole, and never at the run's file",
  () =>
    Effect.gen(function* () {
      const w = world();
      const text = '{\n  "version": "2026-05-11",\n  "scripts": {}\n}\n';
      const exit = yield* w.run(
        madeInProject(fetchedProject(DIRECTORY, TEMPLATE), text),
      );
      expect(Exit.isSuccess(exit) && exit.value).toEqual({
        text,
        path: `${DIRECTORY}/bunny.jsonc`,
      });
      expect(w.asked).toEqual(["createIn"]);
      expect([...w.files.keys()]).toEqual([`${DIRECTORY}/bunny.jsonc`]);
      expect(w.files.get(`${DIRECTORY}/bunny.jsonc`)).toEqual({ text });
    }),
);

effectTest(
  "creatableInProject: a fetched project's directory is asked with creatableIn",
  () =>
    Effect.gen(function* () {
      const w = world();
      const exit = yield* w.run(
        creatableInProject(fetchedProject(DIRECTORY, TEMPLATE)),
      );
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(w.asked).toEqual(["creatableIn"]);
      expect(w.files.size).toBe(0);
    }),
);
