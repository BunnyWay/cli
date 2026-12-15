import { type Family, families, familyName } from "@/root/families.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { child, type Group, isGroup } from "@/root/tree.ts";

/** A word the shell may offer next, with what it does. */
export type Candidate = readonly [word: string, describe: string];

const flagsOf = (leaf: NativeLeaf): Candidate[] =>
  leaf
    .help("")
    .groups.filter((group) => !group.positional)
    .flatMap((group) => group.rows)
    .filter((row) => !row.hidden)
    .map((row) => {
      const long = row.names.find((name) => name.length > 1) ?? row.names[0];
      return [`--${long}`, row.describe] as const;
    });

const commandsOf = async (node: Group): Promise<Candidate[]> => {
  const rows = await Promise.all(
    Object.entries(node.commands).map(async ([key, entry]) => {
      if (isGroup(entry))
        return entry.hidden ? undefined : ([key, entry.describe] as const);
      const leaf = await entry();
      return leaf.hidden ? undefined : ([key, leaf.describe] as const);
    }),
  );
  return rows.filter((row) => row !== undefined);
};

const topLevel = (all: ReadonlyArray<Family>): Candidate[] =>
  all
    .filter((family) => !family.hidden)
    .map((family) => [familyName(family), family.describe] as const);

/** What may follow `words`, the complete words after `bunny`: a family, a subcommand, or a leaf's flags. */
export const completions = async (
  words: ReadonlyArray<string>,
  all: ReadonlyArray<Family> = families,
): Promise<Candidate[]> => {
  const rest = words.filter((word) => !word.startsWith("-"));
  const [name, ...path] = rest;
  if (name === undefined) return topLevel(all);
  const family = all.find((entry) => familyName(entry) === name);
  if (!family?.tree) return [];
  let node: Group | NativeLeaf = await family.tree();
  for (const word of path) {
    if (!("commands" in node)) break;
    const found = await child(node, word);
    if (!found) return [];
    const [, entry] = found;
    node = isGroup(entry) ? entry : await entry();
  }
  return "commands" in node ? commandsOf(node) : flagsOf(node);
};

/** One line per candidate, as each shell's script reads them. */
export const formatCandidates = (
  candidates: ReadonlyArray<Candidate>,
  shell: string,
): string =>
  candidates
    .map(([word, describe]) => {
      if (shell === "zsh") return `${word.replaceAll(":", "\\:")}:${describe}`;
      if (shell === "fish") return `${word}\t${describe}`;
      return word;
    })
    .join("\n");
