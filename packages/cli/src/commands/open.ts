import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Browser } from "@/core/effect/browser.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

const DASHBOARD_URL =
  process.env.BUNNYNET_DASHBOARD_URL ?? "https://dash.bunny.net";

/** `bunny open`: open the bunny.net dashboard in the default browser, or print its URL. */
export const openLeaf = toLeaf(
  authCommands.nativeFlow<{ print?: boolean }>()({
    command: "open",
    describe: "Open the bunny.net dashboard in the browser.",
    examples: [
      ["$0 open", "Open the bunny.net dashboard"],
      ["$0 open --print", "Print the dashboard URL instead of opening it"],
    ],
    run: ({ print, output: format }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (print) {
          if (format !== "json") yield* output.log(DASHBOARD_URL);
          return { url: DASHBOARD_URL };
        }
        yield* output.info(`Opening ${DASHBOARD_URL}`);
        yield* (yield* Browser).open(DASHBOARD_URL);
        return { url: DASHBOARD_URL };
      }),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      print: flag.boolean(
        "print",
        "Print the URL instead of opening it in the browser",
      ),
    },
  },
);
