import {
  ProjectConfig,
  type ProjectConfigFile,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import { configuredNameFrom } from "../domain/deploy-target.ts";
import { type LinkRefusal, SCRIPT_LINK_FILE } from "../domain/link.ts";
import {
  type KindGiven,
  type LinkBesideProject,
  nameTakenOut,
  type ProjectFacts,
  type ProjectKind,
  type ProjectNameFate,
  type ProjectPlan,
  type ProjectRecordHow,
  type ProjectRefusal,
  type ProjectRemovals,
  type ProjectTypeFate,
  projectRecord,
  projectRecordChange,
  refusalAtWrite,
  removesAnything,
  type TemplateRecords,
  templateNameDiffers,
} from "../domain/recording.ts";
import { type FetchedProject, spent } from "../domain/scaffold.ts";
import { creatableInProject, madeInProject } from "./project-file.ts";
import {
  linkRefusal,
  plainFileRefusal,
  removeLinkBeside,
} from "./project-script.ts";
import { said } from "./record-created-script.ts";

/** What became of the removals a refusal writes first. */
export type RemovalsFate =
  /** None were to be written, or the refusal came before any write. */
  | { readonly kind: "none" }
  /** Written: what the write took out, as the text at the write held it. */
  | { readonly kind: "written"; readonly what: ProjectRemovals }
  /** The write was refused by the system, with its code: the file is as it was. */
  | { readonly kind: "failed"; readonly code: string };

/** What the removals' write took out, when it was written. */
export const removalsWritten = (
  fate: RemovalsFate,
): Option.Option<ProjectRemovals> => {
  switch (fate.kind) {
    case "written":
      return Option.some(fate.what);
    case "none":
    case "failed":
      return Option.none();
  }
};

/** The system's code, when the removals' write was refused by it. */
export const removalsFailedCode = (
  fate: RemovalsFate,
): Option.Option<string> => {
  switch (fate.kind) {
    case "failed":
      return Option.some(fate.code);
    case "none":
    case "written":
      return Option.none();
  }
};

/** `init`'s record refused (exit 1), with what became of the removals written first. */
export interface ProjectRefused<Why> {
  readonly kind: "refused";
  readonly refused: ProjectRefusal<Why>;
  readonly removed: RemovalsFate;
}

/** What the link file beside the record became. */
export type ProjectLinkFate =
  | { readonly kind: "none-seen" }
  | { readonly kind: "removed"; readonly path: string }
  | {
      readonly kind: "not-removed";
      readonly path: string;
      readonly reason: LinkRefusal;
    };

/** `init`'s project recorded, for the command to word: it compares nothing. */
export interface RecordedProject {
  readonly kind: "recorded";
  /** The project's file, absolute. */
  readonly path: string;
  /** A file made new, the section of one that was there, or nothing to change in a file whose section already says it all. */
  readonly wrote: "file" | "section" | "nothing";
  /** What the write took out, as the text at the write held it. */
  readonly removed: ProjectRemovals;
  readonly name: ProjectNameFate;
  readonly type: ProjectTypeFate;
  readonly projectKind: ProjectKind;
  readonly link: ProjectLinkFate;
  /** A `bunny.jsonc` above the project, absolute: found only when the project's file was made new. */
  readonly above: Option.Option<string>;
}

/**
 * What `recordProject` says, each run inside its uninterruptible region
 *, so that an interrupt cannot swallow a line of what was written.
 * A notification that dies is dropped and changes nothing of what follows.
 */
export interface ProjectRecordSaid<Why> {
  readonly recorded: (answer: RecordedProject) => Effect.Effect<void>;
  readonly refused: (answer: ProjectRefused<Why>) => Effect.Effect<void>;
}

const NOTHING_REMOVED: ProjectRemovals = {
  ids: [],
  zoneLists: 0,
  zones: 0,
  bindings: [],
  name: Option.none(),
};

/** The removals a text held, as `templateRecordsOf` read it at the write, the name taken out only when the plan takes it out. */
const removedAt = (
  held: Option.Option<TemplateRecords>,
  name: boolean,
): ProjectRemovals =>
  Option.match(held, {
    onNone: () => NOTHING_REMOVED,
    onSome: (records) => ({
      ids: records.ids,
      zoneLists: records.zoneLists,
      zones: records.zones,
      bindings: records.bindings,
      name: name ? records.name : Option.none(),
    }),
  });

/**
 * Record a new project in its own `bunny.jsonc`, before any script exists
 * (`init`'s step 7): the template's records of its account taken out, the
 * directory's name, and the kind.
 *
 * - **It gathers and judges in one call.** The project, checked with
 *   `spent` before anything is read, is the only place looked at: its file
 *   as a plain file (`readPlainIn`), the link beside it, and, by name
 *   alone, a `bunny.jsonc` above it (`readAbove`, which starts at the
 *   project's parent). The rule is `projectRecord`'s, and the kind
 *   `projectKind`'s; the answer says the kind, which step 9 creates.
 * - **The preparation**, before anything is written: a file is asked
 *   writable and the write is tried on its text; with no file, the
 *   directory is asked whether one can be made in it.
 * - **One write at most, always through `projectRecordChange`**: on
 *   the text as it is at the write, the removals, then the insertion. A
 *   refusal in the "yes" column writes the removals alone, through the
 *   same function. An empty set of removals with nothing to put in calls
 *   no `rewrite`. The write, the removals-only retry, the removal of a
 *   type-only link beside the file, and every line form one
 *   uninterruptible region; no request is made in it.
 *
 * Every failure of the system is a row of the refusal, so the error
 * channel is `never`:
 *
 * | system failure                         | row                                            |
 * | -------------------------------------- | ---------------------------------------------- |
 * | `readPlainIn` unavailable              | `unusable(unreadable, code)`                   |
 * | `ProjectFileNotPlain`                  | `not-plain(why)`                               |
 * | `creatableIn`                          | `cannot-create(code)`                          |
 * | `createIn` with `EEXIST`               | `changed`                                      |
 * | `createIn` otherwise                   | `cannot-create(code)`                          |
 * | the main `rewrite` with `ENOENT`/`ELOOP` | `changed`                                    |
 * | the main `rewrite` otherwise           | `cannot-take/unavailable(code)`, `removed: none` |
 * | the removals-only `rewrite`            | the row's own reason, `removed: failed(code)`  |
 *
 * A refusal made at the write carries `held` as the text at the write
 * holds it, so a cause that appeared since the gather is its own
 * sentence; for `changed` by `ENOENT` or `ELOOP` there is no text at the
 * write, and it carries the gathered `held`.
 */
export const recordProject = <Why>(
  project: FetchedProject,
  given: { readonly kind: KindGiven; readonly directoryName: string },
  how: ProjectRecordHow<Why>,
  says: ProjectRecordSaid<Why>,
): Effect.Effect<
  RecordedProject | ProjectRefused<Why>,
  never,
  ProjectConfig | ProjectDirectory
> =>
  Effect.gen(function* () {
    const { directory } = spent(project);
    const config = yield* ProjectConfig;
    const state = yield* ProjectDirectory;
    const linkPath = state.pathOf(directory, SCRIPT_LINK_FILE);

    // The gather: the file, the link beside it, and a file above.
    const found = yield* Effect.either(config.readPlainIn(directory));
    let file: ProjectFacts["file"];
    let handle = Option.none<ProjectConfigFile>();
    if (Either.isLeft(found)) {
      const refused =
        found.left._tag === "ProjectFileNotPlain"
          ? plainFileRefusal(found.left.why)
          : Either.left(found.left.code);
      file = Either.isRight(refused)
        ? { kind: "not-plain", why: refused.right }
        : { kind: "unreadable", code: refused.left };
    } else if (Option.isNone(found.right)) {
      file = { kind: "absent" };
    } else {
      handle = found.right;
      file = { kind: "text", text: found.right.value.text };
    }
    const read = yield* Effect.either(
      state.readPlain(directory, SCRIPT_LINK_FILE),
    );
    const link: LinkBesideProject = Either.isLeft(read)
      ? { kind: "unusable", reason: yield* linkRefusal(read.left) }
      : Option.match(read.right, {
          onNone: () => ({ kind: "none" }) as const,
          onSome: (text) => ({ kind: "read", text }) as const,
        });
    const above =
      file.kind === "absent"
        ? yield* config.readAbove(directory)
        : Option.none<string>();

    const ruled = projectRecord(
      { file, link, given: given.kind, directoryName: given.directoryName },
      how,
    );

    // The directory's name as the section holds it: the strip keeps a template's name equal to it.
    const configured = Option.getRight(configuredNameFrom(given.directoryName));
    const differs = (held: TemplateRecords): boolean =>
      templateNameDiffers(held, given.directoryName);

    const refusedWith = (
      refused: ProjectRefusal<Why>,
      removed: RemovalsFate,
    ): Effect.Effect<ProjectRefused<Why>> =>
      Effect.gen(function* () {
        // The refusal planned its name as the removals would leave it; where they were not written, the template's name is as it was.
        const nameStays =
          Option.isNone(removalsWritten(removed)) &&
          Option.isSome(refused.strip)
            ? Option.map(refused.held, differs)
            : refused.nameStays;
        const answer: ProjectRefused<Why> = {
          kind: "refused",
          refused: { ...refused, nameStays },
          removed,
        };
        yield* said(() => says.refused(answer));
        return answer;
      });

    /** The removals alone, written through the change, for a refusal in the "yes" column: what was written, or why not. */
    const removalsOnly = (
      target: ProjectConfigFile,
      plan: { readonly keep: ProjectPlan["keep"]; readonly name: boolean },
    ) =>
      Effect.gen(function* () {
        let seenHeld = Option.none<TemplateRecords>();
        const written = yield* Effect.either(
          config.rewrite(
            target,
            projectRecordChange(
              {
                keep: plan.keep,
                record: { name: Option.none(), type: Option.none() },
                removalsOnly: true,
              },
              how,
              (held) => {
                seenHeld = held;
              },
            ),
          ),
        );
        if (Either.isLeft(written)) {
          return { kind: "failed", code: written.left.code } as const;
        }
        if (Option.isSome(written.right)) return { kind: "none" } as const;
        return {
          kind: "written",
          what: removedAt(seenHeld, plan.name),
        } as const;
      });

    if (Either.isLeft(ruled)) {
      const refused = ruled.left;
      return yield* Effect.uninterruptible(
        Effect.gen(function* () {
          if (Option.isNone(refused.strip) || Option.isNone(handle)) {
            return yield* refusedWith(refused, { kind: "none" });
          }
          const removed = yield* removalsOnly(handle.value, {
            // A name held by a comment is kept as it is; otherwise the directory's is, and the template's goes.
            keep: {
              name:
                refused.reason.kind === "name-held"
                  ? Option.filter(
                      Option.some(refused.reason.old),
                      (old): old is string => typeof old === "string",
                    )
                  : configured,
            },
            name: Option.exists(refused.strip, (strip) =>
              Option.isSome(strip.name),
            ),
          });
          return yield* refusedWith(refused, removed);
        }),
      );
    }

    const plan = ruled.right;
    // A refusal of the preparation or the write leaves the file as it was: the template's name stays where it differs, as the records read show it. A file made new has none.
    const refuse = (
      reason: ProjectRefusal<Why>["reason"],
      held: Option.Option<TemplateRecords>,
    ): ProjectRefusal<Why> => ({
      reason,
      strip: Option.none(),
      held,
      // The file is left without the `type` the plan would write.
      projectKind: plan.kindAsFound,
      nameStays:
        plan.row === "new-file"
          ? Option.some(false)
          : Option.map(held, differs),
      linkBeside: plan.linkBeside,
    });
    // The records as the gather read them: for a refusal with no text at the write to read again.
    const gatheredHeld = Option.flatMap(handle, (held) => {
      try {
        return how.recordsIn(held.text);
      } catch {
        return Option.none();
      }
    });
    const inserts =
      Option.isSome(plan.record.name) || Option.isSome(plan.record.type);
    const nameRemoved = nameTakenOut(plan.name);
    const change = {
      keep: plan.keep,
      record: plan.record,
      removalsOnly: false,
    } as const;

    // The preparation: nothing is written yet.
    if (plan.row === "new-file") {
      const asked = yield* Effect.either(creatableInProject(project));
      if (Either.isLeft(asked)) {
        return yield* Effect.uninterruptible(
          refusedWith(
            refuse(
              { kind: "cannot-create", code: asked.left.code },
              gatheredHeld,
            ),
            { kind: "none" },
          ),
        );
      }
    } else if (Option.isSome(handle)) {
      const asked = yield* Effect.either(config.writable(handle.value));
      if (Either.isLeft(asked)) {
        return yield* Effect.uninterruptible(
          refusedWith(
            refuse(
              {
                kind: "cannot-take",
                why: { kind: "unavailable", code: asked.left.code },
              },
              gatheredHeld,
            ),
            { kind: "none" },
          ),
        );
      }
      const tried = projectRecordChange(change, how)(handle.value.text);
      if (Either.isLeft(tried) && tried.left.kind === "insertion") {
        const target = handle.value;
        return yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const removed = removesAnything(plan.removals)
              ? yield* removalsOnly(target, {
                  keep: plan.keep,
                  name: nameRemoved,
                })
              : ({ kind: "none" } as const);
            return yield* refusedWith(
              {
                ...refuse(
                  { kind: "cannot-take", why: { kind: "edit" } },
                  gatheredHeld,
                ),
                strip: Option.filter(
                  Option.some(plan.removals),
                  removesAnything,
                ),
                nameStays: Option.some(false),
              },
              removed,
            );
          }),
        );
      }
    }

    // The write, its retry and its lines: one region.
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        let written: ProjectConfigFile;
        let wrote: RecordedProject["wrote"];
        let seenHeld = Option.none<TemplateRecords>();
        if (plan.row === "new-file") {
          const text = how.edit(Option.none(), plan.record);
          if (Option.isNone(text)) {
            return yield* refusedWith(
              refuse(
                { kind: "cannot-take", why: { kind: "edit" } },
                Option.none(),
              ),
              { kind: "none" },
            );
          }
          const made = yield* Effect.either(madeInProject(project, text.value));
          if (Either.isLeft(made)) {
            return yield* refusedWith(
              refuse(
                made.left.code === "EEXIST"
                  ? { kind: "changed" }
                  : { kind: "cannot-create", code: made.left.code },
                Option.none(),
              ),
              { kind: "none" },
            );
          }
          written = made.right;
          wrote = "file";
        } else {
          if (Option.isNone(handle)) {
            return yield* refusedWith(
              refuse({ kind: "changed" }, Option.none()),
              {
                kind: "none",
              },
            );
          }
          written = handle.value;
          if (!removesAnything(plan.removals) && !inserts) {
            // Nothing to change: no rewrite, though the link beside is dealt with.
            wrote = "nothing";
          } else {
            const rewritten = yield* Effect.either(
              config.rewrite(
                written,
                projectRecordChange(change, how, (held) => {
                  seenHeld = held;
                }),
              ),
            );
            if (Either.isLeft(rewritten)) {
              const { code } = rewritten.left;
              return yield* refusedWith(
                code === "ENOENT" || code === "ELOOP"
                  ? refuse({ kind: "changed" }, gatheredHeld)
                  : refuse(
                      {
                        kind: "cannot-take",
                        why: { kind: "unavailable", code },
                      },
                      gatheredHeld,
                    ),
                { kind: "none" },
              );
            }
            if (Option.isSome(rewritten.right)) {
              const refusal = rewritten.right.value;
              if (refusal.kind === "insertion") {
                const removed = yield* removalsOnly(written, {
                  keep: plan.keep,
                  name: nameRemoved,
                });
                return yield* refusedWith(
                  {
                    ...refuse(
                      { kind: "cannot-take", why: { kind: "edit" } },
                      seenHeld,
                    ),
                    strip: Option.filter(
                      Option.some(plan.removals),
                      removesAnything,
                    ),
                    nameStays: Option.some(false),
                  },
                  removed,
                );
              }
              const at = refusalAtWrite<Why>(
                refusal,
                seenHeld,
                given.directoryName,
              );
              return yield* refusedWith(
                { ...refuse(at.reason, at.held), nameStays: at.nameStays },
                { kind: "none" },
              );
            }
            wrote = "section";
          }
        }
        let linkFate: ProjectLinkFate = { kind: "none-seen" };
        if (plan.linkBeside) {
          const fate = yield* removeLinkBeside(written);
          linkFate = fate.removed
            ? { kind: "removed", path: linkPath }
            : { kind: "not-removed", path: linkPath, reason: fate.reason };
        }
        // What the write took out: read again at the write where the section was rewritten, else as planned.
        const removedBy = (what: RecordedProject["wrote"]): ProjectRemovals => {
          switch (what) {
            case "section":
              return removedAt(seenHeld, nameRemoved);
            case "file":
            case "nothing":
              return plan.removals;
          }
        };
        const answer: RecordedProject = {
          kind: "recorded",
          path: written.path,
          wrote,
          removed: removedBy(wrote),
          name: plan.name,
          type: plan.type,
          projectKind: plan.kind,
          link: linkFate,
          above: plan.row === "new-file" ? above : Option.none(),
        };
        yield* said(() => says.recorded(answer));
        return answer;
      }),
    );
  });
