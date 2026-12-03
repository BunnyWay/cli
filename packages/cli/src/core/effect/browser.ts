import { Context, type Effect } from "effect";
import { childEnvironment } from "./host/process-runner.ts";

export interface BrowserService {
  /** Ask the system to open `url`, and do not wait for it. Nothing happens on a platform with no opener. */
  readonly open: (url: string) => Effect.Effect<void>;
}

export class Browser extends Context.Tag("@bunny.net/cli/Browser")<
  Browser,
  BrowserService
>() {}

/**
 * The command that opens a URL on `platform`, as an argument array, or none:
 * on a platform with no opener, and for anything that is not an http or
 * https URL, since an opener given `file:` or an application's own scheme
 * does more than show a page.
 */
export const browserCommand = (
  platform: string,
  url: string,
): ReadonlyArray<string> | undefined => {
  if (!/^https?:\/\//i.test(url)) return undefined;
  switch (platform) {
    case "darwin":
      return ["open", url];
    case "linux":
      return ["xdg-open", url];
    case "win32":
      return ["rundll32", "url.dll,FileProtocolHandler", url];
    default:
      return undefined;
  }
};

/**
 * What to start to open `url`: the command, and the environment for it,
 * which is the caller's without the CLI's own credentials. The opener is a
 * child process like any other and has no use for the API key.
 */
export const browserLaunch = (
  platform: string,
  url: string,
  environment: Readonly<Record<string, string | undefined>>,
):
  | {
      readonly command: ReadonlyArray<string>;
      readonly env: Record<string, string>;
    }
  | undefined => {
  const command = browserCommand(platform, url);
  return command === undefined
    ? undefined
    : { command, env: childEnvironment(environment) };
};
