import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { fetchSites } from "./api.ts";
import { productionUrl } from "./constants.ts";
import { coreClientFor, sites, step } from "./runtime.ts";

export const sitesListLeaf = toLeaf(
  sites.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List your sites.",
    examples: [
      ["$0 sites list", "List sites"],
      ["$0 sites list --output json", "JSON output"],
    ],
    prepare: (args) => coreClientFor(args),
    program: ({ coreClient }) =>
      step("Fetching sites...", () => fetchSites(coreClient)),
    render: (list, { output: format }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (list.length === 0) {
          yield* output.info("No sites found.");
          yield* output.dim("  Create one with `bunny sites create <name>`.");
          return;
        }
        yield* output.log(
          formatTable(
            ["Name", "URL", "Deploys", "Current"],
            list.map((s) => [
              s.state.name,
              productionUrl(s.state, s.systemHostname) ?? "-",
              String(s.state.deploys.length),
              s.state.current ?? "-",
            ]),
            format,
          ),
        );
      }),
    json: (list) =>
      list.map((s) => ({
        name: s.state.name,
        storageZoneId: s.state.storageZoneId,
        pullZoneId: s.state.pullZoneId,
        domain: s.state.domain ?? null,
        hostname: s.systemHostname ?? null,
        current: s.state.current ?? null,
        deploys: s.state.deploys.length,
      })),
    errors: {},
  }),
);
