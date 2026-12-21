/**
 * How `bunny login` gets a key, the same way the current bunny CLI does:
 *
 * - A browser: a server on 127.0.0.1 (a free port) waits for the dashboard
 *   to redirect back to `/callback?state=…&apiKey=…`. `state` is random per
 *   login, so another page can't hand the CLI a key of its choosing. Every
 *   answer is `Cache-Control: no-store`, since the key is in the URL. Five
 *   minutes, then it gives up.
 * - No usable browser (SSH, CI, a container, no display): in a terminal,
 *   paste a key from the dashboard, or print the login URL for an SSH port
 *   forward. With no terminal, it fails: pass `--api-key` instead.
 *
 * The key is `Redacted` from the moment it arrives and never printed. The
 * browser opens through the `Browser` port (`local.ts`), like any other.
 */
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Browser } from "@bunny.net/domain";
import { Console, Context, Data, Deferred, Effect, Redacted } from "effect";
import { Prompt, TerminalCapabilities } from "effect/cli";
import { optionalEnv } from "./config-file.ts";
import { Declined } from "./output.ts";

const TIMEOUT = "5 minutes";

export class LoginFailed extends Data.TaggedError("LoginFailed")<{ readonly reason: string; readonly hint?: string }> {
  override get message() {
    return `Login failed: ${this.reason}`;
  }
}

export const dashboardUrl = Effect.map(
  optionalEnv("BUNNYNET_DASHBOARD_URL"),
  (url) => url?.replace(/\/+$/, "") ?? "https://dash.bunny.net",
);

export const keyHint = Effect.map(
  dashboardUrl,
  (dashboard) => `Create a key in the dashboard under Account Settings → API (${dashboard}/account/api-key).`,
);

const CI_VARS = [
  "CI",
  "BUILDKITE",
  "CIRCLECI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "JENKINS_URL",
  "TEAMCITY_VERSION",
  "TF_BUILD",
];
/** `CI=false` and `CI=0` opt out, so only a value that says yes counts. */
const affirmative = (value: string | undefined) =>
  value !== undefined && !["", "false", "0"].includes(value.trim().toLowerCase());

const detectHeadless = Effect.gen(function* () {
  for (const name of ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]) {
    if (yield* optionalEnv(name))
      return "You appear to be connected over SSH, so a browser opened here won't reach you.";
  }
  for (const name of CI_VARS) {
    if (affirmative(yield* optionalEnv(name))) return `This looks like a CI environment (${name} is set).`;
  }
  const platform = process.platform;
  if (platform !== "darwin" && platform !== "win32") {
    if (!(yield* optionalEnv("DISPLAY")) && !(yield* optionalEnv("WAYLAND_DISPLAY"))) {
      return "No display server detected (DISPLAY and WAYLAND_DISPLAY are unset).";
    }
  }
  if (existsSync("/.dockerenv") || existsSync("/run/.containerenv")) {
    return "This looks like a container, which usually has no browser.";
  }

  return undefined;
});

/**
 * Why a browser opened here wouldn't reach the person (SSH, CI, no display,
 * a container), or `undefined` when it would. Tests say there's none, or
 * that there is one, with a fake `Browser` that follows the URL itself.
 */
export const BrowserReach = Context.Reference<Effect.Effect<string | undefined>>("bunny/cli/BrowserReach", {
  defaultValue: () => detectHeadless,
});

