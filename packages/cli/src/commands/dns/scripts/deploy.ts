import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { manifestRoot } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { dns, refuse } from "../effect.ts";
import { publishScript, uploadCode } from "./api.ts";
import { DEFAULT_ENTRY, DNS_SCRIPT_MANIFEST } from "./constants.ts";
import { linkedScript, resolveDnsScriptId } from "./interactive.ts";

interface DeployArgs {
  readonly file?: string;
  readonly id?: number;
  readonly skipPublish?: boolean;
}

/** `bunny dns scripts deploy`: upload a DNS script's single source file as-is, and publish it unless asked not to. */
export const scriptsDeployLeaf = toLeaf(
  dns.nativeFlow<DeployArgs>()({
    command: "deploy [file] [id]",
    describe: "Upload DNS script code and publish it.",
    examples: [
      ["$0 dns scripts deploy", "Upload and publish the entry file"],
      ["$0 dns scripts deploy --skip-publish", "Stage without publishing"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const output = yield* Output;

        const manifest = yield* linkedScript;
        const defaultFile = manifest.entry ?? DEFAULT_ENTRY;
        let file = args.file;
        if (file === undefined && interactive) {
          const prompt = yield* Prompt;
          file = yield* prompt.text({
            message: "File to upload:",
            initial: defaultFile,
          });
        }
        const chosen = file || defaultFile;
        // The manifest entry is relative to the linked project root; an explicit path stays relative to the cwd.
        const absPath =
          chosen === defaultFile
            ? resolve(manifestRoot(DNS_SCRIPT_MANIFEST), chosen)
            : resolve(chosen);
        if (!existsSync(absPath)) {
          return yield* refuse(
            `File not found: ${chosen}`,
            "Pass a file path, or run from a directory created by `bunny dns scripts init`.",
          );
        }
        const code = yield* Effect.promise(() => Bun.file(absPath).text());

        const id = yield* resolveDnsScriptId(args.id, "deploy to", interactive);
        const text = args.output !== "json";
        yield* Progress.step("Uploading code...")(uploadCode(id, code));
        if (text) yield* output.success("Code uploaded.");

        const published = args.skipPublish !== true;
        if (published) {
          yield* Progress.step("Publishing...")(publishScript(id));
          if (text) yield* output.success("Deployment published.");
        } else if (text) {
          yield* output.log();
          yield* output.dim("  Publish later: bunny dns scripts deploy");
        }
        return { id, file: chosen, published };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      file: positional.string(
        "file",
        "Path to the script file (defaults to the entry file)",
      ),
      id: positional.number(
        "id",
        "DNS script ID (uses the linked script if omitted)",
      ),
    },
    flags: {
      skipPublish: flag.boolean(
        "skip-publish",
        "Upload code without publishing",
      ),
    },
  },
);
