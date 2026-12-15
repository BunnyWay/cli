import { SLICES } from "@/generated/catalogue/index.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { generatedLeaf } from "./command.ts";

/** A generated leaf by family and path below it, loading only that family's slice. */
export const loadLeaf = async (
  family: string,
  leaf: string,
): Promise<NativeLeaf> => {
  const slice = SLICES[family];
  const meta =
    slice &&
    (await slice()).commands.find(
      (entry) => entry.path.slice(1).join(" ") === leaf,
    );
  if (!meta)
    throw new Error(`The catalogue has no "${family} ${leaf}". Regenerate it.`);
  return generatedLeaf(meta);
};
