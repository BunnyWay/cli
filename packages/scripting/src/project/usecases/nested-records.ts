import { Effect } from "effect";
import {
  type NestedRecord,
  type NestedWalk,
  nestedRecordOf,
} from "../domain/nested.ts";
import type { TemplateRecordsIn } from "../domain/recording.ts";
import type { FetchedProject } from "../domain/scaffold.ts";
import { ProjectFiles } from "../ports/project-files.ts";

/**
 * The files below a new project that name something of an account:
 * every `bunny.jsonc` that holds a `scripts.id`, a `scripts.pullZones` or
 * a `scripts.assets.binding`, and every `.bunny/script.json` that names a
 * script, in the directories `ProjectFiles.filesBelow` walks, each judged
 * as it is read; and whether the walk stopped at its budget, leaving files
 * further down unread. Not the project's own two, which `recordProject`
 * judges. Nothing is changed: `init` names them, and a command run below
 * the project's directory would read them as the template left them.
 * `recordsIn` is the reader `init` takes its own file's records with.
 * The project is not spent here: `filesBelow` spends it, and the port's
 * contract holds that one this package did not make dies there before
 * anything is read.
 */
export const nestedRecords = (
  project: FetchedProject,
  recordsIn: TemplateRecordsIn,
): Effect.Effect<NestedWalk<NestedRecord>, never, ProjectFiles> =>
  Effect.flatMap(ProjectFiles, (files) =>
    files.filesBelow(project, (file) => nestedRecordOf(file, recordsIn)),
  );
