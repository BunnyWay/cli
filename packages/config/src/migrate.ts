/**
 * `bunny migrate`: a project the released bunny CLI (v0.25 and earlier)
 * set up, moved to this CLI's bunny.jsonc.
 *
 * The released CLI keeps a project in two places:
 *
 * - bunny.jsonc, version `2026-05-11`: one `app` (Magic Containers) and one
 *   `sites` block, and, from its assets pull request (BunnyWay/cli#336), one
 *   `scripts` block.
 * - `.bunny/<kind>.json`, one link per kind: `app.json`, `site.json`,
 *   `script.json`, `dns-script.json`, `pullzone.json`, `storage.json`,
 *   `database.json`, `stream.json`, `dns.json`.
 *
 * Here a project is one bunny.jsonc with an entry per object, by name, its id
 * beside it. `migrate` builds those entries from both places and writes them
 * into the file: a file in the old format is replaced, a current one gets the
 * entries added (comments kept). An object already linked is left alone. What
 * has nowhere to go is said, never dropped quietly. Nothing here reads the
 * disk; the command does.
 */

import { CONFIG_FILE, CONFIG_VERSION } from "@bunny.net/ir";
import { Effect, Schema } from "effect";
import { applyEdits, modify, type ParseError, parse, visit } from "jsonc-parser";
import { ConfigError, projectName } from "./config.ts";

/** The released CLI's links, by file name under `.bunny/`, and the section each goes in. */
export const LEGACY_LINKS = {
  "app.json": "apps",
  "site.json": "sites",
  "script.json": "scripts",
  "dns-script.json": "scripts",
  "pullzone.json": "pullzones",
  "storage.json": "storage",
  "database.json": "databases",
  "stream.json": "stream",
  "dns.json": undefined,
} as const satisfies Record<string, string | undefined>;

export type LegacyLink = keyof typeof LEGACY_LINKS;

/** One entry `migrate` adds, and where it came from. */
export interface MigratedEntry {
  readonly section: string;
  readonly key: string;
  readonly id?: string | number;
  readonly from: ReadonlyArray<string>;
}

export interface Migration {
  /** The new bunny.jsonc. */
  readonly text: string;
  /** Whether the old file was replaced (it was in the released CLI's format), rather than added to. */
  readonly replaced: boolean;
  readonly entries: ReadonlyArray<MigratedEntry>;
  /** `.bunny/` files whose link is now in bunny.jsonc, to remove. */
  readonly carried: ReadonlyArray<LegacyLink>;
  /** What didn't carry over, and what to do about it. */
  readonly notes: ReadonlyArray<string>;
}

/** Neither an old-format bunny.jsonc nor a link to carry. */
export class NothingToMigrate extends Schema.TaggedError<NothingToMigrate>()("NothingToMigrate", {
  message: Schema.String,
}) {}

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
const positive = (value: unknown) => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : undefined);
/** Keys with a value, so an entry holds only what was set. */
const compact = (entry: Json) => Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined));

const SCRIPT_TYPES: Record<number, string> = { 0: "dns", 1: "standalone", 2: "middleware" };

/** A legacy file the command found: its text, or that it couldn't be read. */
export type LegacyFiles = Partial<Record<LegacyLink, string>>;

export interface MigrateFrom {
  /** bunny.jsonc as it is, if there is one. */
  readonly config?: string;
  readonly links: LegacyFiles;
  /** The project directory's name: the project's name when the file has none. */
  readonly directory: string;
}

