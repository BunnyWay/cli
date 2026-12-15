import { Effect } from "effect";
import {
  canPrompt,
  orRefuse,
  refuse,
  stream,
} from "@/commands/stream/effect.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import type { ToolContext } from "@/tools/index.ts";
import {
  type ReferrerChanges,
  type SecurityChanges,
  type SecurityUpdateResult,
  streamSecurityGet,
  streamSecurityUpdate,
} from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";

interface SecurityUpdateArgs {
  library?: string;
  directPlay?: boolean;
  blockDirectAccess?: boolean;
  embedToken?: boolean;
  cdnToken?: boolean;
  tokenIp?: boolean;
  drmBasic?: boolean;
  allowReferrer?: ReadonlyArray<string>;
  removeAllowedReferrer?: ReadonlyArray<string>;
  blockReferrer?: ReadonlyArray<string>;
  removeBlockedReferrer?: ReadonlyArray<string>;
}

const FLAG_HINT =
  "Pass at least one of --direct-play, --block-direct-access, --embed-token, --cdn-token, --token-ip, --drm-basic (or their --no- forms), --allow-referrer, --remove-allowed-referrer, --block-referrer, --remove-blocked-referrer.";

export function securityChangesFromFlags(args: SecurityUpdateArgs): {
  settings: SecurityChanges;
  referrers: ReferrerChanges;
} {
  const settings: SecurityChanges = {};
  for (const key of [
    "directPlay",
    "blockDirectAccess",
    "embedToken",
    "cdnToken",
    "tokenIp",
    "drmBasic",
  ] as const) {
    if (args[key] !== undefined) settings[key] = args[key];
  }
  const split = (values?: ReadonlyArray<string>) =>
    values
      ?.flatMap((v) => v.split(","))
      .map((v) => v.trim())
      .filter(Boolean);
  const referrers: ReferrerChanges = {};
  const allow = split(args.allowReferrer);
  const removeAllowed = split(args.removeAllowedReferrer);
  const block = split(args.blockReferrer);
  const removeBlocked = split(args.removeBlockedReferrer);
  if (allow?.length) referrers.allow = allow;
  if (removeAllowed?.length) referrers.removeAllowed = removeAllowed;
  if (block?.length) referrers.block = block;
  if (removeBlocked?.length) referrers.removeBlocked = removeBlocked;
  return { settings, referrers };
}

/** Prefilled toggles for the on/off settings; unchanged answers are dropped. */
const promptSecurityChanges = (ctx: ToolContext, library: number) =>
  Effect.gen(function* () {
    const current = yield* runTool(
      "Fetching security settings...",
      streamSecurityGet,
      ctx,
      { library },
    );
    const prompt = yield* Prompt;
    const toggle = (message: string, initial: boolean) =>
      prompt.confirm({ message, initial }).pipe(orRefuse("Update cancelled."));
    const answers = {
      directPlay: yield* toggle("Direct play?", current.directPlay),
      blockDirectAccess: yield* toggle(
        "Block direct url file access?",
        current.blockDirectAccess,
      ),
      embedToken: yield* toggle(
        "Embed view token authentication?",
        current.embedToken,
      ),
      cdnToken: yield* toggle(
        "CDN token authentication?",
        current.cdnToken ?? false,
      ),
    };
    const changes: SecurityChanges = {};
    for (const key of [
      "directPlay",
      "blockDirectAccess",
      "embedToken",
      "cdnToken",
    ] as const) {
      const before = current[key] ?? false;
      if (answers[key] !== before) changes[key] = answers[key];
    }
    return changes;
  });

const reportResult = (result: SecurityUpdateResult) =>
  Effect.gen(function* () {
    const out = yield* Output;
    for (const change of result.changes) {
      if (change.status === "applied")
        yield* out.success(`Applied: ${change.change}.`);
      else if (change.status === "skipped")
        yield* out.dim(`Skipped (already in place): ${change.change}.`);
      else if (change.status === "failed")
        yield* out.error(
          `Failed: ${change.change} (${change.error ?? "unknown error"}).`,
        );
      else yield* out.warn(`Not attempted: ${change.change}.`);
    }
  });

export const streamLibrarySecurityUpdateCommand =
  stream.nativeFlow<SecurityUpdateArgs>()({
    command: "update [library]",
    describe:
      "Update a video library's security settings and allowed/blocked domains.",
    examples: [
      [
        "$0 stream libraries security update my-library --embed-token --block-direct-access --allow-referrer example.com",
        "Require embed tokens and lock embeds to one domain",
      ],
      [
        "$0 stream libraries security update my-library --drm-basic",
        "Turn on MediaCage Basic DRM",
      ],
      ["$0 stream libraries security update my-library", "Edit interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { library, output } = args;
        const fromFlags = securityChangesFromFlags(args);
        const hasFlags =
          Object.keys(fromFlags.settings).length > 0 ||
          Object.keys(fromFlags.referrers).length > 0;
        if (!hasFlags && !(yield* canPrompt(output))) {
          return yield* refuse("No changes requested.", FLAG_HINT);
        }

        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, library, {
          output,
          offerLink: true,
        });

        const input = hasFlags
          ? fromFlags
          : {
              settings: yield* promptSecurityChanges(ctx, lib.id),
              referrers: {},
            };
        const out = yield* Output;
        if (Object.keys(input.settings).length === 0 && !hasFlags) {
          yield* out.log("No changes requested.");
          return null;
        }

        const result = yield* runTool(
          "Updating security settings...",
          streamSecurityUpdate,
          ctx,
          { library: lib.id, ...input },
        );

        if (output === "json" && !result.complete)
          yield* out.log(JSON.stringify(result, null, 2));
        if (output !== "json") yield* reportResult(result);

        if (!result.complete) {
          return yield* refuse(
            `Some security changes for ${lib.name} did not land.`,
            "Fix the failed change and re-run the same command; changes already in place are skipped.",
          );
        }
        return result;
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibrarySecurityUpdateLeaf = toLeaf(
  streamLibrarySecurityUpdateCommand,
  {
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
    flags: {
      directPlay: flag.boolean(
        "direct-play",
        "Allow playback from the direct video URL",
      ),
      allowReferrer: list.flag(
        "allow-referrer",
        "Add an allowed domain (repeatable; wildcards like *.example.com)",
      ),
      removeAllowedReferrer: list.flag(
        "remove-allowed-referrer",
        "Remove an allowed domain (repeatable)",
      ),
      blockReferrer: list.flag(
        "block-referrer",
        "Add a blocked domain (repeatable)",
      ),
      removeBlockedReferrer: list.flag(
        "remove-blocked-referrer",
        "Remove a blocked domain (repeatable)",
      ),
      blockDirectAccess: flag.boolean(
        "block-direct-access",
        "Block requests with no Referer header",
      ),
      embedToken: flag.boolean(
        "embed-token",
        "Require embed view token authentication",
      ),
      cdnToken: flag.boolean("cdn-token", "Require CDN token authentication"),
      tokenIp: flag.boolean("token-ip", "Bind CDN tokens to the viewer's IP"),
      drmBasic: flag.boolean(
        "drm-basic",
        "MediaCage Basic DRM on/off (Enterprise DRM libraries are refused)",
      ),
    },
  },
);
