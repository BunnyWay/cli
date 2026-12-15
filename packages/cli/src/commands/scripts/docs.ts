import { Effect } from "effect";
import { DOCS_BASE_URL } from "@/commands/docs.ts";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { scripts } from "./define.ts";

const COMMAND = "docs";
const DESCRIPTION = "Open Edge Scripts documentation in the browser.";
const URL = `${DOCS_BASE_URL}/scripting`;

/**
 * Open the Edge Scripts documentation in the default browser. It needs no
 * login. Under `--output json` the browser is opened all the same, and the
 * document names the page.
 *
 * @example
 * ```bash
 * bunny scripts docs
 * ```
 */
export const scriptsDocsLeaf = toLeaf(
  scripts.nativeFlow()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [["$0 scripts docs", "Open Edge Scripts documentation"]],

    run: () =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.info(`Opening ${URL}`);
        yield* Effect.flatMap(Browser, (browser) => browser.open(URL));
        return { url: URL };
      }),

    json: (opened) => opened,
    errors: {},
  }),
);
