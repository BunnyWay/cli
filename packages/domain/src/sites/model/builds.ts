/**
 * `sites build`: the command a framework's build runs. The frameworks, how
 * each builds and how one is detected are `@bunny.net/framework-detector`'s,
 * which the dashboard uses too.
 */
import { type FrameworkPreset, type PackageManager, presetBuildCommand } from "@bunny.net/framework-detector";
import { Schema } from "effect";

export {
  detectFrameworkFrom,
  detectPackageManagerFrom,
  type FrameworkPreset,
  findPreset,
  type PackageManager,
  type ProjectSnapshot,
} from "@bunny.net/framework-detector";

/** A build to run: a program and its arguments, as a person would type them. */
export interface BuildCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/** The build a framework runs, through the project's package manager for a JavaScript one. None for plain static files. */
export const frameworkBuild = (framework: FrameworkPreset, manager: PackageManager): BuildCommand | undefined => {
  const [command, ...args] = presetBuildCommand(framework, manager)?.split(" ") ?? [];
  return command ? { command, args } : undefined;
};

/** A command given by hand runs in a shell, as the released CLI's does. */
export const shellBuild = (line: string): BuildCommand => ({ command: "sh", args: ["-c", line] });

/** What `sites build` ran. */
export const SiteBuild = Schema.Struct({
  /** The framework detected or named; none for a command given by hand with nothing detected. */
  framework: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String })),
  command: Schema.String,
  /** Where it wrote, when the framework fixes it: what `sites deploy` takes. */
  dir: Schema.NullOr(Schema.String),
});
export type SiteBuild = typeof SiteBuild.Type;
