import { Context, type Effect, type Option } from "effect";
import type { ProjectFileUnavailable } from "./project-directory.ts";

/** The name of the project's configuration file. */
export const PROJECT_CONFIG_FILE = "bunny.jsonc";

/** A configuration file as it was found. Nothing of it is parsed here. */
export interface ProjectConfigFile {
  readonly text: string;
  /** The absolute path of the file, where its name was found: never the target of a link. */
  readonly path: string;
}

export interface ProjectConfigService {
  /** The directory a search starts in: the working directory, absolute. A failure's path is absolute; whoever words it for a person makes it relative to this. */
  readonly directory: () => Effect.Effect<string>;
  /**
   * The nearest `bunny.jsonc`, searching from the working directory upward,
   * or none when no directory up to the top has one.
   *
   * - The nearest one that is there and cannot be read is a failure, never
   *   passed over for one further up: a link that leads nowhere or back to
   *   itself, a directory of that name, no permission, something that is
   *   not a file. Only "nothing has that name" continues the search.
   * - Who a file belongs to is not asked: a file the process may read is
   *   read (the owner's ruling, 2026-12-02).
   */
  readonly read: () => Effect.Effect<
    Option.Option<ProjectConfigFile>,
    ProjectFileUnavailable
  >;
}

/**
 * The project's configuration file, as text. The service knows no section
 * of the file: whoever reads a section decodes it. Writing it is not a
 * capability here.
 */
export class ProjectConfig extends Context.Tag(
  "@bunny.net/effect-kit/ProjectConfig",
)<ProjectConfig, ProjectConfigService>() {}
