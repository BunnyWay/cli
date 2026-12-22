/**
 * Which ids a project's bunny.jsonc can stand in for, shared by the
 * interfaces (which fill them in) and the reference docs (which say so), so
 * the rule is written once.
 *
 * An object with a `section` (pull zones, storage zones, sites, scripts,
 * databases) is linked through bunny.jsonc: an entry there with an id is the
 * default for that object's actions. The same id is the default for a
 * generated command whose only path parameter takes the object's id brand:
 * `bunny pullzones get` inside a project linking one pull zone gets that one.
 * A command with two path parameters doesn't: which one was left out would
 * be a guess. A business object without a section of its own (a settings
 * group, `storage files`) takes it the same way, from every section linking
 * its id's brand.
 */
import type { BusinessObject } from "./objects.ts";
import type { CommandMeta, ParamMeta } from "./operations.ts";

/** The project's file, in the directory a command runs in. */
export const CONFIG_FILE = "bunny.jsonc";

/**
 * The `version` a new bunny.jsonc starts with. Here rather than in
 * `@bunny.net/config` so an action that starts one (`apps init`, through
 * the `Workspace` port) writes the same.
 */
export const CONFIG_VERSION = "2026-12-15";

/** The bunny.jsonc sections whose entries hold ids of this brand: `StorageZoneId` → `storage`, `sites`. */
export const sectionsFor = (objects: ReadonlyArray<BusinessObject>, brand: string | undefined) =>
  brand === undefined
    ? []
    : [
        // Once each: objects sharing a section (`scripts`, `scripts env`) link the same ids.
        ...new Set(objects.flatMap((object) => (object.section && object.id.schema === brand ? [object.section] : []))),
      ];

/** The command's path parameter bunny.jsonc can fill in when it's left out, if it has one. */
export const linkedParam = (objects: ReadonlyArray<BusinessObject>, command: CommandMeta): ParamMeta | undefined => {
  const positionals = command.params.filter((param) => param.in === "path" && !param.detached);
  const only = positionals.length === 1 ? positionals[0] : undefined;
  return only && sectionsFor(objects, only.brand).length > 0 ? only : undefined;
};
