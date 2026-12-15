import { Effect } from "effect";
import { fromLegacy, steered } from "@/commands/stream/effect.ts";
import { resolveConfig } from "@/config/index.ts";
import { toolContext } from "@/core/tool-context.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { extendToolContext, type ToolContext } from "@/tools/index.ts";

/** The tool context a command's globals name. */
export const toolContextFor = (
  args: Pick<GlobalArgs, "profile" | "apiKey" | "verbose">,
) =>
  Effect.map(
    fromLegacy(() => resolveConfig(args.profile, args.apiKey, args.verbose)),
    (config) => toolContext(config, { verbose: args.verbose }),
  );

/** One tool call under a spinner that the tool's progress messages steer. */
export const runTool = <I, R>(
  label: string,
  tool: { invoke(ctx: ToolContext, input: I): Promise<R> },
  ctx: ToolContext,
  input: I,
) =>
  steered(label, (relabel) =>
    tool.invoke(extendToolContext(ctx, { onProgress: relabel }), input),
  );
