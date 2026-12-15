import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { storage } from "./commands.ts";
import { resolveZone, writeStorageManifest } from "./zones.ts";

interface LinkArgs {
  zone?: string;
}

/** `bunny storage link [zone]`: always re-picks, since linking is how the manifest changes. */
export const storageLinkLeaf = toLeaf(
  storage.native<LinkArgs>()({
    command: "link [zone]",
    describe: "Link the current directory to a storage zone.",
    examples: [
      ["$0 storage link", "Interactive selection"],
      ["$0 storage link my-zone", "Direct link by name or ID"],
    ],
    prepare: (args) =>
      resolveZone(args.zone, { output: args.output, ignoreManifest: true }),
    program: (zone) => Effect.as(writeStorageManifest(zone), zone),
    render: (zone) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Linked to ${zone.Name} (${zone.Id}).`),
      ),
    json: (zone) => ({ id: zone.Id, name: zone.Name }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: { zone: positional.string("zone", "Storage zone name or ID") },
  },
);
