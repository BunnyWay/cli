/**
 * The IR, assembled from the commands read from the spec and the rest of the
 * overlay: id brands, business objects, sections, prompts, and the overlay's
 * lists that mark commands. Decoded with the `Ir` Schema before it's returned,
 * so what's written is what consumers can read.
 */
import {
  type BusinessObject,
  type CommandMeta,
  decodeIr,
  type IdBrand,
  IR_VERSION,
  type Ir,
  toolName,
} from "@bunny.net/ir";
import {
  checkActionFlags,
  checkChangingReads,
  checkCommandLists,
  checkDestructive,
  checkIdempotent,
  checkPrompts,
  checkSections,
  checkToolNames,
  checkUndeclaredRequestBodies,
} from "./checks/commands.ts";
import { attachLookups, brandIds, resourceKeys } from "./checks/ids.ts";
import {
  checkChoiceHandlers,
  checkDeploys,
  checkObject,
  checkObjectIds,
  checkObjectPaths,
  checkSharedSections,
  collectInvariants,
  settingsObject,
} from "./checks/objects.ts";
import { checkOverlayNames, fail, modelFieldsOf, type Schema, specNames } from "./checks/spec.ts";
import type { Read } from "./commands.ts";
import { checkHandlerNeeds } from "./needs.ts";
import {
  agentTools,
  changingReads,
  commands as commandOverlay,
  dashboard as dashboardOverlay,
  destructive as destructiveOverlay,
  groups as groupOverlay,
  hidden,
  idAliases,
  idempotent as idempotentOverlay,
  idLookups,
  objects as objectOverlay,
  prompts,
  resourceKeys as resourceKeyOverlay,
  secretFields,
  sections as sectionOverlay,
  settings as settingsOverlay,
  undeclaredBodies,
  undeclaredRequestBodies,
  undeclaredSecretFields,
  unnamed,
  withheldBodies,
  withheldFields,
} from "./overlay/index.ts";
import type { SchemaReader } from "./schemas.ts";
import type { Merged } from "./specs.ts";

/** The generated IR doesn't decode with its own Schema: printed alone, without a stack. */
export class IrSchemaError extends Error {}

/**
 * The IR, and its JSON as written to ir.json, failing on the first problem any check finds.
 * Changes `read.commands` in place, and adds each per-resource key to `merged.apis`.
 */
export function assembleIr(
  merged: Merged,
  read: Read,
  reader: SchemaReader,
  specVersions: string,
): { readonly ir: Ir; readonly irJson: string } {
  const { spec, unnamedHidden, apis } = merged;
  const { commands, groups, declaredBodies } = read;
  const schemas = spec.components.schemas;

  // Id brands: each id path parameter takes a brand named for what it identifies, so
  // `/pullzone/{id}` and `/pullzone/{pullZoneId}/edgerules` both take a `PullZoneId`.
  // Before business objects, so a settings group's id takes its resource's brand. Brands
  // people refer to by name say where the names are (`idLookups`).
  const branded = brandIds(commands, schemas, { idAliases, dashboard: dashboardOverlay });
  commands.splice(0, commands.length, ...branded.commands);
  const idBrands = attachLookups(branded.brands, idLookups, commands, schemas);

  const objects = businessObjects(commands, schemas);
  noteSettingsGroups(commands, objects);

  // Descriptions for intermediate paths: the overlay's sections, and each settings group's own.
  const sections: Record<string, string> = {
    ...sectionOverlay,
    ...Object.fromEntries(
      objects.filter((object) => object.settings).map((object) => [object.path.join(" "), object.description]),
    ),
  };
  // Overlay entries keyed by spec names must still match the spec (checks/spec.ts).
  fail(
    checkOverlayNames(specNames(spec), {
      hidden,
      unnamedHidden,
      commands: commandOverlay,
      unnamed,
      groups: groupOverlay,
      secretFields,
      withheldFields,
      undeclaredSecretFields,
    }),
  );

  fail(
    checkSections(sections, [
      ...commands.map((command) => command.path),
      ...objects.flatMap((object) => object.actions.map((action) => [...object.path, action.name])),
    ]),
  );

  attachPrompts(commands, schemas, idBrands);
  commands.sort((a, b) => a.id.localeCompare(b.id));
  markCommands(commands, declaredBodies);

  // MCP clients refuse long tool names: name the command shorter in the owning overlay's `commands`.
  fail(
    checkToolNames([
      ...commands.map((command) => command.tool),
      ...objects.flatMap((object) => object.actions.map((action) => toolName([...object.path, action.name]))),
    ]),
  );

  // Per-resource keys: an API that takes a key per resource (a video library's), and where it's read.
  Object.assign(
    apis,
    resourceKeys(resourceKeyOverlay, {
      apis,
      commands,
      schemas,
      secretFields: [...secretFields, ...undeclaredSecretFields],
    }),
  );

  const models = [...new Set(commands.flatMap((command) => (command.response?.model ? [command.response.model] : [])))];

  const ir: Ir = {
    irVersion: IR_VERSION,
    spec: { name: "bunny.net", version: specVersions },
    operations: {
      groups: [...groups],
      sections,
      commands,
      models: Object.fromEntries(models.sort().map((model) => [model, modelFieldsOf(schemas, model)])),
      enums: Object.fromEntries(
        models
          .map((model) => [model, reader.collectEnums({ $ref: `#/components/schemas/${model}` })] as const)
          .filter(([, enums]) => Object.keys(enums).length > 0),
      ),
      agentTools: Object.entries(agentTools).map(([id, description]) => ({ id, description })),
      secretFields: [...secretFields, ...undeclaredSecretFields],
      withheldFields,
      apis,
      ids: idBrands,
    },
    objects,
  };

  // What's written is what's checked: the JSON, as consumers will read it, against the IR Schema.
  const irJson = `${JSON.stringify(ir, null, 2)}\n`;
  try {
    decodeIr(JSON.parse(irJson));
  } catch (error) {
    throw new IrSchemaError(`The generated IR doesn't match its Schema (packages/ir/src/ir.ts):\n${String(error)}`);
  }
  // What domain's inputs.ts is generated from: each object's id Schema and its choices handlers.
  fail(checkObjectIds(objects, idBrands));
  fail(checkChoiceHandlers(objects));

  return { ir, irJson };
}

