import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { dns } from "../effect.ts";
import { fetchDnsScripts } from "./api.ts";

/** `bunny dns scripts list`: the account's Scriptable DNS scripts. */
export const scriptsListLeaf = toLeaf(
  dns.nativeFlow()({
    command: "list",
    aliases: ["ls"],
    describe: "List Scriptable DNS scripts.",
    examples: [
      ["$0 dns scripts list", "List DNS scripts"],
      ["$0 dns scripts list --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const scripts = yield* Progress.step("Fetching DNS scripts...")(
          fetchDnsScripts,
        );
        if (args.output === "json") return scripts;
        const output = yield* Output;
        if (scripts.length === 0) {
          yield* output.info("No DNS scripts found.");
          return scripts;
        }
        yield* output.log(
          formatTable(
            ["ID", "Name"],
            scripts.map((script) => [
              String(script.Id ?? ""),
              script.Name ?? "",
            ]),
            args.output,
          ),
        );
        return scripts;
      }),
    json: (scripts) => scripts,
    errors: {},
  }),
);
