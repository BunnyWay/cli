import { resolveLibraryRef } from "@/commands/stream/library/library-ref.ts";
import {
  emitSecurityResult,
  forceOption,
  libraryPositional,
} from "@/commands/stream/library/security/shared.ts";
import { DONE, defineToolCommand } from "@/core/define-tool-command.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import {
  confirm,
  isInteractive,
  prompts,
  requireConfirmable,
  withSpinner,
} from "@/core/ui.ts";
import {
  type SecurityChanges,
  type SecuritySettings,
  streamSecurityGet,
  streamSecurityUpdate,
} from "@/tools/stream/index.ts";

type TokenKind = "embedToken" | "cdnToken" | "tokenIp";

interface TokenToggleArgs {
  library?: string;
  embed?: boolean;
  cdn?: boolean;
  bindIp?: boolean;
  force?: boolean;
}

const LABELS: Record<TokenKind, string> = {
  embedToken: "embed view tokens",
  cdnToken: "CDN tokens",
  tokenIp: "IP binding for CDN tokens",
};

const EFFECTS: Record<"on" | "off", Record<TokenKind, string>> = {
  on: {
    embedToken: "embeds without a signed token stop playing",
    cdnToken:
      "CDN URLs (playlists, MP4s, thumbnails) without a signed token stop working",
    tokenIp: "signed CDN URLs only work from the IP they were signed for",
  },
  off: {
    embedToken: "anyone with the embed URL can play the videos",
    cdnToken: "anyone with a CDN URL can fetch the files",
    tokenIp: "signed CDN URLs work from any IP",
  },
};

function selected(args: TokenToggleArgs): TokenKind[] {
  const kinds: TokenKind[] = [];
  if (args.embed) kinds.push("embedToken");
  if (args.cdn) kinds.push("cdnToken");
  if (args.bindIp) kinds.push("tokenIp");
  return kinds;
}

async function pickKinds(enable: boolean): Promise<TokenKind[]> {
  const { kinds } = await prompts({
    type: "multiselect",
    name: "kinds",
    message: `Token authentication to turn ${enable ? "on" : "off"} (space to toggle):`,
    choices: (Object.keys(LABELS) as TokenKind[]).map((kind) => ({
      title: LABELS[kind],
      value: kind,
    })),
    min: 1,
  });
  if (!kinds?.length) throw new UserError("Nothing selected.");
  return kinds;
}

function current(security: SecuritySettings, kind: TokenKind): boolean {
  return security[kind] ?? false;
}

export function tokenToggleCommand(enable: boolean) {
  const verb = enable ? "enable" : "disable";
  const state = enable ? "on" : "off";
  // What prepare resolved, for the success line; one command runs per process.
  let applied: { kinds: TokenKind[]; name: string } = { kinds: [], name: "" };
  return defineToolCommand({
    tool: streamSecurityUpdate,
    command: `${verb} [library]`,
    describe: `Turn ${state} token authentication for a video library's embeds or CDN URLs.`,
    progress: "Updating token authentication...",
    examples: enable
      ? [
          [
            "$0 stream libraries security tokens enable my-library --embed",
            "Require signed embed URLs",
          ],
          [
            "$0 stream libraries security tokens enable my-library --cdn --bind-ip",
            "Require signed CDN URLs, bound to the viewer's IP",
          ],
        ]
      : [
          [
            "$0 stream libraries security tokens disable my-library --embed",
            "Stop requiring signed embed URLs",
          ],
          [
            "$0 stream libraries security tokens disable my-library --bind-ip",
            "Keep CDN tokens but stop binding them to an IP",
          ],
        ],

    builder: (yargs) =>
      forceOption(
        libraryPositional(yargs)
          .option("embed", {
            type: "boolean",
            describe: "Embed view tokens (player embed URLs)",
          })
          .option("cdn", {
            type: "boolean",
            describe: "CDN tokens (playlist, MP4 and thumbnail URLs)",
          })
          .option("bind-ip", {
            type: "boolean",
            describe: "Bind CDN tokens to the viewer's IP",
          }),
      ),

    prepare: async (args, ctx) => {
      const { library, output, force } = args;
      let kinds = selected(args);
      if (kinds.length === 0 && !isInteractive(output)) {
        throw new UserError(
          `Choose what to turn ${state}.`,
          "Pass --embed, --cdn and/or --bind-ip.",
        );
      }
      const lib = await resolveLibraryRef(ctx, library, { output, force });
      if (kinds.length === 0) kinds = await pickKinds(enable);

      const security = await withSpinner("Fetching security settings...", () =>
        streamSecurityGet.invoke(ctx, { library: lib.id }),
      );
      const pending = kinds.filter(
        (kind) => current(security, kind) !== enable,
      );
      if (pending.length === 0) {
        const result = {
          library: lib.id,
          complete: true,
          changes: kinds.map((kind) => ({
            change: `${LABELS[kind]} ${state}`,
            status: "skipped" as const,
          })),
        };
        emitSecurityResult(result, output);
        return DONE;
      }

      if (
        enable &&
        pending.includes("tokenIp") &&
        !security.cdnToken &&
        !pending.includes("cdnToken") &&
        output !== "json"
      )
        logger.dim("IP binding only applies once CDN tokens are on (--cdn).");
      const settings: SecurityChanges = {};
      for (const kind of pending) settings[kind] = enable;
      applied = { kinds: pending, name: lib.name };
      const gated = pending.filter((kind) => kind !== "tokenIp");
      if (gated.length === 0) return { input: { library: lib.id, settings } };

      requireConfirmable(output, {
        force,
        message: `Turning ${state} ${gated.map((k) => LABELS[k]).join(" and ")} needs confirmation.`,
        hint: `Pass --force to turn ${state} without a prompt.`,
      });
      const effects = pending.map((kind) => EFFECTS[state][kind]).join("; ");
      return {
        input: { library: lib.id, settings },
        confirm: () =>
          confirm(
            `Turn ${state} ${pending.map((k) => LABELS[k]).join(" and ")} for ${lib.name}? After this, ${effects}.`,
            { force },
          ),
      };
    },

    emit: (result, { output }) => {
      if (output === "json" || !result.complete) {
        emitSecurityResult(result, output);
        return true;
      }
      const labels = applied.kinds.map((k) => LABELS[k]).join(" and ");
      logger.success(`Turned ${state} ${labels} for ${applied.name}.`);
      if (!enable) return true;
      if (applied.kinds.includes("embedToken"))
        logger.dim("Sign embed URLs with `bunny stream videos embed <video>`.");
      if (applied.kinds.includes("cdnToken"))
        logger.dim(
          "Sign CDN URLs with the token key from `bunny stream libraries security show --show-secret`.",
        );
      return true;
    },

    render: () => {},
  });
}
