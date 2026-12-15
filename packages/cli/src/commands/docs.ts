import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

export const DOCS_BASE_URL = "https://bunny.net/docs";

/** `bunny docs`: open bunny.net documentation in the default browser. */
export const docsLeaf = toLeaf(
  authCommands.nativeFlow()({
    command: "docs",
    describe: "Open bunny.net documentation in the browser.",
    examples: [["$0 docs", "Open bunny.net documentation"]],
    run: () =>
      Effect.gen(function* () {
        yield* (yield* Output).info(`Opening ${DOCS_BASE_URL}`);
        yield* (yield* Browser).open(DOCS_BASE_URL);
        return { url: DOCS_BASE_URL };
      }),
    json: (result) => result,
    errors: {},
  }),
);
