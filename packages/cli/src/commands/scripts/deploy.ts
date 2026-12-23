import {
  createComputeClient,
  createCoreClient,
} from "@bunny.net/openapi-client";
import { resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { defineCommand } from "@/core/define-command.ts";
import { logger } from "@/core/logger.ts";
import { spinner } from "@/core/ui.ts";
import { fetchScript, fetchScriptHostnames, logLiveHostnames } from "./api.ts";
import {
  loadScriptsProject,
  resolveDeployFile,
  resolveScriptId,
} from "./config.ts";
import { CONFIG_OPTION } from "./interactive.ts";

const COMMAND = "deploy [file] [id]";
const DESCRIPTION = "Deploy code to an Edge Script.";

const ARG_FILE = "file";
const ARG_FILE_DESCRIPTION =
  "Path to the built file to deploy (default: scripts.main of bunny.jsonc)";
const ARG_ID = "id";
const ARG_ID_DESCRIPTION =
  "Edge Script ID (default: scripts.id of bunny.jsonc, else the linked script)";
const ARG_SKIP_PUBLISH = "skip-publish";
const ARG_SKIP_PUBLISH_DESCRIPTION = "Upload code without publishing";

interface DeployArgs {
  [ARG_FILE]?: string;
  [ARG_ID]?: number;
  [ARG_SKIP_PUBLISH]?: boolean;
  config?: string;
}

/**
 * Deploy code to an Edge Script.
 *
 * Reads the specified file, else `scripts.main` of `bunny.jsonc`, and uploads
 * it as the script code. Publishes the deployment as a live release by
 * default. Use `--skip-publish` to upload code without publishing.
 *
 * @example
 * ```bash
 * # Deploy and publish
 * bunny scripts deploy dist/index.js
 *
 * # Deploy without publishing
 * bunny scripts deploy dist/index.js --skip-publish
 *
 * # Deploy to a specific script
 * bunny scripts deploy dist/index.js 12345
 *
 * # Deploy the script and the file bunny.jsonc names
 * bunny scripts deploy
 * ```
 */
export const scriptsDeployCommand = defineCommand<DeployArgs>({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts deploy dist/index.js", "Deploy and publish"],
    [
      "$0 scripts deploy dist/index.js --skip-publish",
      "Deploy without publishing",
    ],
    ["$0 scripts deploy dist/index.js 12345", "Deploy to a specific script"],
    ["$0 scripts deploy", "Deploy the script and the file bunny.jsonc names"],
  ],

  builder: (yargs) =>
    yargs
      .positional(ARG_FILE, {
        type: "string",
        describe: ARG_FILE_DESCRIPTION,
      })
      .positional(ARG_ID, {
        type: "number",
        describe: ARG_ID_DESCRIPTION,
      })
      .option(ARG_SKIP_PUBLISH, {
        type: "boolean",
        describe: ARG_SKIP_PUBLISH_DESCRIPTION,
      })
      .option("config", CONFIG_OPTION),

  handler: async ({
    [ARG_FILE]: file,
    [ARG_ID]: rawId,
    [ARG_SKIP_PUBLISH]: skipPublish,
    config: configFile,
    profile,
    output,
    verbose,
    apiKey,
  }) => {
    const id = resolveScriptId(rawId, configFile);
    // The file is read only when no file is typed: it names the one to deploy.
    const { absPath, file: deployed } = resolveDeployFile(
      file,
      file ? null : loadScriptsProject(configFile),
    );

    const code = await Bun.file(absPath).text();

    const config = resolveConfig(profile, apiKey, verbose);
    const options = clientOptions(config, verbose);
    const client = createComputeClient(options);

    const spin = spinner("Uploading code...");
    spin.start();

    await client.POST("/compute/script/{id}/code", {
      params: { path: { id } },
      body: { Code: code },
    });

    spin.stop();
    logger.success("Code uploaded.");

    const published = !skipPublish;

    if (published) {
      const pubSpin = spinner("Publishing...");
      pubSpin.start();

      await client.POST("/compute/script/{id}/publish", {
        params: { path: { id, uuid: null } },
        body: {},
      });

      pubSpin.stop();
      logger.success("Deployment published.");
    }

    if (output === "json") {
      logger.log(JSON.stringify({ id, file: deployed, published }, null, 2));
      return;
    }

    if (!published) return;

    const script = await fetchScript(client, id);
    const coreClient = createCoreClient(options);
    const hostnames = await fetchScriptHostnames(coreClient, script, verbose);
    logLiveHostnames(script, hostnames);
  },
});
