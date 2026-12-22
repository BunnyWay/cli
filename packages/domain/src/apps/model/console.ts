/**
 * The pure half of `apps console`: markers, quoting, pods.
 *
 * `bunny apps console`: a shell in a running container, or one command run
 * there, over the `Terminal` port. What the released CLI does for people:
 *
 * - The pod and the container are flags, else the only one, else picked from
 *   a list at a terminal, else a failure naming them (`--pod`, `--container`).
 * - A shell takes the terminal over: every key goes to the container, Ctrl-C
 *   included; Ctrl-] leaves from this side, the way telnet does. Resizes
 *   follow. Leaving, exiting the remote shell, or a dropped connection (1006,
 *   which an exit can't be told apart from) end it normally; any other close
 *   is a failure.
 * - A command is typed into the container's shell as one line between two
 *   printf markers, the second carrying `$?`, so its output streams back
 *   without the prompt or the echo, and the CLI exits with its code. The
 *   line can't hold control characters and must fit the shell's line editor
 *   (about 1 KB). Ctrl-C sends Ctrl-C to it, keeps what arrives for a second,
 *   and exits 130.
 */
import { Schema } from "effect";
import { AppId } from "../../kernel/ids.ts";

/** What `apps console` did: where, and a command's exit code and output, or how the shell ended. */
export const AppConsole = Schema.Struct({
  app: AppId,
  pod: Schema.String,
  container: Schema.Struct({ id: Schema.String, name: Schema.String }),
  command: Schema.optionalKey(Schema.Array(Schema.String)),
  /** The command's exit code: 130 after Ctrl-C. 0 for a shell. */
  exitCode: Schema.Int,
  /** What the command printed, stdout and stderr together (a terminal mixes them). */
  output: Schema.optionalKey(Schema.String),
  /** How a shell ended: you left (Ctrl-]), or the container's side closed. */
  ended: Schema.optionalKey(Schema.Literals(["detached", "closed"])),
});
export type AppConsole = typeof AppConsole.Type;

/** Ctrl-]: leaves the session from this side. */
export const DETACH_BYTE = 0x1d;

/** Shells' line editors cap a typed line (busybox: often 1024 bytes); past it the end marker never arrives. */
export const MAX_LINE_BYTES = 1024;

export const NONCE_BYTES = 6;

/** Record separator: the markers' delimiter, typed as `\036` so the shell's echo never matches. */
const RS = "\x1e";

/** Close codes that end a session normally; 1006 too, since exiting the shell looks like a dropped connection. */
export const endedNormally = (code: number) => code === 1000 || code === 1005 || code === 1006;

/** A word as the shell reads it: as it is when it's safe, else single-quoted. */
export const shellQuote = (word: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** The line typed into the container's shell: start marker, the command, end marker with `$?`, then `exit`. */
export const markedLine = (argv: ReadonlyArray<string>, nonce: string) =>
  `printf '\\036B${nonce}\\036'; ${argv.map(shellQuote).join(" ")}; printf '\\036E${nonce}:%d\\036' $?; exit\r`;

/** Why a command can't be typed as one line, if it can't. Checked before anything is asked of the API. */
export const untypeable = (argv: ReadonlyArray<string>): string | undefined => {
  const control = (char: string) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f;
  if (argv.some((arg) => [...arg].some(control))) {
    return "The command holds a newline or another control character, which the container's shell would take as keys. Join lines with `;`";
  }
  const bytes = new TextEncoder().encode(markedLine(argv, "0".repeat(NONCE_BYTES * 2))).length;
  if (bytes > MAX_LINE_BYTES) {
    return `The command is too long (${bytes} of ${MAX_LINE_BYTES} bytes once typed): the container's shell would cut it off. Put longer scripts in a file in the image and run that`;
  }
  return undefined;
};

/** The remote side is a terminal, so lines end in CRLF; print plain newlines, as a local command would. */
const normalize = (text: string) => text.replaceAll("\r\n", "\n");

/**
 * Pulls a command's output and exit code out of the terminal stream, which
 * also carries the prompt and the echo of what was typed. Markers may be
 * split across frames.
 */
export class MarkedOutput {
  private readonly begin: string;
  private readonly end: string;
  started = false;
  private pending = "";
  exitCode: number | undefined;

  constructor(nonce: string) {
    this.begin = `${RS}B${nonce}${RS}`;
    this.end = `${RS}E${nonce}:`;
  }

  feed(text: string): string {
    if (this.exitCode !== undefined) return "";
    let buffer = this.pending + text;
    this.pending = "";
    if (!this.started) {
      const at = buffer.indexOf(this.begin);
      if (at === -1) {
        this.pending = buffer.slice(-this.begin.length);
        return "";
      }
      this.started = true;
      buffer = buffer.slice(at + this.begin.length);
    }
    const at = buffer.indexOf(this.end);
    if (at !== -1) {
      const close = buffer.indexOf(RS, at + this.end.length);
      if (close === -1) {
        this.pending = buffer.slice(at);
        return normalize(buffer.slice(0, at));
      }
      this.exitCode = Number(buffer.slice(at + this.end.length, close));
      return normalize(buffer.slice(0, at));
    }
    // Hold back a tail that may begin the end marker, or a CR whose LF is in the next frame.
    const last = buffer.lastIndexOf(RS);
    const keep =
      last !== -1 && this.end.startsWith(buffer.slice(last))
        ? last
        : buffer.endsWith("\r")
          ? buffer.length - 1
          : buffer.length;
    this.pending = buffer.slice(keep);
    return normalize(buffer.slice(0, keep));
  }
}

/** One running instance of the app, from its overview. */
export interface Pod {
  readonly name: string;
  readonly status?: string | undefined;
  readonly region: string;
  readonly containers: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly status?: string | undefined;
  }>;
}

/** Every pod across the app's regions, with the containers it runs. */
export const podsOf = (overview: {
  readonly regions?:
    | ReadonlyArray<{
        readonly region?: string | undefined;
        readonly pods?:
          | ReadonlyArray<{
              readonly name?: string | undefined;
              readonly status?: string | undefined;
              readonly containers?:
                | ReadonlyArray<{
                    readonly id?: string | undefined;
                    readonly name?: string | undefined;
                    readonly status?: string | undefined;
                  }>
                | undefined;
            }>
          | undefined;
      }>
    | undefined;
}): ReadonlyArray<Pod> =>
  (overview.regions ?? []).flatMap((region) =>
    (region.pods ?? []).flatMap((pod) =>
      pod.name
        ? [
            {
              name: pod.name,
              status: pod.status,
              region: region.region ?? "",
              containers: (pod.containers ?? []).flatMap((container) =>
                container.id
                  ? [{ id: container.id, name: container.name ?? container.id, status: container.status }]
                  : [],
              ),
            },
          ]
        : [],
    ),
  );
