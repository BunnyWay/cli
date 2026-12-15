import { SandboxError } from "@bunny.net/sandbox";
import { Effect } from "effect";
import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import { flag, list, positional, type Spec } from "@/core/cli-spec/spec.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { fromLegacy, LegacyFailure } from "@/core/effect/legacy.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";

/** `bunny sandbox`: the edge plus the catalogue clients (endpoint listing), and how its failures read. */
export const sandboxCommands = effectCommands({
  layer: withClients,
  errors: {
    ...sharedErrors,
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint: "Pass the value as an argument instead.",
    }),
    CatalogueInputError: (failure: CatalogueInputError) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
  },
});

/** Run SDK code; a `SandboxError` reads as a plain refusal, as it always did. */
export const fromSdk = <A>(run: () => A | Promise<A>) =>
  fromLegacy(async () => {
    try {
      return await run();
    } catch (err) {
      if (err instanceof SandboxError) throw new UserError(err.message);
      throw err;
    }
  });

/** A positional or flag the parser insists on. */
export const required = <V>(spec: Spec<V | undefined>): Spec<V> =>
  ({ ...spec, required: true }) as Spec<V>;

export const nameArg = required(positional.string("name", "Sandbox name"));

export const forceFlag = (describe: string) =>
  flag.boolean("force", describe, { alias: "f" });

/** The shared `--env`/`--env-file` flags; `-e` is left off where argv is forwarded to a remote process. */
export const envFlags = ({ shortAlias = true } = {}) => ({
  env: list.flag(
    "env",
    "Set an environment variable as KEY=VALUE (repeatable)",
    shortAlias ? { alias: "e" } : {},
  ),
  envFile: flag.string(
    "env-file",
    "Load environment variables from a dotenv file",
  ),
});

/** The parser splits list values on commas; put back the commas that sat inside a value. */
export const rejoinPairs = (
  parts: ReadonlyArray<string> | undefined,
): string[] => {
  const pairs: string[] = [];
  for (const part of parts ?? []) {
    const last = pairs.length - 1;
    if (last >= 0 && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(part))
      pairs[last] = `${pairs[last]},${part}`;
    else pairs.push(part);
  }
  return pairs;
};

/** Fail the command with a message and an optional hint, as a thrown `UserError` read. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(
    new LegacyFailure({ message, ...(hint === undefined ? {} : { hint }) }),
  );

export const missingSandbox = (name: string) =>
  refuse(`No sandbox named "${name}" found. Run: bunny sandbox create ${name}`);
