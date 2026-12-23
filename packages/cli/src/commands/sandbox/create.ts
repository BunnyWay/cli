import {
  RegionLookupError,
  Sandbox,
  type SandboxAuth,
  SandboxError,
} from "@bunny.net/sandbox";
import { resolveConfig, setSandbox } from "@/config/index.ts";
import { defineCommand } from "@/core/define-command.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { isInteractive, prompts, spinner } from "@/core/ui.ts";
import { collectEnv, type EnvOptionArgs, withEnvOptions } from "./env-args.ts";
import { sandboxAuth } from "./resolve.ts";

interface CreateArgs extends EnvOptionArgs {
  name?: string;
  region?: string;
}

export const sandboxCreateCommand = defineCommand<CreateArgs>({
  command: "create [name]",
  describe: "Create and start a new sandbox.",
  examples: [
    ["$0 sandbox create", "Interactive: prompts for a sandbox name"],
    ["$0 sandbox create my-sandbox", "Create a sandbox named my-sandbox"],
    [
      "$0 sandbox create my-sandbox --region NY",
      "Create a sandbox in New York",
    ],
    [
      "$0 sandbox create my-sandbox -e NODE_ENV=production --env-file .env",
      "Bake environment variables into the sandbox",
    ],
  ],

  builder: (yargs) =>
    withEnvOptions(
      yargs
        .positional("name", {
          type: "string",
          describe: "Name for the sandbox",
        })
        .option("region", {
          type: "string",
          describe:
            "Region ID to deploy the sandbox in (e.g. AMS, NY, LA). Defaults to the nearest region with capacity",
        }),
    ),

  handler: async ({
    profile,
    verbose,
    apiKey,
    name,
    region,
    env,
    envFile,
    output,
  }) => {
    const config = resolveConfig(profile, apiKey, verbose);
    const envVars = await collectEnv(env, envFile);

    // JSON output stays non-interactive; the name must come from the positional.
    const interactive = output !== "json";

    let sandboxName = name;
    if (!sandboxName && interactive) {
      const { value } = await prompts({
        type: "text",
        name: "value",
        message: "Sandbox name:",
      });
      sandboxName = value;
    }
    if (!sandboxName) throw new UserError("A sandbox name is required.");

    const auth = sandboxAuth(config, verbose);
    const sandboxRegion = region ?? (await pickRegion(auth, output));

    const spin = spinner("Creating sandbox...");
    spin.start();

    let sandbox: Sandbox;
    try {
      sandbox = await Sandbox.create({
        ...auth,
        name: sandboxName,
        region: sandboxRegion,
        env: envVars,
      });
    } catch (err) {
      spin.stop();
      if (err instanceof SandboxError) throw new UserError(err.message);
      throw err;
    }

    spin.stop();

    const handle = sandbox.toHandle();
    sandbox.disconnect();
    setSandbox(sandboxName, {
      app_id: handle.appId,
      agent_token: handle.agentToken,
      ssh_host: handle.sshHost,
    });

    if (output === "json") {
      logger.log(
        JSON.stringify(
          {
            name: sandboxName,
            appId: handle.appId,
            region: sandboxRegion,
            sshHost: handle.sshHost,
          },
          null,
          2,
        ),
      );
      return;
    }

    logger.log(`Sandbox "${sandboxName}" is ready.`);
    logger.log(`  App ID: ${handle.appId}`);
    logger.log(`  Region: ${sandboxRegion}`);
    logger.log(`  SSH:    ${handle.sshHost}`);
    logger.log(
      `\nRun commands with: bunny sandbox exec ${sandboxName} <command>`,
    );
  },
});

/**
 * The nearest region with capacity. When that cannot be determined, ask for
 * one in an interactive terminal; otherwise fail with a hint to pass --region.
 */
export async function pickRegion(
  auth: SandboxAuth,
  output?: string,
): Promise<string> {
  const spin = spinner("Finding the nearest region...");
  spin.start();
  try {
    return await Sandbox.nearestRegion(auth);
  } catch (err) {
    if (!(err instanceof RegionLookupError)) throw err;
    spin.stop();
    if (!isInteractive(output)) {
      throw new UserError(
        err.message,
        "Pass a region with --region, e.g. --region AMS.",
      );
    }
    logger.warn(err.message);
    const { value } = await prompts({
      type: "text",
      name: "value",
      message: "Region ID (e.g. AMS, NY, LA):",
    });
    const picked = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!picked) throw new UserError("A region is required.");
    return picked;
  } finally {
    spin.stop();
  }
}
