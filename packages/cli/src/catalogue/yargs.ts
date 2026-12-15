import type { CommandModule } from "yargs";
import { defineNamespace } from "@/core/define-namespace.ts";
import type { FamilyIndex } from "./types.ts";

// The root runs every generated leaf itself; yargs only lists them in a family's help and its completions.
const unreachable = () => {
  throw new Error("A generated command reached yargs; the root dispatches it.");
};

type Tree = Map<
  string,
  { summary?: string; aliases: ReadonlyArray<string>; children: Tree }
>;

const toModules = (tree: Tree): CommandModule[] =>
  [...tree].map(([name, node]) =>
    node.children.size === 0
      ? {
          command: name,
          aliases: [...node.aliases],
          describe: node.summary ?? name,
          handler: unreachable,
        }
      : defineNamespace(
          name,
          node.summary ?? `${name} commands`,
          toModules(node.children),
        ),
  );

/** A generated family as a yargs namespace of stubs, nested by the words of each leaf. */
export const catalogueNamespace = (family: FamilyIndex): CommandModule => {
  const tree: Tree = new Map();
  for (const { leaf, summary, aliases } of family.leaves) {
    let level = tree;
    const words = leaf.split(" ");
    words.forEach((word, index) => {
      const node = level.get(word) ?? { aliases: [], children: new Map() };
      const last = index === words.length - 1;
      level.set(word, last ? { ...node, summary, aliases } : node);
      level = (level.get(word) ?? node).children;
    });
  }
  return defineNamespace(family.name, family.description, toModules(tree));
};