export const migrate = (from: MigrateFrom) =>
  Effect.gen(function* () {
    const notes: string[] = [];
    const errors: ParseError[] = [];
    const current = from.config === undefined ? undefined : parse(from.config, errors, { allowTrailingComma: true });
    if (errors.length > 0 || (from.config !== undefined && !isRecord(current))) {
      return yield* new ConfigError({
        message: `${CONFIG_FILE} isn't valid JSON with comments, so it can't be migrated`,
      });
    }
    const version = isRecord(current) ? text(current.version) : undefined;
    const legacy = isRecord(current) && (version === undefined || version < CONFIG_VERSION);
    if (isRecord(current) && version !== undefined && version > CONFIG_VERSION) {
      return yield* new ConfigError({
        message: `${CONFIG_FILE} is version ${version}, newer than this CLI reads (${CONFIG_VERSION}). Upgrade bunny.`,
      });
    }

    // The links, read leniently: one that isn't JSON, or has no id, is said and left where it is.
    const links: Partial<Record<LegacyLink, Json>> = {};
    for (const [file, raw] of Object.entries(from.links) as Array<[LegacyLink, string]>) {
      const errs: ParseError[] = [];
      const value = parse(raw, errs);
      if (errs.length > 0 || !isRecord(value)) {
        notes.push(`.bunny/${file} isn't JSON, so it's left as it is`);
        continue;
      }
      links[file] = value;
    }

    const entries: Array<{ section: string; key: string; value: Json; from: string[]; link?: LegacyLink }> = [];
    const add = (section: string, name: string | undefined, value: Json, source: string, link?: LegacyLink) => {
      entries.push({ section, key: projectName(name ?? section), value, from: [source], link });
    };
    const carried = new Set<LegacyLink>();

    // The old file's blocks, each with the link that gave it its id.
    if (legacy && isRecord(current)) {
      if (isRecord(current.app)) {
        const app = current.app;
        const link = links["app.json"];
        const entry = migrateApp(app, link, notes);
        add("apps", text(app.name), entry, `${CONFIG_FILE} app`);
        if (link) {
          entries[entries.length - 1]?.from.push(".bunny/app.json");
          if (link.id !== undefined) carried.add("app.json");
          delete links["app.json"];
        }
      }
      if (isRecord(current.sites)) {
        const site = current.sites;
        const link = links["site.json"];
        const keep = site.keep;
        if (keep === "all")
          notes.push('sites.keep "all" has no equivalent: `bunny sites deployments prune` keeps what --keep says');
        add(
          "sites",
          text(site.name) ?? text(link?.name),
          compact({
            id: positive(link?.id),
            name: text(site.name),
            dir: text(site.dir),
            build: text(site.build),
            spa: typeof site.spa === "boolean" ? site.spa : undefined,
            keep: Number.isInteger(keep) ? keep : undefined,
          }),
          `${CONFIG_FILE} sites`,
        );
        if (link) {
          entries[entries.length - 1]?.from.push(".bunny/site.json");
          if (positive(link.id)) carried.add("site.json");
          delete links["site.json"];
        }
      }
      if (isRecord(current.scripts)) {
        const script = current.scripts;
        const link = links["script.json"];
        const id = positive(script.id) ?? positive(link?.id);
        const assets = isRecord(script.assets) ? script.assets : undefined;
        if (script.pullZones !== undefined) {
          notes.push(
            "scripts.pullZones isn't carried: a script's assets go to its own pull zone. Point another pull zone at the script with `bunny pullzones` (middlewareScriptId)",
          );
        }
        add(
          "scripts",
          text(script.name) ?? text(link?.name),
          compact({
            id,
            name: text(script.name),
            type: text(script.type) ?? SCRIPT_TYPES[link?.scriptType as number],
            entry: text(script.main),
            assets: assets ? compact({ directory: text(assets.directory), binding: text(assets.binding) }) : undefined,
          }),
          `${CONFIG_FILE} scripts`,
        );
        if (link) {
          entries[entries.length - 1]?.from.push(".bunny/script.json");
          if (positive(link.id)) carried.add("script.json");
          delete links["script.json"];
        }
      }
      for (const key of Object.keys(current)) {
        if (!["$schema", "version", "app", "sites", "scripts"].includes(key)) {
          notes.push(`${CONFIG_FILE}'s "${key}" isn't a key the released CLI wrote, so it isn't carried`);
        }
      }
    }

    // The links left: each its own entry, by the name it saved.
    for (const [file, link] of Object.entries(links) as Array<[LegacyLink, Json]>) {
      const section = LEGACY_LINKS[file];
      const id = file === "database.json" || file === "app.json" ? text(link.id) : positive(link.id);
      if (section === undefined) {
        notes.push(
          `.bunny/dns.json (zone ${String(link.domain ?? link.id)}) isn't carried: DNS zones aren't linked in ${CONFIG_FILE}, so name the zone in each \`bunny dns\` command`,
        );
        continue;
      }
      if (id === undefined) {
        notes.push(`.bunny/${file} links nothing yet (no id), so it's left as it is`);
        continue;
      }
      const name = text(link.name);
      if (file === "app.json") {
        add("apps", from.directory, migrateApp({}, link, notes), ".bunny/app.json", file);
      } else if (file === "script.json" || file === "dns-script.json") {
        const type = file === "dns-script.json" ? "dns" : SCRIPT_TYPES[link.scriptType as number];
        add("scripts", name, compact({ id, type, entry: text(link.entry) }), `.bunny/${file}`, file);
      } else {
        add(section, name, { id }, `.bunny/${file}`, file);
      }
      carried.add(file);
    }

    // Into the file: the old one starts over; a current one keeps what it has, comments too.
    let result =
      legacy || from.config === undefined
        ? `${JSON.stringify({ version: CONFIG_VERSION, name: projectName(from.directory) }, null, 2)}\n`
        : (from.config as string);
    if (legacy && from.config !== undefined && hasComments(from.config)) {
      notes.push(`The old ${CONFIG_FILE}'s comments aren't carried: the file is written anew`);
    }
    const existing = legacy ? {} : ((current as Json | undefined) ?? {});
    const added: MigratedEntry[] = [];
    for (const entry of entries) {
      const section = isRecord(existing[entry.section]) ? (existing[entry.section] as Json) : {};
      const taken = new Set([
        ...Object.keys(section),
        ...added.filter((each) => each.section === entry.section).map((each) => each.key),
      ]);
      const id = entry.value.id as string | number | undefined;
      const already = Object.entries(section).find(
        ([, each]) => isRecord(each) && id !== undefined && String(each.id) === String(id),
      );
      if (already) {
        notes.push(`${entry.from.join(" and ")}: ${entry.section}.${already[0]} links it already`);
        continue;
      }
      let key = entry.key;
      for (let n = 2; taken.has(key); n++) key = `${entry.key}-${n}`;
      result = applyEdits(
        result,
        modify(result, [entry.section, key], entry.value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
      );
      added.push({ section: entry.section, key, ...(id === undefined ? {} : { id }), from: entry.from });
    }

    if (added.length === 0 && !legacy) {
      const why =
        from.config === undefined
          ? `no ${CONFIG_FILE} here`
          : `${CONFIG_FILE} is this CLI's format (${CONFIG_VERSION})`;
      const left =
        Object.keys(from.links).length === 0 ? "there are no links in .bunny/" : "nothing in .bunny/ is left to carry";
      return yield* new NothingToMigrate({
        message: [`Nothing to migrate: ${why}, and ${left}`, ...notes].join("\n  "),
      });
    }

    return {
      text: result,
      replaced: legacy,
      entries: added,
      carried: [...carried],
      notes,
    } satisfies Migration;
  });

/** The `app` block (or only its link) as an `apps` entry. */
const migrateApp = (app: Json, link: Json | undefined, notes: string[]) => {
  const registries = isRecord(link?.containers) ? link.containers : {};
  let regions: ReadonlyArray<string> | undefined;
  if (Array.isArray(app.regions)) regions = app.regions as string[];
  else if (isRecord(app.regions)) {
    const required = Array.isArray(app.regions.required) ? (app.regions.required as string[]) : [];
    const allowed = Array.isArray(app.regions.allowed) ? (app.regions.allowed as string[]) : [];
    regions = required.length > 0 ? required : allowed;
    if (allowed.some((each) => !required.includes(each)) && required.length > 0) {
      notes.push(
        `app.regions: only the required ones (${required.join(", ")}) are carried; an app runs in the regions it's given. Add ${allowed.filter((each) => !required.includes(each)).join(", ")} to regions to run there too`,
      );
    }
  }
  const containers = isRecord(app.containers)
    ? Object.fromEntries(
        Object.entries(app.containers).map(([name, raw]) => {
          const container = isRecord(raw) ? raw : {};
          const saved = isRecord(registries[name]) ? (registries[name] as Json) : {};
          return [name, migrateContainer(name, container, text(saved.registry), notes)];
        }),
      )
    : undefined;
  return compact({
    id: text(app.id) ?? text(link?.id),
    name: text(app.name),
    regions,
    scaling: isRecord(app.scaling) ? compact({ min: app.scaling.min, max: app.scaling.max }) : undefined,
    containers,
  });
};

const migrateContainer = (name: string, container: Json, savedRegistry: string | undefined, notes: string[]) => {
  const endpoints = Array.isArray(container.endpoints) ? (container.endpoints as Json[]) : [];
  const [only] = endpoints;
  const ports = Array.isArray(only?.ports) ? (only.ports as Json[]) : [];
  // One CDN endpoint with one port is what an app's container `port` is; anything more is the app's endpoints.
  const port = endpoints.length === 1 && only?.type === "cdn" && ports.length === 1 ? ports[0]?.container : undefined;
  if (endpoints.length > 0 && port === undefined) {
    notes.push(
      `app.containers.${name}.endpoints aren't carried, as only one CDN endpoint with one port is (port): an app keeps the ones it has; add more with \`bunny apps endpoints add\``,
    );
  }
  if (container.probes !== undefined) {
    notes.push(
      `app.containers.${name}.probes aren't carried: an app keeps the ones it has; change them with \`bunny apps containers update\``,
    );
  }
  if (container.volumes !== undefined) {
    notes.push(
      `app.containers.${name}.volumes aren't carried: an app keeps the ones it has; see \`bunny apps volumes\``,
    );
  }
  return compact({
    image: text(container.image),
    registry: text(container.registry) ?? savedRegistry,
    dockerfile: text(container.dockerfile),
    context: text(container.context),
    port: Number.isInteger(port) ? port : undefined,
    command: Array.isArray(container.command) ? container.command : undefined,
    env: isRecord(container.env) ? container.env : undefined,
  });
};

const hasComments = (source: string) => {
  let found = false;
  visit(source, { onComment: () => (found = true) });
  return found;
};
