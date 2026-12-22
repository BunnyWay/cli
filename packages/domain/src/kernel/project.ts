/**
 * The project's bunny.jsonc, as an action that sets a project up changes it
 * (`apps init`): one entry added to a section, through the `Workspace` port,
 * keeping the file's comments and formatting. Without a file, a new one is
 * started, as linking does. Pure text edits (jsonc-parser), so a dry run
 * plans the write like any other and a test reads back what it wrote.
 *
 * Linking an id (`link` on an action) stays the interface's; this is for
 * an entry's other keys, which only the action knows.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { CONFIG_FILE, CONFIG_VERSION } from "@bunny.net/ir";
import { Effect } from "effect";
import { applyEdits, modify, type ParseError, parse } from "jsonc-parser";
import { Workspace } from "./ports/index.ts";

export { CONFIG_FILE } from "@bunny.net/ir";

/** A name bunny.jsonc's `name` takes: lowercase letters, digits and '-'. */
export const projectSlug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 2 } } as const;

/** The file's entries in one section, read as JSONC; none when there's no file. */
export const sectionEntries = (section: string) =>
  Effect.gen(function* () {
    const text = yield* Workspace.use((workspace) => workspace.read(CONFIG_FILE));
    if (text === undefined) return undefined;
    const errors: ParseError[] = [];
    const data = parse(text, errors, { allowTrailingComma: true }) as Record<string, unknown> | undefined;
    if (errors.length > 0 || data === null || typeof data !== "object") {
      return yield* new CommandInputError({
        message: `${CONFIG_FILE} isn't valid JSONC`,
        hint: `Fix it, then run the command again (bunny deploy --dry-run says where it's wrong).`,
      });
    }
    const entries = data[section];
    return (entries !== null && typeof entries === "object" ? entries : {}) as Readonly<Record<string, unknown>>;
  });

/**
 * Add `section.key` to bunny.jsonc as `entry`, starting the file (named
 * `project`) when there's none. An entry already there is refused, never
 * replaced: it's the project's, and may be deployed.
 */
export const declareEntry = (section: string, key: string, entry: Readonly<Record<string, unknown>>, project: string) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const existing = yield* sectionEntries(section);
    if (existing?.[key] !== undefined) {
      return yield* new CommandInputError({
        message: `${CONFIG_FILE} already has ${section}.${key}`,
        hint: "Pick another name, or remove that entry first.",
      });
    }
    const before =
      (yield* workspace.read(CONFIG_FILE)) ??
      `${JSON.stringify({ version: CONFIG_VERSION, name: projectSlug(project) }, null, 2)}\n`;
    const text = applyEdits(before, modify(before, [section, key], entry, FORMAT));
    yield* workspace.write(CONFIG_FILE, text.endsWith("\n") ? text : `${text}\n`);
    return CONFIG_FILE;
  });
