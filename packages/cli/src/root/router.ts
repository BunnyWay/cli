import type { Argv, CommandModule } from "yargs";
import yargs from "yargs";
import { groupHelpOptions, optionKeys } from "@/core/define-command.ts";
import { logger } from "@/core/logger.ts";
import { suggest } from "@/core/suggest.ts";
import { VERSION } from "@/core/version.ts";
import { type Family, families, familyName } from "./families.ts";

/** A family as yargs sees it: its name and description now, its module only once yargs walks into it. */
function shell(family: Family): CommandModule {
  return {
    command: family.command,
    describe: family.hidden ? (false as never) : family.describe,
    builder: async (y) => {
      const mod = await (family.load as NonNullable<Family["load"]>)();
      return typeof mod.builder === "function" ? mod.builder(y) : y;
    },
    handler: async (argv) => {
      const mod = await (family.load as NonNullable<Family["load"]>)();
      await mod.handler(argv);
    },
  };
}

const topLevelNames = families.map(familyName);
const bridged = families.filter((family) => family.load);

// Runtime accessors that @types/yargs leaves out.
interface ParserInternals {
  parsed?: { argv: Record<string, unknown> & { _: unknown[] } };
  getInternalMethods(): { getContext(): { commands: string[] } };
}

// yargs skips its own top-level recommendation when a `$0` default command exists, so cover commands and flags here.
function didYouMean(msg: string, parser: ParserInternals): string | undefined {
  const argv = parser.parsed?.argv;
  const unknown =
    msg.match(/^Unknown arguments?: (.+)$/)?.[1]?.split(", ") ?? [];
  if (!argv || unknown.length === 0) return undefined;
  const commandDepth = parser.getInternalMethods().getContext().commands.length;
  for (const token of unknown) {
    if (commandDepth === 0 && token === String(argv._[0] ?? "")) {
      const match = suggest(token, topLevelNames);
      if (match) return `Did you mean ${match}?`;
    }
    if (token in argv && token !== "_") {
      const match = suggest(token, optionKeys(parser as unknown as Argv));
      if (match) return `Did you mean --${match}?`;
    }
  }
  return undefined;
}

/** The yargs router for the families still parsed by yargs: help, completion and unknown commands included. */
export function legacyRouter(argv: ReadonlyArray<string>) {
  let instance = yargs([...argv])
    .scriptName("bunny")
    .version(`${VERSION} ${process.platform}-${process.arch}`)
    .usage("$0 <command> [options]")

    .option("profile", {
      alias: "p",
      type: "string",
      default: "default",
      describe: "Configuration profile to use",
      global: true,
    })
    .option("verbose", {
      alias: "v",
      type: "boolean",
      default: false,
      describe: "Enable verbose output",
      global: true,
    })
    .option("output", {
      alias: "o",
      type: "string",
      choices: ["text", "json", "table", "csv", "markdown"] as const,
      default: "text",
      describe: "Output format",
      global: true,
    })
    .option("api-key", {
      type: "string",
      describe: "API key (takes priority over profile and environment)",
      global: true,
    });

  for (const family of bridged) {
    instance = instance.command(shell(family));
  }

  return instance
    .command(
      "$0",
      false as never,
      // Grouping here reaches root help only; done on the root instance it would print ahead of every subcommand's own flags.
      (y) => {
        groupHelpOptions(y);
        return y;
      },
      // The root prints the landing page itself; this default command only groups the root help.
      () => {},
    )
    .completion("completion", "Generate shell completion script")
    .recommendCommands()
    .strict()
    .fail((msg, err) => {
      const parser = instance as unknown as ParserInternals;
      const path = parser.getInternalMethods().getContext().commands;
      let message = err?.message || msg || "Invalid arguments.";
      let suggestion = err ? undefined : didYouMean(message, parser);
      if (!err && message.startsWith("Did you mean ")) {
        // yargs' own recommendation replaces the message, so restate what was rejected.
        suggestion = message;
        const unknown = parser.parsed?.argv._[path.length];
        message = unknown ? `Unknown command: ${unknown}` : "Unknown command.";
      }
      const usage = `Run \`${["bunny", ...path, "--help"].join(" ")}\` for usage.`;
      if (parser.parsed?.argv.output === "json") {
        const hint = [suggestion, usage].filter(Boolean).join(" ");
        // Wait for the write to flush: exiting first can truncate piped JSON.
        process.stdout.write(
          `${JSON.stringify({ error: message, hint })}\n`,
          () => process.exit(1),
        );
        return;
      }
      logger.error(message);
      if (suggestion) logger.dim(suggestion);
      logger.dim(usage);
      process.exit(1);
    })
    .help()
    .wrap(Math.min(120, process.stdout.columns ?? 80));
}
