import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { saveSiteLink, selectSite, sitePositional } from "./interactive.ts";
import { coreClientFor, sites } from "./runtime.ts";

export const sitesLinkLeaf = toLeaf(
  sites.nativeFlow<{ site?: string }>()({
    command: "link [site]",
    describe: "Link the current directory to a site.",
    examples: [
      ["$0 sites link", "Interactive selection"],
      ["$0 sites link my-site", "Link by name or storage zone ID"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { coreClient } = yield* coreClientFor(args);
        // link always saves the manifest itself below, so the picker's offerLink is irrelevant here.
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          link: false,
          output: args.output,
        });
        saveSiteLink(site.state);
        if (args.output !== "json") {
          yield* (yield* Output).success(
            `Linked to ${site.state.name} (${site.state.storageZoneId}).`,
          );
        }
        return { id: site.state.storageZoneId, name: site.state.name };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      site: {
        ...sitePositional,
        describe: "Site name or storage zone ID",
      },
    },
  },
);
