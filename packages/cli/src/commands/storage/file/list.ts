import { createCoreClient } from "@bunny.net/openapi-client";
import {
  connectStorageZone,
  listFilesWithLimit,
  type StorageFile,
} from "@/commands/storage/files-api.ts";
import { resolveStorageZoneInteractive } from "@/commands/storage/interactive.ts";
import { resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { defineCommand } from "@/core/define-command.ts";
import { UserError } from "@/core/errors.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { logger } from "@/core/logger.ts";
import { spinner } from "@/core/ui.ts";

interface ListArgs {
  path?: string;
  zone?: string;
  maxResults?: number;
}

export const MAX_LIST_RESULTS = 500_000;

export function validateMaxResults(value: number | undefined): void {
  if (
    value !== undefined &&
    (typeof value !== "number" ||
      !Number.isInteger(value) ||
      value <= 0 ||
      value > MAX_LIST_RESULTS)
  ) {
    throw new UserError(
      `--max-results must be an integer between 1 and ${MAX_LIST_RESULTS.toLocaleString("en-US")}.`,
    );
  }
}

export const storageFileListCommand = defineCommand<ListArgs>({
  command: "list [path]",
  aliases: ["ls"],
  describe: "List files in a storage zone directory.",
  examples: [
    ["$0 storage files list", "List the linked zone's root"],
    ["$0 storage files list images/", "List files in a directory"],
    ["$0 storage files list --zone my-zone", "List another zone's root"],
  ],

  builder: (yargs) =>
    yargs
      .positional("path", {
        type: "string",
        describe: "Directory path within the zone (defaults to the root)",
      })
      .option("zone", {
        alias: "z",
        type: "string",
        describe: "Storage zone name or ID (defaults to the linked zone)",
      })
      .option("max-results", {
        type: "number",
        describe: "Maximum entries to return (1-500,000)",
      }),

  preRun: async ({ maxResults }) => validateMaxResults(maxResults),

  handler: async ({
    path,
    zone: ref,
    maxResults,
    profile,
    output,
    verbose,
    apiKey,
  }) => {
    const config = resolveConfig(profile, apiKey, verbose);
    const client = createCoreClient(clientOptions(config, verbose));

    const zone = await resolveStorageZoneInteractive(client, ref, {
      output,
      offerLink: true,
    });
    const connection = connectStorageZone(zone);

    const spin = spinner("Listing files...");
    spin.start();
    let files: StorageFile[];
    let truncated: boolean | null;
    try {
      ({ files, truncated } = await listFilesWithLimit(
        connection,
        path ?? "",
        maxResults,
      ));
    } finally {
      spin.stop();
    }

    if (output === "json") {
      logger.log(
        JSON.stringify(
          maxResults === undefined ? files : { files, truncated },
          null,
          2,
        ),
      );
      return;
    }

    if (maxResults !== undefined && truncated === null) {
      logger.warn(
        "The storage server did not apply --max-results; the listing is uncapped.",
      );
    }

    if (files.length === 0) {
      const where = path ? `"${path}"` : "the zone root";
      logger.info(
        `No files found at ${where}. The path may be empty or not exist.`,
      );
      return;
    }

    const sorted = files.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.objectName.localeCompare(b.objectName);
    });

    logger.log(
      formatTable(
        ["Name", "Type", "Size"],
        sorted.map((file) => [
          file.isDirectory ? `${file.objectName}/` : file.objectName,
          file.isDirectory ? "dir" : "file",
          file.isDirectory ? "-" : formatBytes(file.length),
        ]),
        output,
      ),
    );

    if (truncated) {
      logger.dim(
        `Showing the first ${files.length.toLocaleString("en-US")} entries; this directory contains more.`,
      );
    }
  },
});
