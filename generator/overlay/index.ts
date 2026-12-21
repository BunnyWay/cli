/**
 * The overlay: every product team's part, merged.
 *
 * Each product team owns one file here (`cdn.ts`, `stream.ts`, ...) and
 * changes only that file; `.github/CODEOWNERS` routes the review to them.
 * This file merges them into the names the generator reads, and fails when
 * two products claim the same key, entry or business object path, naming
 * both files. Owned by the CLI team.
 *
 * A new product: add its file, then add it to `products` below.
 */
import { overlay as account } from "./account.ts";
import { overlay as apps } from "./apps.ts";
import { overlay as cdn } from "./cdn.ts";
import { overlay as database } from "./database.ts";
import { overlay as dns } from "./dns.ts";
import { checkOutputOrder, merger, type OutputOrder, type Product, resolveObject } from "./merge.ts";
import { overlay as sandbox } from "./sandbox.ts";
import { overlay as scripts } from "./scripts.ts";
import { overlay as sites } from "./sites.ts";
import { overlay as storage } from "./storage.ts";
import { overlay as stream } from "./stream.ts";
import type {
  GroupOverlay,
  IdLookupOverlay,
  PromptOverlay,
  ResolvedObject,
  ResourceKeyOverlay,
  SettingsGroup,
} from "./types.ts";

export type {
  ActionOverlay,
  FieldOverlay,
  IdLookupOverlay,
  ObjectOverlay,
  ProductOverlay,
  PromptOverlay,
  ResolvedObject,
  ResourceKeyOverlay,
  SettingsGroup,
  SettingsSwitch,
  SettingsValue,
} from "./types.ts";

/** Every product overlay, in merge order. */
const products: ReadonlyArray<Product> = [
  ["cdn.ts", cdn],
  ["dns.ts", dns],
  ["storage.ts", storage],
  ["stream.ts", stream],
  ["scripts.ts", scripts],
  ["database.ts", database],
  ["account.ts", account],
  ["sites.ts", sites],
  ["apps.ts", apps],
  ["sandbox.ts", sandbox],
];

/**
 * Parts whose merged order reaches the IR (the order of MCP agent tools,
 * business objects, and the secret and withheld field lists), where that order predates the split and differs from `products`.
 * Pinned here so the split moved nothing; products not listed follow in
 * `products` order. Lookup tables (groups, commands, views, ...) don't care.
 */
const outputOrder: OutputOrder = {
  secretFields: ["storage.ts", "stream.ts", "cdn.ts"],
  withheldFields: ["scripts.ts", "stream.ts"],
  objects: ["scripts.ts", "storage.ts", "sites.ts"],
};

const [orderProblem] = checkOutputOrder(products, outputOrder);
if (orderProblem) throw new Error(orderProblem);

const merge = merger(products, outputOrder);
const mergeRecord = merge.record;
const mergeList = merge.list;
const mergeObjects = merge.objects;

/** OpenAPI tag → top-level command group. */
export const groups: Record<string, GroupOverlay> = mergeRecord("groups", (overlay) => overlay.groups);

/** operationId → command path. */
export const commands: Record<string, string> = mergeRecord("commands", (overlay) => overlay.commands);

/** OpenAPI tag → the overlay file whose `groups` claims it, so a message can name the file to edit. */
export const tagOwners: Record<string, string> = Object.fromEntries(
  products.flatMap(([file, overlay]) => Object.keys(overlay.groups ?? {}).map((tag) => [tag, file])),
);

/** Operations a product hasn't named yet, operationId → the file that lists it. */
export const unnamed: ReadonlyMap<string, string> = new Map(
  mergeList("unnamed", (overlay) => overlay.unnamed).map((id) => [
    id,
    products.find(([, overlay]) => overlay.unnamed?.includes(id))?.[0] as string,
  ]),
);

/** Operations the CLI and MCP never expose. */
export const hidden = new Set<string>(mergeList("hidden", (overlay) => overlay.hidden));

