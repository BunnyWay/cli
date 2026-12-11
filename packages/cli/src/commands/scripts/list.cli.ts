import { scriptsList } from "@/commands/scripts/list.ts";
import { type NativeLeaf, nativeLeaf } from "@/root/native.ts";

/** `bunny scripts list` parsed by `@effect/cli`: it takes no flag of its own. */
export const scriptsListLeaf: NativeLeaf = nativeLeaf(
  { ...scriptsList, positionals: {}, flags: {} },
  (_, globals) => scriptsList.run(globals),
);
