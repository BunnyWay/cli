import type { ProcessNotStarted } from "@bunny.net/effect-kit";
import { Context, type Effect } from "effect";
import type {
  DirectoryExists,
  FetchedProject,
  TemplateFetchFailed,
} from "../domain/scaffold.ts";
import type { Template } from "../domain/template.ts";

export interface TemplateSourceService {
  /**
   * Make `directory`, an absolute path, from the template. Anything
   * already there is refused and left as it was. A template that cannot
   * be fetched leaves no directory. Not promised: what is left when the
   * fetch got the template and could not write it out (over git, a clone
   * whose checkout fails leaves the directory, as git does). Over git,
   * `ProcessNotStarted` says there is no `git` to run.
   */
  readonly fetch: (
    template: Template,
    directory: string,
  ) => Effect.Effect<
    FetchedProject,
    DirectoryExists | TemplateFetchFailed | ProcessNotStarted
  >;
}

/** Where a new project's files come from. */
export class TemplateSource extends Context.Tag(
  "@bunny.net/scripting/TemplateSource",
)<TemplateSource, TemplateSourceService>() {}
