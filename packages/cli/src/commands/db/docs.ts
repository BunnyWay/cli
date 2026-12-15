import { Effect } from "effect";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { db } from "./commands.ts";

const URL = "https://bunny.net/docs/database";

/** `bunny db docs`: open the database documentation in the browser. */
export const dbDocsLeaf = toLeaf(
  db.nativeFlow()({
    command: "docs",
    describe: "Open database documentation in the browser.",
    examples: [["$0 db docs", "Open database documentation"]],
    run: () =>
      Effect.gen(function* () {
        const out = yield* Output;
        yield* out.info(`Opening ${URL}`);
        const browser = yield* Browser;
        yield* browser.open(URL);
        return { url: URL };
      }),
    json: (opened) => opened,
    errors: {},
  }),
);
