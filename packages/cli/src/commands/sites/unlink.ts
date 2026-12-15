import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { SITES_MANIFEST, type SiteManifest } from "./constants.ts";
import { sites } from "./runtime.ts";

export const sitesUnlinkLeaf = toLeaf(
  sites.nativeFlow()({
    command: "unlink",
    describe: "Unlink the current directory from its site.",
    examples: [["$0 sites unlink", "Remove the .bunny/site.json link"]],
    run: (args) =>
      Effect.gen(function* () {
        const manifest = loadManifest<SiteManifest>(SITES_MANIFEST);
        removeManifest(SITES_MANIFEST);
        if (args.output !== "json") {
          const output = yield* Output;
          if (manifest.id) {
            yield* output.success(
              `Unlinked from ${manifest.name ?? manifest.id}. The site itself was not touched.`,
            );
          } else {
            yield* output.info("This directory is not linked to a site.");
          }
        }
        return { unlinked: manifest.id ?? null };
      }),
    json: (result) => result,
    errors: {},
  }),
);
