import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { dns } from "../effect.ts";
import { type EdgeScript, fetchDnsScript } from "./api.ts";
import {
  DEFAULT_ENTRY,
  DNS_SCRIPT_MANIFEST,
  type DnsScriptManifest,
  SCRIPT_TYPE_DNS,
} from "./constants.ts";
import { linkedScript, scriptChoice, someDnsScripts } from "./interactive.ts";

interface LinkArgs {
  readonly id?: number;
}

/** `bunny dns scripts link`: remember a DNS script for this directory; a linked entry file is kept. */
export const scriptsLinkLeaf = toLeaf(
  dns.nativeFlow<LinkArgs>()({
    command: "link [id]",
    describe: "Link the current directory to a Scriptable DNS script.",
    examples: [
      ["$0 dns scripts link", "Interactive selection"],
      ["$0 dns scripts link 12345", "Direct link by ID"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const existing = yield* linkedScript;
        let selected: EdgeScript;
        if (args.id != null) {
          selected = yield* Progress.step("Fetching DNS script...")(
            fetchDnsScript(args.id),
          );
        } else {
          const scripts = yield* someDnsScripts;
          const prompt = yield* Prompt;
          selected = yield* prompt.select({
            message: "DNS script to link:",
            choices: scripts.map((script) => ({
              title: scriptChoice(script),
              value: script,
            })),
          });
        }
        yield* Effect.sync(() =>
          saveManifest<DnsScriptManifest>(DNS_SCRIPT_MANIFEST, {
            ...existing,
            id: selected.Id,
            name: selected.Name ?? undefined,
            scriptType: SCRIPT_TYPE_DNS,
            entry: existing.entry ?? DEFAULT_ENTRY,
          }),
        );
        if (args.output !== "json") {
          const output = yield* Output;
          yield* output.success(`Linked to ${selected.Name} (${selected.Id}).`);
        }
        return { id: selected.Id, name: selected.Name };
      }),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  {
    positionals: {
      id: positional.number(
        "id",
        "DNS script ID (skips the interactive prompt)",
      ),
    },
  },
);