/**
 * Business objects: the overlay's `objects`, then one per settings group. Both are checked against the
 * commands here; the handlers they name are registered by @bunny.net/domain, which checks them on load.
 */
function businessObjects(commands: ReadonlyArray<CommandMeta>, schemas: Record<string, Schema>): Array<BusinessObject> {
  // Invariants are named across every object, so an action can check another object's (a site, the storage zone's).
  const invariants = collectInvariants(objectOverlay);
  const objectContext = { commands, schemas };
  const objects: Array<BusinessObject> = [
    ...objectOverlay.map((overlay) => checkObject(overlay, { ...objectContext, invariants })),
    ...Object.entries(settingsOverlay).map((entry) =>
      settingsObject(entry, { ...objectContext, objects: objectOverlay }),
    ),
  ];
  fail(checkObjectPaths(objects));
  fail(checkActionFlags(objects));
  fail(checkDeploys(objects));
  checkHandlerNeeds(
    objects.flatMap((object) =>
      object.actions.map((action) => ({
        ...action,
        where: `objects["${object.path.join(" ")}"].actions.${action.name}`,
      })),
    ),
  );
  // A section may serve several objects over the same thing: they share the id Schema, and at most one deploys it.
  fail(checkSharedSections(objects));

  return objects;
}

/** A command settings groups change says so, so `--help` and its MCP tool point at them rather than `--body`. */
function noteSettingsGroups(commands: Array<CommandMeta>, objects: ReadonlyArray<BusinessObject>): void {
  commands.forEach((command, index) => {
    const groups = objects.filter((object) => object.settings?.update === command.id).map((object) => object.path);
    if (groups.length === 0) return;
    const note = `Settings groups change parts of this one at a time, and read them back: ${groups.map((path) => `bunny ${path.join(" ")}`).join(", ")}.`;
    commands[index] = { ...command, description: command.description ? `${command.description}\n\n${note}` : note };
  });
}

/** Attach the overlay's questions, failing on any field or choice source the spec does not have. */
function attachPrompts(
  commands: Array<CommandMeta>,
  schemas: Record<string, Schema>,
  idBrands: ReadonlyArray<IdBrand>,
): void {
  fail(checkPrompts(prompts, commands, schemas, idBrands));
  for (const [id, overlay] of Object.entries(prompts)) {
    const index = commands.findIndex((command) => command.id === id);
    const command = commands[index] as CommandMeta;
    const ask = overlay.ask.map((entry) => {
      const spec = typeof entry === "string" ? { field: entry } : entry;

      return { name: spec.field, message: spec.message, choices: spec.choices };
    });
    commands[index] = { ...command, prompts: { intro: overlay.intro, ask } };
  }
}

/** The overlay's lists of commands, each checked against the commands and then marked on them. */
function markCommands(commands: Array<CommandMeta>, declaredBodies: ReadonlySet<string>): void {
  fail(checkCommandLists(commands, { undeclaredBodies, withheldBodies, agentTools }));
  fail(checkUndeclaredRequestBodies(commands, undeclaredRequestBodies, declaredBodies));

  // Bodies too free-form for a field name to mark: the whole body is withheld from traces and plans.
  for (const id of withheldBodies) {
    const index = commands.findIndex((command) => command.id === id);
    commands[index] = { ...(commands[index] as CommandMeta), withheldBody: true };
  }

  // GETs that change something (requesting a certificate): writes, so a dry run never sends one.
  fail(checkChangingReads(commands, changingReads));
  for (const id of changingReads) {
    const index = commands.findIndex((command) => command.id === id);
    commands[index] = { ...(commands[index] as CommandMeta), readOnly: false };
  }

  // Commands that destroy or invalidate something without an HTTP DELETE: resetting a key, purging a cache.
  fail(checkDestructive(commands, destructiveOverlay));
  for (const id of destructiveOverlay) {
    const index = commands.findIndex((command) => command.id === id);
    commands[index] = { ...(commands[index] as CommandMeta), destructive: true };
  }

  // POSTs and PATCHes safe to send twice, so every client retries them as it does GET, PUT and DELETE.
  fail(checkIdempotent(commands, idempotentOverlay));
  for (const id of idempotentOverlay) {
    const index = commands.findIndex((command) => command.id === id);
    commands[index] = { ...(commands[index] as CommandMeta), idempotent: true };
  }
}