const SUCCESS_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>bunny.net CLI</title>
  <style>
    body { display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0;
      background: linear-gradient(180deg, #e1f2ff 0%, #fff 78%);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #183d6d; }
    main { text-align: center; padding: 2rem; }
    h1 { font-size: 2.5rem; font-weight: 800; margin: 0 0 0.75rem; }
    p { font-size: 1.25rem; font-weight: 700; opacity: 0.7; margin: 0; }
  </style>
</head>
<body>
  <main><h1>Authenticated!</h1><p>You can close this tab and return to the CLI.</p></main>
  <script>history.replaceState(null, "", location.pathname)</script>
</body>
</html>`;

/** The loopback server, closed when the scope ends. Stragglers get a second to finish reading the page. */
const callbackServer = (state: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const received = yield* Deferred.make<Redacted.Redacted<string>, LoginFailed>();
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const reply = (status: number, body: string, headers: Readonly<Record<string, string>> = {}) => {
          response.writeHead(status, {
            "Cache-Control": "no-store",
            "Content-Type": "text/plain; charset=utf-8",
            ...headers,
          });
          response.end(body);
        };
        if (url.pathname !== "/callback") return reply(404, "Not found");
        if (request.method !== "GET") return reply(405, "Method Not Allowed", { Allow: "GET" });
        if (url.searchParams.get("state") !== state) return reply(400, "Invalid state parameter.");
        const key = url.searchParams.get("apiKey")?.trim();
        if (!key) {
          Deferred.doneUnsafe(received, Effect.fail(new LoginFailed({ reason: "the dashboard sent no API key" })));
          return reply(400, "Missing API key.");
        }
        reply(200, SUCCESS_PAGE, { "Content-Type": "text/html; charset=utf-8" });
        Deferred.doneUnsafe(received, Effect.succeed(Redacted.make(key)));
      });
      const port = yield* Effect.callback<number, LoginFailed>((resume) => {
        server.once("error", (error) =>
          resume(Effect.fail(new LoginFailed({ reason: `couldn't listen for the browser (${error.message})` }))),
        );
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed((server.address() as AddressInfo).port)));
      });

      return { server, port, received };
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.close();
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 1000).unref();
      }),
  );

/** Log in through the dashboard. `tunnel` prints the SSH forward the callback needs from another machine. */
const browserLogin = (tunnel: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
      const { port, received } = yield* callbackServer(state);
      const callbackUrl = `http://127.0.0.1:${port}/callback?state=${state}`;
      const authUrl = `${yield* dashboardUrl}/auth/login?source=cli&domain=localhost&callbackUrl=${encodeURIComponent(callbackUrl)}`;
      if (tunnel) {
        yield* Console.error(
          [
            "Forward the callback port from your own machine first:",
            `  ssh -L ${port}:127.0.0.1:${port} <user>@<this-host>`,
            "",
            `Then open:\n  ${authUrl}`,
          ].join("\n"),
        );
      } else {
        yield* Console.error(`Opening a browser to log in. If it doesn't open, visit:\n  ${authUrl}`);
        // A browser that won't start isn't fatal: the URL is printed above.
        yield* Browser.use((browser) => browser.open(authUrl)).pipe(Effect.ignore);
      }
      yield* Console.error("Waiting for the browser…");

      return yield* Deferred.await(received).pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT,
          orElse: () => Effect.fail(new LoginFailed({ reason: `nothing came back from the browser in ${TIMEOUT}` })),
        }),
      );
    }),
  );

/** A key pasted from the dashboard, typed without echo. */
const pasteKey = Effect.gen(function* () {
  yield* Console.error(yield* keyHint);
  const key = Redacted.value(yield* Prompt.run(Prompt.Password({ message: "API key" }))).trim();
  if (!key) return yield* new LoginFailed({ reason: "no API key entered" });

  return Redacted.make(key);
});

/** A key typed at a terminal, without the browser: `config init` and `config profile create`. */
export const askKey = Effect.gen(function* () {
  const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
  if (!canPrompt) {
    return yield* new LoginFailed({
      reason: "there's no terminal to ask for a key",
      hint: `Pass --api-key <key>. ${yield* keyHint}`,
    });
  }
  return yield* pasteKey;
}).pipe(Effect.catchTag("QuitError", () => Effect.fail(new Declined())));

/** A key by whichever route this machine supports: the browser, or (with a terminal) pasting one. */
export const obtainKey = Effect.gen(function* () {
  const headless = yield* yield* BrowserReach;
  if (!headless) return yield* browserLogin(false);

  const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
  if (!canPrompt) {
    return yield* new LoginFailed({
      reason: `${headless} There's no terminal to ask for a key either`,
      hint: `Pass --api-key <key>, or set BUNNYNET_API_KEY. ${yield* keyHint}`,
    });
  }
  yield* Console.error(headless);
  const paste = yield* Prompt.run(
    Prompt.Select({
      message: "How would you like to log in?",
      choices: [
        { title: "Paste an API key", value: true, description: "Create one in the dashboard and paste it" },
        { title: "Print the login URL", value: false, description: "Needs an SSH port forward to here" },
      ],
    }),
  );

  return yield* paste ? pasteKey : browserLogin(true);
}).pipe(Effect.catchTag("QuitError", () => Effect.fail(new Declined())));
