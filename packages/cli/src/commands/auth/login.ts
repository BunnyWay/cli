import { randomBytes } from "node:crypto";
import { Progress } from "@bunny.net/effect-kit";
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect, Redacted } from "effect";
import {
  authCommands,
  CANCELLED,
  cancelled,
  exitUnlessDone,
  refuse,
} from "@/commands/auth/shared.ts";
import { shellCompletionHint } from "@/commands/completion/hint.ts";
import { offerGlobalSkillInstall } from "@/commands/skills/offer.ts";
import { profileExists, resolveConfig, setProfile } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { clientOptions } from "@/core/client-options.ts";
import { Browser } from "@/core/effect/browser.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { detectHeadless } from "@/core/headless.ts";
import { logger } from "@/core/logger.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import mascotSvg from "./mascot.svg" with { type: "text" };

const DASHBOARD_URL =
  process.env.BUNNYNET_DASHBOARD_URL ?? "https://dash.bunny.net";
const AUTH_TIMEOUT_MS = 5 * 60 * 1000;

const KEY_HINT = `Create an API key in the bunny.net dashboard under Account Settings > API:\n  ${DASHBOARD_URL}`;

const SUCCESS_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>bunny.net CLI</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      display: flex; justify-content: center; align-items: center;
      min-height: 100vh;
      background: linear-gradient(180deg, #e1f2ff 0%, #fff 77.69%);
      padding: 2.8572rem;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    main { text-align: center; max-width: 560px; width: 100%; }
    .mascot svg { display: block; height: min(50vh, 360px); width: auto; margin: 0 auto 2rem; }
    h1 { color: #183d6d; font-size: 2.5rem; font-weight: 800; margin-bottom: 0.75rem; }
    p  { color: #183d6d; font-size: 1.25rem; font-weight: 700; opacity: 0.7; }
  </style>
</head>
<body>
  <main>
    <div class="mascot">${mascotSvg}</div>
    <h1>Authenticated!</h1>
    <p>You can close this tab and return to the CLI.</p>
  </main>
  <script>history.replaceState(null, "", location.pathname)</script>
</body>
</html>`;

/** The loopback server that receives the browser's callback, and the URL that starts the flow. */
function startCallbackServer() {
  const state = randomBytes(16).toString("hex");
  const received = Promise.withResolvers<string>();

  // The callback URL carries the API key in a query string, so every
  // response here sets Cache-Control: no-store to keep the browser from
  // persisting it to disk cache.
  const NO_STORE = { "Cache-Control": "no-store" };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname !== "/callback") {
        return new Response("Not found", { status: 404, headers: NO_STORE });
      }
      if (req.method !== "GET") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { ...NO_STORE, Allow: "GET" },
        });
      }

      const returnedState = url.searchParams.get("state");
      const apiKey = url.searchParams.get("apiKey");

      if (returnedState !== state) {
        return new Response("Invalid state parameter.", {
          status: 400,
          headers: NO_STORE,
        });
      }

      if (!apiKey) {
        received.reject(new Error("No apiKey in callback"));
        return new Response("Missing API key.", {
          status: 400,
          headers: NO_STORE,
        });
      }

      received.resolve(apiKey);
      return new Response(SUCCESS_HTML, {
        headers: { ...NO_STORE, "Content-Type": "text/html" },
      });
    },
  });

  const callbackUrl = `http://127.0.0.1:${server.port}/callback?state=${state}`;
  const authUrl = `${DASHBOARD_URL}/auth/login?source=cli&domain=localhost&callbackUrl=${encodeURIComponent(callbackUrl)}`;
  return { server, authUrl, received: received.promise };
}

/** Wait for the callback, or fail after the timeout. */
async function awaitCallback(received: Promise<string>): Promise<string> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error("Authentication timed out after 5 minutes")),
      AUTH_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([received, timeout]);
  } catch (err) {
    throw new UserError(
      `Authentication failed: ${err instanceof Error ? err.message : err}`,
    );
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Loopback browser flow; `tunnel` prints the SSH forward the callback needs to be reachable from another machine. */
const browserLogin = (opts: { tunnel: boolean }) =>
  Effect.acquireUseRelease(
    Effect.sync(startCallbackServer),
    ({ server, authUrl, received }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (opts.tunnel) {
          yield* output.log();
          yield* output.dim(
            `Forward the callback port from your own machine first:\n  ssh -L ${server.port}:127.0.0.1:${server.port} <user>@<this-host>`,
          );
          yield* output.log();
          yield* output.dim(`Then open:\n  ${authUrl}`);
          yield* output.log();
        } else {
          yield* output.info("Opening browser to authenticate...");
          yield* output.log();
          yield* output.dim(
            `If the browser doesn't open, visit:\n  ${authUrl}`,
          );
          yield* output.log();
          yield* (yield* Browser).open(authUrl);
        }
        yield* output.info("Waiting for authentication...");
        return yield* fromLegacy(() => awaitCallback(received));
      }),
    ({ server }) =>
      Effect.sync(() => {
        // Graceful stop: the success page is still flushing to the browser.
        server.stop();
        setTimeout(() => server.stop(true), 1000).unref?.();
      }),
  );

