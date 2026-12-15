import { Effect } from "effect";
import { DOCS_BASE_URL } from "@/commands/docs.ts";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { storage } from "./commands.ts";

const URL = `${DOCS_BASE_URL}/storage`;

/** `bunny storage docs`: opens the storage documentation. */
export const storageDocsLeaf = toLeaf(
  storage.nativeFlow()({
    command: "docs",
    describe: "Open storage documentation in the browser.",
    examples: [["$0 storage docs", "Open storage documentation"]],
    run: () =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.info(`Opening ${URL}`);
        const browser = yield* Browser;
        yield* browser.open(URL);
        return { url: URL };
      }),
    json: (result) => result,
    errors: {},
  }),
);
