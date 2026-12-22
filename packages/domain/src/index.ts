/**
 * @bunny.net/domain: bunny.net business objects.
 *
 * The API is organised around resources (a script, a pull zone, a
 * hostname). People think in business objects built from several of them
 * (an Edge Script, a site). Each business object here is a Schema with
 * its invariants, a mapping from the generated resources, use cases over
 * the `Api` port, and pure behaviour. Each is declared as data in the IR
 * (generator/overlay/); this package registers the code it names. The
 * CLI and MCP mount every entry in `businessObjects` without code of their
 * own.
 *
 * No Node built-ins, so it runs on Edge Scripting too.
 */

import type { CommandMeta, ParamMeta } from "@bunny.net/catalogue";
import { linkedParam as linkedParamOf, sectionsFor } from "@bunny.net/ir";
import { ir } from "@bunny.net/ir/data";
import { handlers as apps } from "./apps/index.ts";
import { handlers as databases } from "./databases/index.ts";
import { handlers as dns } from "./dns/index.ts";
import { handlers as files } from "./files/index.ts";
import { handlers as imports } from "./imports/index.ts";
import type { BusinessObject } from "./kernel/business-object.ts";
import { discover } from "./kernel/discovery.ts";
import { type DeployObject, deployOf, fromIr, mergeHandlers } from "./kernel/from-ir.ts";
import { handlers as libraries } from "./libraries/index.ts";
import { handlers as pullZones } from "./pullzones/index.ts";
import { handlers as registry } from "./registry/index.ts";
import { handlers as sandboxes } from "./sandboxes/index.ts";
import { handlers as scripts } from "./scripts/index.ts";
import { handlers as settings } from "./settings/index.ts";
import { handlers as sites } from "./sites/index.ts";
import { handlers as sql } from "./sql/index.ts";
import { handlers as storage } from "./storage/index.ts";
import { handlers as videos } from "./videos/index.ts";

export * as Apps from "./apps/index.ts";
export * as Databases from "./databases/index.ts";
export * as Dns from "./dns/index.ts";
export * as StorageFiles from "./files/index.ts";
export * as Inputs from "./generated/inputs.ts";
export * as StreamImports from "./imports/index.ts";
export * from "./kernel/business-object.ts";
export * from "./kernel/deploy/index.ts";
export * from "./kernel/discovery.ts";
export * from "./kernel/dotenv.ts";
export * from "./kernel/errors.ts";
export * from "./kernel/from-ir.ts";
export * from "./kernel/ids.ts";
export { firstProblem, matching, problem, rules } from "./kernel/input.ts";
export * from "./kernel/ports/index.ts";
export * from "./kernel/refs.ts";
export { instantClock } from "./kernel/testing.ts";
export * from "./kernel/wait.ts";
export * as StreamLibraries from "./libraries/index.ts";
export * as PullZones from "./pullzones/index.ts";
export * as ContainerRegistry from "./registry/index.ts";
export * as Sandboxes from "./sandboxes/index.ts";
export * as Scripts from "./scripts/index.ts";
export * as Settings from "./settings/index.ts";
export * as Sites from "./sites/index.ts";
export * as DatabaseSql from "./sql/index.ts";
export * as Storage from "./storage/index.ts";
export * as StreamVideos from "./videos/index.ts";

/** The code the IR's business objects name: use cases, id and output Schemas, choices, rules. */
export const handlers = mergeHandlers(
  scripts,
  storage,
  settings,
  sites,
  pullZones,
  databases,
  apps,
  files,
  sql,
  registry,
  sandboxes,
  videos,
  libraries,
  imports,
  dns,
);

/** Every business object in the IR, with its handlers, for the interfaces to mount. */
export const businessObjects: ReadonlyArray<BusinessObject> = ir.objects.map((object) => fromIr(object, handlers));

/**
 * What the interfaces find, describe and run: generated commands and
 * business-object actions as one list, replaced commands left out.
 */
export const discovery = discover(businessObjects);

/** Every object `bunny deploy` manages, by its bunny.jsonc section, in plan order. */
export const deployObjects: ReadonlyMap<string, DeployObject> = new Map(
  ir.objects
    .flatMap((declared, index) =>
      declared.deploy ? [deployOf(declared, businessObjects[index] as BusinessObject, handlers)] : [],
    )
    .sort((a, b) => a.deploy.order - b.deploy.order)
    .map((object) => [object.deploy.section, object]),
);

/** The bunny.jsonc sections whose entries hold ids of this brand: `StorageZoneId` → `storage`, `sites`. */
export const linkedSections = (brand: string | undefined): ReadonlyArray<string> => sectionsFor(ir.objects, brand);

/**
 * The path parameter of a generated command that bunny.jsonc fills in when
 * it's left out: its only one, taking a linked object's id brand
 * (`bunny pullzones get` in a project linking one pull zone).
 */
export const linkedParam = (command: CommandMeta): ParamMeta | undefined => linkedParamOf(ir.objects, command);
