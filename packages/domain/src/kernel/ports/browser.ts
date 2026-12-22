/**
 * The port to a person's browser: open a URL for them (a dashboard page, a
 * new site, a database studio). The CLI's adapter runs the platform's opener
 * (`open`, `xdg-open`, `start`) through the `Process` port.
 *
 * Only `http:` and `https:` URLs are opened, by every adapter: a URL built
 * from an API answer must never become a local file or program to open.
 */
import { Context, Data, Effect, Layer } from "effect";
import type { LocalPlan } from "./plan.ts";

export class BrowserFailed extends Data.TaggedError("BrowserFailed")<{
  readonly url: string;
  readonly reason: string;
}> {
  override get message() {
    return `Couldn't open ${this.url}: ${this.reason}`;
  }
  get hint() {
    return "Open it yourself.";
  }
}

export interface BrowserService {
  readonly open: (url: string) => Effect.Effect<void, BrowserFailed>;
}

export class Browser extends Context.Service<Browser, BrowserService>()("@bunny.net/domain/Browser") {}

/** The URL, if it's one a browser may be sent to: `http:` or `https:`. */
export const openable = (url: string) =>
  Effect.suspend(() => {
    const parsed = URL.parse(url);
    return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")
      ? Effect.succeed(parsed.href)
      : Effect.fail(new BrowserFailed({ url, reason: "only http and https URLs are opened" }));
  });

/** The port for a dry run: nothing opens, `plan` says what would. */
export const browserPlanning = (plan: LocalPlan) =>
  Layer.succeed(Browser, {
    open: (url) => Effect.map(openable(url), (href) => void plan.steps.push(`would open ${href}`)),
  });

/** The port for tests: each URL it would open lands in `opened`. */
export const browserInMemory = (opened: Array<string> = []) =>
  Layer.succeed(Browser, {
    open: (url) => Effect.map(openable(url), (href) => void opened.push(href)),
  });
