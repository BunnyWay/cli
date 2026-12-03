import { NotLoggedIn } from "@bunny.net/effect-kit/api";
import { Effect, Redacted } from "effect";
import type { Argv, CommandModule } from "yargs";
import yargs from "yargs";
import { edgeLayer } from "@/core/effect/layer.ts";
import { logger } from "@/core/logger.ts";
import { widgetsNamespace, type ZoneAccess } from "./widgets.ts";

/**
 * A test-only entry point: the fixture family mounted on a parser with the
 * CLI's global options, and nothing else. Run it as
 * `bun packages/cli/src/core/effect/fixture/main.ts widgets <command>`.
 * It is never imported by `cli.ts`, so it is not in the binary.
 */
export const fixtureCli = (
  argv: ReadonlyArray<string>,
  commands: ReadonlyArray<CommandModule>,
  /** `false` lets a usage error reject `parseAsync` instead of exiting, for a test that runs in its own process. */
  exitOnUsageError = true,
): Argv => {
  let parser = yargs([...argv])
    .scriptName("fixture")
    .option("profile", { alias: "p", type: "string", default: "default" })
    .option("verbose", { alias: "v", type: "boolean", default: false })
    .option("output", {
      alias: "o",
      type: "string",
      choices: ["text", "json", "table", "csv", "markdown"] as const,
      default: "text",
    })
    .option("api-key", { type: "string" })
    .strict()
    .help();
  for (const command of commands) parser = parser.command(command);
  return exitOnUsageError
    ? parser.fail((message, error) => {
        logger.error(error?.message || message || "Invalid arguments.");
        process.exit(1);
      })
    : parser.fail(false);
};

/** The zone's credential and host, from the environment: not the account's key, and not its host. */
const zoneFromEnvironment: ZoneAccess = Effect.suspend(() => {
  const password = process.env.FIXTURE_ZONE_PASSWORD;
  const baseUrl = process.env.FIXTURE_ZONE_URL;
  return password && baseUrl
    ? Effect.succeed({ credential: Redacted.make(password), baseUrl })
    : Effect.fail(new NotLoggedIn());
});

if (import.meta.main) {
  await fixtureCli(process.argv.slice(2), [
    widgetsNamespace({ edge: edgeLayer, zoneAccess: zoneFromEnvironment }),
  ]).parseAsync();
}
