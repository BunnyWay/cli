import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { pz } from "./commands.ts";
import { PULL_ZONE_MANIFEST } from "./constants.ts";

/** `bunny pz unlink`: forgets the directory's pull zone. */
export const pzUnlinkLeaf = toLeaf(
  pz.native()({
    command: "unlink",
    describe: "Unlink the current directory from its pull zone.",
    examples: [["$0 pz unlink", "Unlink the current pull zone"]],
    prepare: () => Effect.succeed(undefined),
    program: () => Effect.sync(() => removeManifest(PULL_ZONE_MANIFEST)),
    render: () =>
      Effect.flatMap(Output, (output) => output.success("Pull zone unlinked.")),
    json: () => ({ unlinked: true }),
    jsonStyle: "compact",
    errors: {},
  }),
);
