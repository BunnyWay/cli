import type { createComputeClient } from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/generated/compute.d.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import { confirm, prompts, spinner } from "@/core/ui.ts";
import { fetchScript, fetchScripts } from "./api.ts";
import { SCRIPT_MANIFEST } from "./constants.ts";
import type { ScriptSelectorArgs } from "./selector-flags.ts";

type ComputeClient = ReturnType<typeof createComputeClient>;
type EdgeScript = components["schemas"]["EdgeScriptModel"];

interface ResolveResult {
  script: EdgeScript;
  /** True only when chosen via the interactive picker, so linking is worth offering. */
  picked: boolean;
}

/**
 * Resolve an Edge Script from an explicit ID, the linked manifest, or an
 * interactive picker. The caller decides whether to offer linking afterwards
 * (see `maybeLinkScript`) so it can run once the command's own output is shown.
 *
 * In non-interactive output modes (`--output json`) the picker is skipped and
 * a UserError points the caller at `bunny scripts link`.
 */
async function resolveScriptInteractive(
  client: ComputeClient,
  id: number | undefined,
  opts: { output: OutputFormat },
): Promise<ResolveResult> {
  const linkedId = id ?? loadManifest(SCRIPT_MANIFEST).id;
  if (linkedId) {
    const spin = spinner("Fetching Edge Script...");
    spin.start();
    try {
      return { script: await fetchScript(client, linkedId), picked: false };
    } finally {
      spin.stop();
    }
  }

  if (opts.output === "json") {
    throw new UserError(
      "No script ID provided and no linked script found.",
      "Run `bunny scripts link` or pass an ID explicitly.",
    );
  }

  const spin = spinner("Fetching Edge Scripts...");
  spin.start();
  let scripts: EdgeScript[];
  try {
    scripts = await fetchScripts(client);
  } finally {
    spin.stop();
  }

  if (scripts.length === 0) {
    throw new UserError(
      "No Edge Scripts found in your account.",
      "Create one with `bunny scripts init`.",
    );
  }

  const { selected } = await prompts({
    type: "select",
    name: "selected",
    message: "Select a script:",
    choices: scripts.map((s) => ({ title: `${s.Name} (${s.Id})`, value: s })),
  });
  if (!selected) throw new UserError("A script is required.");

  // The list endpoint returns a trimmed model — re-fetch by ID for the full shape.
  return {
    script: await fetchScript(client, selected.Id as number),
    picked: true,
  };
}

/** Offer to link the directory to a picked script: `link` forces the choice, otherwise prompt. */
async function maybeLinkScript(
  script: EdgeScript,
  link: boolean | undefined,
): Promise<void> {
  const shouldLink =
    link !== undefined
      ? link
      : await confirm(`Link this directory to ${script.Name}?`, {
          optional: true,
        });
  if (!shouldLink) return;

  saveManifest(SCRIPT_MANIFEST, {
    id: script.Id,
    name: script.Name ?? undefined,
    scriptType: script.ScriptType,
  });
  logger.success(`Linked to ${script.Name} (${script.Id}).`);
}

// The flags moved to a file of their own, which the commands on Effect import; the commands still here keep this path.
export {
  type ScriptSelectorArgs,
  scriptIdOptionBuilder,
  scriptSelectorBuilder,
} from "./selector-flags.ts";

interface SelectedScript {
  script: EdgeScript;
  id: number;
  /**
   * Offer to link the directory to the script — but only when it was chosen
   * via the interactive picker. A no-op otherwise, so commands can always call
   * it at the end of the handler without branching on how the script was found.
   */
  offerLink: () => Promise<void>;
}

/**
 * Resolve the Edge Script a command should act on — from an explicit ID, the
 * linked manifest, or an interactive picker — and return a deferred `offerLink`
 * to run once the command's own output is shown.
 *
 * This is the entry point for `[id]`-style script commands; pair it with
 * {@link scriptSelectorBuilder} and {@link ScriptSelectorArgs}.
 */
export async function selectScript(
  client: ComputeClient,
  args: ScriptSelectorArgs & { output: OutputFormat },
): Promise<SelectedScript> {
  const { script, picked } = await resolveScriptInteractive(client, args.id, {
    output: args.output,
  });

  return {
    script,
    id: script.Id as number,
    offerLink: async () => {
      if (!picked) return;
      logger.log();
      await maybeLinkScript(script, args.link);
    },
  };
}
