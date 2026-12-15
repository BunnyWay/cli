import type { NativeLeaf } from "./native.ts";

/** A leaf, imported only when a run calls it or its group's help lists it. */
export type Loader = () => Promise<NativeLeaf>;

/** A namespace of commands: `bunny dns`, `bunny dns zone`. */
export interface Group {
  readonly describe: string;
  readonly hidden?: true;
  readonly aliases?: ReadonlyArray<string>;
  readonly commands: Readonly<Record<string, Loader | Group>>;
  /** Runs when the group is called with no subcommand, instead of printing its help. */
  readonly default?: Loader;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
}

export const isGroup = (node: Loader | Group): node is Group =>
  typeof node !== "function";

/** A group from its description and commands. */
export const group = (
  describe: string,
  commands: Group["commands"],
  extra: Omit<Group, "describe" | "commands"> = {},
): Group => ({ describe, commands, ...extra });

/** The child a word names: by key, by a group's alias, then by a leaf's alias, which loads the group's leaves. */
export const child = async (
  node: Group,
  word: string,
): Promise<[string, Loader | Group] | undefined> => {
  const direct = node.commands[word];
  if (direct) return [word, direct];
  for (const [key, entry] of Object.entries(node.commands)) {
    if (isGroup(entry) && entry.aliases?.includes(word)) return [key, entry];
  }
  for (const [key, entry] of Object.entries(node.commands)) {
    if (!isGroup(entry) && (await entry()).aliases?.includes(word))
      return [key, entry];
  }
  return undefined;
};

/** Each child's line in its group's help: `[command, describe]`, hidden ones left out. */
export const listing = async (
  node: Group,
): Promise<ReadonlyArray<readonly [string, string]>> => {
  const rows = await Promise.all(
    Object.entries(node.commands).map(async ([key, entry]) => {
      if (isGroup(entry)) {
        if (entry.hidden) return undefined;
        const aliases = entry.aliases?.length
          ? `  [aliases: ${entry.aliases.join(", ")}]`
          : "";
        return [key, `${entry.describe}${aliases}`] as const;
      }
      const leaf = await entry();
      if (leaf.hidden) return undefined;
      const aliases = leaf.aliases?.length
        ? `  [aliases: ${leaf.aliases.join(", ")}]`
        : "";
      return [leaf.command, `${leaf.describe}${aliases}`] as const;
    }),
  );
  return rows
    .filter((row) => row !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
};
