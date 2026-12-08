import {
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { type FetchedProject, spent } from "../domain/scaffold.ts";

/**
 * The one file that makes a `bunny.jsonc` by its directory: `init`'s
 * project, at its step 7 (`recordProject`) and its step 9
 * (`recordCreatedHere`). Every other writer makes the run's file with
 * `ProjectConfig.createHere`. `core/effect/boundary.test.ts` holds that no
 * other file of the scripting package or of `commands/scripts/` calls
 * `createIn` or `creatableIn`.
 *
 * Each function checks the project with `spent` first: a project the
 * project domain did not make is a defect, and nothing is asked of the
 * service. Internal: the package's entry does not export them.
 */

/** Whether the project's `bunny.jsonc` can be made in its directory (`creatableIn`), which makes nothing. */
export const creatableInProject = (
  project: FetchedProject,
): Effect.Effect<void, ProjectFileUnavailable, ProjectConfig> =>
  Effect.suspend(() => {
    const { directory } = spent(project);
    return Effect.flatMap(ProjectConfig, (config) =>
      config.creatableIn(directory),
    );
  });

/** Make the project's `bunny.jsonc` in its directory, holding `text` (`createIn`). */
export const madeInProject = (
  project: FetchedProject,
  text: string,
): Effect.Effect<ProjectConfigFile, ProjectFileUnavailable, ProjectConfig> =>
  Effect.suspend(() => {
    const { directory } = spent(project);
    return Effect.flatMap(ProjectConfig, (config) =>
      config.createIn(directory, text),
    );
  });
