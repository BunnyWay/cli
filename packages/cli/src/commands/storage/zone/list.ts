import { createCoreClient } from "@bunny.net/openapi-client";
import {
  fetchStorageZones,
  type StorageZoneModel,
  toSafeStorageZone,
} from "@/commands/storage/api.ts";
import { ftpAccess } from "@/commands/storage/connection.ts";
import { zoneTierLabel } from "@/commands/storage/constants.ts";
import { isS3Enabled } from "@/commands/storage/s3.ts";
import { resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { defineCommand } from "@/core/define-command.ts";
import { formatBytes, formatTable } from "@/core/format.ts";
import { logger } from "@/core/logger.ts";
import { spinner } from "@/core/ui.ts";

interface ZoneListArgs {
  ftp?: boolean;
  sftp?: boolean;
}

export const storageZoneListCommand = defineCommand<ZoneListArgs>({
  command: "list",
  aliases: ["ls"],
  describe: "List all storage zones.",
  examples: [
    ["$0 storage zones list", "List all storage zones"],
    ["$0 storage zones list --output json", "JSON output"],
    ["$0 storage zones list --ftp", "Only zones with FTP access enabled"],
  ],

  builder: (yargs) =>
    yargs
      .option("ftp", {
        type: "boolean",
        describe: "Only zones with FTP access enabled (--no-ftp: disabled)",
      })
      .option("sftp", {
        type: "boolean",
        describe: "Only zones with SFTP access enabled (--no-sftp: disabled)",
      }),

  handler: async ({ ftp, sftp, profile, output, verbose, apiKey }) => {
    const config = resolveConfig(profile, apiKey, verbose);
    const client = createCoreClient(clientOptions(config, verbose));

    const spin = spinner("Fetching storage zones...");
    spin.start();
    let zones: StorageZoneModel[];
    try {
      zones = (await fetchStorageZones(client)).filter((zone) => {
        const access = ftpAccess(zone);
        return (
          (ftp === undefined || access.ftp === ftp) &&
          (sftp === undefined || access.sftp === sftp)
        );
      });
    } finally {
      spin.stop();
    }

    if (output === "json") {
      logger.log(JSON.stringify(zones.map(toSafeStorageZone), null, 2));
      return;
    }

    if (zones.length === 0) {
      logger.info("No storage zones found.");
      return;
    }

    logger.log(
      formatTable(
        ["ID", "Name", "Region", "Tier", "S3", "Files", "Used"],
        zones.map((z) => [
          String(z.Id ?? ""),
          z.Name ?? "",
          z.Region ?? "",
          zoneTierLabel(z),
          isS3Enabled(z) ? "Yes" : "No",
          String(z.FilesStored ?? 0),
          formatBytes(z.StorageUsed ?? 0),
        ]),
        output,
      ),
    );
  },
});
