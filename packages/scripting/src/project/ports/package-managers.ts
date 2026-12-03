import { Context, type Effect, type Option } from "effect";
import type { PackageManager } from "../domain/scaffold.ts";

/** A package manager that is installed, and the one the directory's lockfile names when that is another than the one chosen, installed or not. */
export interface ChosenManager {
  readonly manager: PackageManager;
  readonly lockfile: Option.Option<PackageManager>;
}

export interface PackageManagersService {
  /**
   * The package manager to install `directory`'s dependencies with: one
   * that is installed on this machine, or none when there is none. Which
   * one, among several, is the adapter's to say. Nothing is run inside
   * `directory`.
   */
  readonly choose: (
    directory: string,
  ) => Effect.Effect<Option.Option<ChosenManager>>;
}

/**
 * The package managers of this machine. Sized for `bunny scripts init`;
 * `bunny dns scripts init` picks one the same way on the old stack, and
 * this moves to the kit when that family does.
 */
export class PackageManagers extends Context.Tag(
  "@bunny.net/scripting/PackageManagers",
)<PackageManagers, PackageManagersService>() {}