/** Masked prompt for an API key pasted from the dashboard. */
const pasteApiKey = Effect.gen(function* () {
  const output = yield* Output;
  yield* output.log();
  yield* output.dim(KEY_HINT);
  yield* output.log();
  const key = Redacted.value(
    yield* (yield* Prompt).password({ message: "API key:" }),
  ).trim();
  if (!key) return yield* refuse("No API key entered.");
  return key;
});

/** Obtain an API key by whichever route this environment can actually support. */
const acquireApiKey = (format: OutputFormat) =>
  Effect.gen(function* () {
    const headless = detectHeadless();
    if (!headless) return yield* browserLogin({ tunnel: false });

    yield* (yield* Output).warn(headless.message);

    if (!(yield* (yield* Interactivity).canPrompt(format))) {
      return yield* refuse(
        "Cannot open a browser to log in, and there is no terminal to prompt on.",
        `Pass --api-key <key> or set BUNNYNET_API_KEY instead.\n${KEY_HINT}`,
      );
    }

    const method = yield* Effect.catchTag(
      (yield* Prompt).select({
        message: "How would you like to authenticate?",
        choices: [
          {
            title: "Paste an API key",
            value: "paste" as const,
            description: "Create one in the dashboard and paste it here",
          },
          {
            title: "Print the login URL instead",
            value: "browser" as const,
            description: "Needs an SSH port forward to reach this machine",
          },
        ],
      }),
      "PromptUnanswered",
      () => refuse("Login cancelled."),
    );
    return method === "paste"
      ? yield* pasteApiKey
      : yield* browserLogin({ tunnel: true });
  });

/** Check a key against `/user` and return the account holder's name; a 401 is fatal so a mistyped key never lands in the config. */
const verifyApiKey = (apiKey: string, verbose: boolean) =>
  Progress.step("Verifying credentials...")(
    fromLegacy(async (): Promise<string | null> => {
      const config = resolveConfig("", apiKey, verbose);
      const client = createCoreClient(clientOptions(config, verbose));
      try {
        const { data } = await client.GET("/user");
        return data
          ? [data.FirstName, data.LastName].filter(Boolean).join(" ")
          : null;
      } catch (err: any) {
        if (err?.status === 401) {
          throw new UserError(
            "That API key was rejected by bunny.net.",
            KEY_HINT,
          );
        }
        logger.debug(`Could not verify the API key: ${err?.message}`, verbose);
        return null;
      }
    }),
  );

interface LoginArgs {
  force?: boolean;
  installSkill?: boolean;
}

interface LoginResult {
  readonly authenticated: boolean;
  readonly profile: string;
  readonly name: string | null;
}

export const authLoginLeaf = toLeaf(
  authCommands.nativeFlow<LoginArgs>()({
    command: "login",
    describe: "Authenticate with bunny.net via the browser.",
    examples: [
      ["$0 login", "Log in through the browser"],
      [
        "$0 login --api-key $BUNNYNET_API_KEY",
        "Log in without a browser, for remote or headless machines",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const { profile } = args;
        if (profileExists(profile)) {
          yield* output.warn(
            `Profile "${profile}" already exists and will be overwritten.`,
          );
          yield* requireConfirmable(args, {
            message: `Overwriting profile "${profile}" requires confirmation.`,
            hint: "Re-run with --force to overwrite it.",
          });
          if (
            !args.force &&
            !(yield* (yield* Prompt).gate({ message: "Continue?" }))
          )
            return yield* cancelled("Login cancelled.");
        }

        const apiKey =
          args.apiKey?.trim() || (yield* acquireApiKey(args.output));
        const name = yield* verifyApiKey(apiKey, args.verbose);
        setProfile(profile, apiKey);

        if (args.output !== "json") {
          yield* output.log();
          yield* output.success(
            name
              ? `Welcome, ${name}! 🐰`
              : `Authenticated! Profile "${profile}" saved. 🐇`,
          );
          yield* output.log();
          yield* output.dim(
            "You can now use the CLI to manage edge scripts, databases, apps, and storage.",
          );
        }

        yield* offerGlobalSkillInstall(args.output, args.installSkill);
        const hint = shellCompletionHint(args.output);
        if (hint) yield* output.dim(hint);
        return { authenticated: true, profile, name } satisfies LoginResult;
      }),
    json: (result) => (result === CANCELLED ? { cancelled: true } : result),
    exitCode: exitUnlessDone,
    errors: {},
  }),
  {
    flags: {
      force: flag.boolean(
        "force",
        "Overwrite existing profile without confirmation",
      ),
      installSkill: flag.boolean(
        "install-skill",
        "Install the agent skill after login without prompting (--no-install-skill skips the offer)",
      ),
    },
  },
);
