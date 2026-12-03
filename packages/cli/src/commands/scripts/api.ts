import type { createComputeClient } from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/generated/compute.d.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { confirm, openBrowser } from "@/core/ui.ts";

type ComputeClient = ReturnType<typeof createComputeClient>;
type EdgeScript = components["schemas"]["EdgeScriptModel"];

/** Fetch a single script by ID, throwing a UserError if it doesn't exist. */
export async function fetchScript(
  client: ComputeClient,
  id: number,
): Promise<EdgeScript> {
  const { data } = await client.GET("/compute/script/{id}", {
    params: { path: { id } },
  });
  if (!data) throw new UserError(`Edge Script ${id} not found.`);
  return data;
}

/** Prompt to open a script's hostname in the browser, with a deploy hint otherwise. */
export async function promptOpenInBrowser(hostname: string): Promise<void> {
  const shouldOpen = await confirm("Open script in browser?", {
    optional: true,
  });
  if (shouldOpen) {
    const url = hostname.startsWith("http") ? hostname : `https://${hostname}`;
    logger.dim(`  Opening ${url}`);
    openBrowser(url);
  } else {
    logger.dim(
      "  Make changes locally, then run `bunny scripts deploy <file>` to publish.",
    );
  }
}