/** GETs that change something, treated as writes. */
export const changingReads: ReadonlyArray<string> = mergeList("changingReads", (overlay) => overlay.changingReads);

/** Commands that destroy or invalidate something without being an HTTP DELETE. */
export const destructive: ReadonlyArray<string> = mergeList("destructive", (overlay) => overlay.destructive);
export const idempotent: ReadonlyArray<string> = mergeList("idempotent", (overlay) => overlay.idempotent);

/** Default response fields per model. */
export const views: Record<string, ReadonlyArray<string>> = mergeRecord("views", (overlay) => overlay.views);

/** The body fields each command shows up front: its body flags, and an agent's slim schema. */
export const bodyFields: Record<string, ReadonlyArray<string>> = mergeRecord(
  "bodyFields",
  (overlay) => overlay.bodyFields,
);

/** Hand-picked MCP tools, loaded up front. */
export const agentTools: Record<string, string> = mergeRecord("agentTools", (overlay) => overlay.agentTools);

/** Fields agents never see unless they ask for them by name. */
export const secretFields: ReadonlyArray<string> = mergeList("secretFields", (overlay) => overlay.secretFields);

/** Secrets the API returns but the spec doesn't declare. */
export const undeclaredSecretFields: ReadonlyArray<string> = mergeList(
  "undeclaredSecretFields",
  (overlay) => overlay.undeclaredSecretFields,
);

/** Kept out of `--verbose` traces besides the secrets. */
export const withheldFields: ReadonlyArray<string> = mergeList("withheldFields", (overlay) => overlay.withheldFields);

/** Commands whose whole request body is kept out of traces and dry-run plans. */
export const withheldBodies: ReadonlyArray<string> = mergeList("withheldBodies", (overlay) => overlay.withheldBodies);

/** Id brands that name the same thing in two specs, derived brand → the one to use. */
export const idAliases: Record<string, string> = mergeRecord("idAliases", (overlay) => overlay.idAliases);

/** The dashboard's page for one, by id brand. */
export const dashboard: Record<string, string> = mergeRecord("dashboard", (overlay) => overlay.dashboard);
/** Id brands people refer to by name, and where the names are. */
export const idLookups: Record<string, IdLookupOverlay> = mergeRecord("idLookups", (overlay) => overlay.idLookups);

/** APIs that take a key per resource instead of the account key. */
export const resourceKeys: Record<string, ResourceKeyOverlay> = mergeRecord(
  "resourceKeys",
  (overlay) => overlay.resourceKeys,
);

/** Response fields the API sends as null although the spec says they can't be. */
export const undeclaredNulls: ReadonlyArray<string> = mergeList(
  "undeclaredNulls",
  (overlay) => overlay.undeclaredNulls,
);

/** Operations whose success body the spec leaves out although the API sends one. */
export const undeclaredBodies: ReadonlyArray<string> = mergeList(
  "undeclaredBodies",
  (overlay) => overlay.undeclaredBodies,
);

/** Commands whose request body the spec leaves out, command id → the content type the API takes. */
export const undeclaredRequestBodies: Record<string, string> = mergeRecord(
  "undeclaredRequestBodies",
  (overlay) => overlay.undeclaredRequestBodies,
);

/** Flag renames for inputs that would clash with another flag. */
export const flags: Record<string, Readonly<Record<string, string>>> = mergeRecord("flags", (overlay) => overlay.flags);

/** Questions a command asks when a flag is missing and the terminal can prompt. */
export const prompts: Record<string, PromptOverlay> = mergeRecord("prompts", (overlay) => overlay.prompts);

/** Settings groups by command path. */
export const settings: Record<string, SettingsGroup> = mergeRecord("settings", (overlay) => overlay.settings);

/** Descriptions for intermediate command paths that aren't groups. */
export const sections: Record<string, string> = mergeRecord("sections", (overlay) => overlay.sections);

/** Business objects, declared as data, with the overlay's defaults filled in. */
export const objects: ReadonlyArray<ResolvedObject> = mergeObjects().map(resolveObject);
