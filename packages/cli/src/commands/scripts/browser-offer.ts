import { Effect } from "effect";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";

/**
 * Offers to open a new script's address in the browser; declined, or with
 * nobody to answer, it says how to publish instead. A hostname without a
 * scheme is opened over HTTPS.
 */
export const offerToOpen = (hostname: string) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const open = yield* Effect.flatMap(Prompt, (prompt) =>
      prompt.offer({ message: "Open script in browser?" }),
    );
    if (!open) {
      yield* output.dim(
        "  Make changes locally, then run `bunny scripts deploy <file>` to publish.",
      );
      return;
    }
    // Only an address that carries a scheme is opened as it is: a domain that merely starts with "http" is a host.
    const url = /^https?:\/\//i.test(hostname)
      ? hostname
      : `https://${hostname}`;
    yield* output.dim(`  Opening ${url}`);
    yield* Effect.flatMap(Browser, (browser) => browser.open(url));
  });
