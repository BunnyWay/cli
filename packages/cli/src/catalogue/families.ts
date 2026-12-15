import { FAMILIES } from "@/generated/catalogue/index.ts";
import type { Family } from "@/root/families.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { type Group, group, isGroup } from "@/root/tree.ts";
import type { FamilyIndex } from "./types.ts";

/** A family's generated leaves added to `base` by path, creating the groups between; a hand-written leaf of the same path wins. */
export const withLeaves = (family: FamilyIndex, base: Group): Group => {
  const insert = (
    node: Group,
    words: ReadonlyArray<string>,
    leaf: string,
  ): Group => {
    const [word = "", ...rest] = words;
    const existing = node.commands[word];
    if (rest.length === 0) {
      if (existing) return node;
      const load = (): Promise<NativeLeaf> =>
        import("./leaf.ts").then((m) => m.loadLeaf(family.name, leaf));
      return { ...node, commands: { ...node.commands, [word]: load } };
    }
    const inner =
      existing && isGroup(existing) ? existing : group(`${word} commands.`, {});
    if (existing && !isGroup(existing)) return node;
    return {
      ...node,
      commands: { ...node.commands, [word]: insert(inner, rest, leaf) },
    };
  };
  return family.leaves.reduce(
    (node, { leaf }) => insert(node, leaf.split(" "), leaf),
    base,
  );
};

/** A family still on yargs: its generated leaves by path, aliases included, for the root to run. */
const bridgedLeaves = (
  family: FamilyIndex,
): Record<string, () => Promise<NativeLeaf>> => {
  const entries: Record<string, () => Promise<NativeLeaf>> = {};
  for (const { leaf, aliases } of family.leaves) {
    const load = () =>
      import("./leaf.ts").then((m) => m.loadLeaf(family.name, leaf));
    entries[leaf] = load;
    for (const alias of aliases)
      entries[[...leaf.split(" ").slice(0, -1), alias].join(" ")] = load;
  }
  return entries;
};

/** The hand-written families with the catalogue's leaves mounted in them, then each family the catalogue generates whole. */
export const withCatalogue = (
  handWritten: ReadonlyArray<Family>,
): ReadonlyArray<Family> => {
  const name = (family: Family) => family.command.split(" ")[0];
  const mounted = handWritten.map((family): Family => {
    const generated = FAMILIES.find(
      (entry) => !entry.generated && entry.name === name(family),
    );
    const tree = family.tree;
    if (!generated) return family;
    if (!tree)
      return {
        ...family,
        native: { ...bridgedLeaves(generated), ...family.native },
      };
    return {
      ...family,
      tree: () =>
        tree().then((node) =>
          "commands" in node ? withLeaves(generated, node) : node,
        ),
    };
  });
  const whole = FAMILIES.filter((entry) => entry.generated).map(
    (entry): Family => ({
      command: entry.name,
      describe: `${entry.description}.`,
      tree: () =>
        Promise.resolve(withLeaves(entry, group(`${entry.description}.`, {}))),
    }),
  );
  return [...mounted, ...whole];
};
