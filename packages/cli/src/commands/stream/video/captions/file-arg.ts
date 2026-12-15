import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  canPrompt,
  orRefuse,
  refuse,
  userError,
} from "@/commands/stream/effect.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { matchingFiles } from "@/core/file-arg.ts";
import type { OutputFormat } from "@/core/types.ts";

// Choice value for "type a path instead"; a NUL byte can't appear in a file name.
const OTHER_PATH = "\0other";

// The prompt gets no shell expansion, so `~/clip.mp4` would otherwise be a relative path.
const expandHome = (path: string) =>
  path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;

const isFile = (path: string) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** `localFileArg` from `core/file-arg.ts` on the Prompt service: the argument, else a pick from the directory, else a typed path. */
export const localFileArg = (
  file: string | undefined,
  opts: {
    output?: OutputFormat;
    noun: string;
    extensions: readonly string[];
    usage: string;
    dir?: string;
  },
) =>
  Effect.gen(function* () {
    const given = file?.trim();
    if (given) return given;

    const missing = [
      `A ${opts.noun} is required.`,
      `Pass the path: ${opts.usage}`,
    ] as const;
    if (!(yield* canPrompt(opts.output))) return yield* refuse(...missing);

    const prompt = yield* Prompt;
    const candidates = matchingFiles(
      opts.dir ?? process.cwd(),
      opts.extensions,
    );
    if (candidates.length > 0) {
      const value = yield* prompt
        .select({
          message: `${opts.noun[0]?.toUpperCase()}${opts.noun.slice(1)}:`,
          choices: [
            ...candidates.map((name) => ({ title: name, value: name })),
            { title: "Another path...", value: OTHER_PATH },
          ],
        })
        .pipe(orRefuse(...missing));
      if (value !== OTHER_PATH) return join(opts.dir ?? ".", value);
    }

    const value = yield* prompt
      .text({
        message: `Path to the ${opts.noun}:`,
        validate: (input) => {
          const path = expandHome(input.trim());
          if (!path) return "Enter a path.";
          return isFile(path) || `Not a file: ${path}`;
        },
      })
      .pipe(orRefuse(...missing));
    const path = expandHome(value.trim());
    if (!path) return yield* Effect.fail(userError(...missing));
    return path;
  });
