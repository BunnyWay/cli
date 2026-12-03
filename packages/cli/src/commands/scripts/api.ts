import { logger } from "@/core/logger.ts";
import { confirm, openBrowser } from "@/core/ui.ts";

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
