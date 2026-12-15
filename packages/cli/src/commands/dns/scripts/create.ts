import { basename, resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { formatKeyValue } from "@/core/format.ts";
import { saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { dns, refuse } from "../effect.ts";
import { createDnsScript } from "./api.ts";
import {
  DNS_SCRIPT_MANIFEST,
  type DnsScriptManifest,
  SCRIPT_TYPE_DNS,
} from "./constants.ts";
import { linkedScript } from "./interactive.ts";

interface CreateArgs {
  readonly name?: string;
  readonly link?: boolean;
}

/** `bunny dns scripts create`: a DNS script on bunny.net, no files scaffolded; attached to a zone later. */
export const scriptsCreateLeaf = toLeaf(
  dns.nativeFlow<CreateArgs>()({
    command: "create [name]",
    describe: "Create a Scriptable DNS script on bunny.net.",
    examples: [
      ["$0 dns scripts create", "Create using current directory name"],
      ["$0 dns scripts create geo-router", "Create with an explicit name"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const prompt = yield* Prompt;

        const dirName = basename(resolve(process.cwd()));
        let name = args.name;
        if (!name && interactive) {
          name = yield* prompt.text({
            message: "Script name:",
            initial: dirName,
          });
        }
        name ||= dirName;
        if (!name) return yield* refuse("Script name is required.");
        const scriptName = name;

        const created = yield* Progress.step(
          `Creating DNS script "${scriptName}"...`,
        )(createDnsScript(scriptName));

        const manifest = yield* linkedScript;
        const shouldLink =
          args.link !== undefined
            ? args.link
            : interactive && manifest.id && manifest.id !== created.id
              ? yield* prompt.offer({
                  message: `Replace existing link to ${manifest.name ?? manifest.id}?`,
                })
              : true;
        if (shouldLink) {
          yield* Effect.sync(() =>
            saveManifest<DnsScriptManifest>(DNS_SCRIPT_MANIFEST, {
              ...manifest,
              id: created.id,
              name: created.name,
              scriptType: SCRIPT_TYPE_DNS,
            }),
          );
        }
        const result = {
          id: created.id,
          name: created.name,
          linked: shouldLink,
        };
        if (args.output === "json") return result;

        const output = yield* Output;
        yield* output.success(
          `Created DNS script "${created.name}" (${created.id}).`,
        );
        yield* output.log();
        yield* output.log(
          formatKeyValue(
            [
              { key: "ID", value: String(created.id) },
              { key: "Name", value: created.name },
            ],
            args.output,
          ),
        );
        if (shouldLink) {
          yield* output.log();
          yield* output.success(
            `Linked .bunny/${DNS_SCRIPT_MANIFEST} -> ${created.id}.`,
          );
        }
        yield* output.log();
        yield* output.dim("  Deploy:  bunny dns scripts deploy");
        yield* output.dim("  Attach:  bunny dns scripts attach");
        return result;
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string(
        "name",
        "Script name (defaults to current directory name)",
      ),
    },
    flags: {
      link: flag.boolean(
        "link",
        "Link this directory to the new script (default: true). Use --no-link to skip.",
      ),
    },
  },
);
