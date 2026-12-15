import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Browser } from "@/core/effect/browser.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import {
  fetchPullZoneHostnames,
  type Hostname,
  hostnameUrl,
  liveHostnames,
} from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import type { RemoteSiteState } from "./constants.ts";
import {
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "./interactive.ts";
import { coreClientFor, refuse, sites } from "./runtime.ts";

interface OpenArgs extends SiteSelectorArgs {
  print?: boolean;
}

/** The URL to open: the recorded custom domain when it's live, else the system host. */
export function siteLiveUrl(
  state: RemoteSiteState,
  hostnames: Hostname[],
): string | undefined {
  if (state.domain) {
    const custom = hostnames.find(
      (h) => (h.Value ?? "").toLowerCase() === state.domain?.toLowerCase(),
    );
    if (custom?.Value) {
      return hostnameUrl(custom.Value, {
        hasCertificate: custom.HasCertificate,
        forceSSL: custom.ForceSSL,
      });
    }
  }
  return liveHostnames(hostnames).primary;
}

export const sitesOpenLeaf = toLeaf(
  sites.nativeFlow<OpenArgs>()({
    command: "open [site]",
    describe: "Open a site's live URL in the browser.",
    examples: [
      ["$0 sites open", "Open the linked site"],
      ["$0 sites open my-site", "Open a specific site"],
      ["$0 sites open --print", "Print the URL instead of opening it"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { coreClient } = yield* coreClientFor(args);
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          output: args.output,
        });
        const { state } = site;

        // siteLiveUrl only honors a recorded domain the zone still serves, so a stale record can't win over the system host.
        const hostnames = yield* fromLegacy(() =>
          fetchPullZoneHostnames(coreClient, state.pullZoneId),
        );
        const url = siteLiveUrl(state, hostnames);
        if (!url) {
          return yield* refuse(
            `Site "${state.name}" has no reachable hostname yet.`,
            "Add a domain with `bunny sites domains add`, or deploy first.",
          );
        }
        if (args.output === "json") return { url };

        const output = yield* Output;
        if (args.print) {
          yield* output.log(url);
          return { url };
        }
        yield* output.info(`Opening ${url}`);
        yield* (yield* Browser).open(url);
        return { url };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: { site: sitePositional },
    flags: {
      print: flag.boolean(
        "print",
        "Print the URL instead of opening it in the browser",
      ),
    },
  },
);
