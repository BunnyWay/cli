import { FAMILIES } from "@/generated/catalogue/index.ts";
import type { Family } from "@/root/families.ts";
import type { NativeLeaf } from "@/root/native.ts";
import type { FamilyIndex } from "./types.ts";

/** Each generated leaf of a family, its aliases included, loaded only when called. */
const nativeOf = (
  family: FamilyIndex,
): Record<string, () => Promise<NativeLeaf>> => {
  const entries: Record<string, () => Promise<NativeLeaf>> = {};
  for (const { leaf, aliases } of family.leaves) {
    const load = () =>
      import("./leaf.ts").then((m) => m.loadLeaf(family.name, leaf));
    const prefix = leaf.split(" ").slice(0, -1);
    entries[leaf] = load;
    for (const alias of aliases) entries[[...prefix, alias].join(" ")] = load;
  }
  return entries;
};

/** The hand-written families with the catalogue's leaves mounted in them, then each family the catalogue generates whole. */
export const withCatalogue = (
  handWritten: ReadonlyArray<Family>,
): ReadonlyArray<Family> => {
  const name = (family: Family) => family.command.split(" ")[0];
  const mounted = handWritten.map((family) => {
    const generated = FAMILIES.find(
      (entry) => !entry.generated && entry.name === name(family),
    );
    return generated
      ? { ...family, native: { ...nativeOf(generated), ...family.native } }
      : family;
  });
  const whole = FAMILIES.filter((entry) => entry.generated).map(
    (entry): Family => ({
      command: entry.name,
      describe: `${entry.description}.`,
      load: () => import("./yargs.ts").then((m) => m.catalogueNamespace(entry)),
      native: nativeOf(entry),
    }),
  );
  return [...mounted, ...whole];
};
