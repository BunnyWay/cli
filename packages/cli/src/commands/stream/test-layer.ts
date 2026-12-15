import { Progress } from "@bunny.net/effect-kit";
import { Cause, Effect, Exit, Layer } from "effect";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { Clients } from "@/catalogue/clients.ts";
import type { GlobalArgs } from "@/core/types.ts";
import type { NativeLeaf } from "@/root/native.ts";

/** A Core API answered by a path-keyed fake, as the old client's `GET` was: only the video library reads. */
export interface FakeCore {
  readonly GET: (
    path: string,
    options?: { params?: Record<string, unknown> },
  ) => Promise<{ data?: unknown }>;
}

const coreClients = (fake: FakeCore) => {
  const answer = (path: string, params: Record<string, unknown>) =>
    Effect.map(
      Effect.promise(() => fake.GET(path, { params })),
      (result) => ({ status: 200, value: result.data }),
    );
  const client = {
    listVideoLibrariesEndpointListVideoLibraries: (input: {
      query?: unknown;
    }) => answer("/videolibrary", { query: input?.query }),
    getVideoLibraryEndpointGetVideoLibrary: (input: { path?: unknown }) =>
      answer("/videolibrary/{id}", { path: input?.path }),
  };
  return Layer.succeed(Clients, {
    get: () => Effect.succeed(client as never),
  });
};

/** The terminal for a stream helper under test: scripted answers, captured output, a fixed interactivity. */
export const terminal = (
  options: {
    readonly answers?: ReadonlyArray<ScriptedAnswer>;
    readonly interactive?: boolean;
    readonly core?: FakeCore;
  } = {},
) => {
  const prompt = scriptedPrompt(options.answers ?? []);
  const output = capturedOutput();
  const labels: string[] = [];
  const progress = {
    /** Every label a step started with or was given, in order. */
    labels: () => [...labels],
    progress: {
      start: (label: string) =>
        Effect.sync(() => {
          labels.push(label);
          return {
            relabel: (next: string) =>
              Effect.sync(() => void labels.push(next)),
          };
        }),
    },
  };
  const interactive = options.interactive ?? false;
  const layer = Layer.mergeAll(
    coreClients(
      options.core ?? {
        GET: (path) => Promise.reject(new Error(`unexpected GET ${path}`)),
      },
    ),
    Layer.succeed(Prompt, prompt.prompt),
    Layer.succeed(Output, output.output),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Interactivity, {
      canPrompt: (format) => Effect.succeed(interactive && format !== "json"),
      stdoutIsTerminal: (format) =>
        Effect.succeed(interactive && format !== "json"),
      stdinIsTerminal: () => Effect.succeed(interactive),
    }),
  );
  return {
    prompt,
    output,
    progress,
    /** Run an effect on this terminal; a failure is thrown as the error itself. */
    run: async <A, E>(
      effect: Effect.Effect<
        A,
        E,
        Prompt | Output | Progress | Interactivity | Clients
      >,
    ): Promise<A> => {
      const exit = await Effect.runPromiseExit(Effect.provide(effect, layer));
      if (Exit.isSuccess(exit)) return exit.value;
      throw Cause.squash(exit.cause);
    },
  };
};

/** Run a leaf as the root would, after its path; a failure is thrown as the error it prints. */
export const runLeaf = async (
  leaf: NativeLeaf,
  args: ReadonlyArray<string>,
  globals: Partial<GlobalArgs> = {},
): Promise<void> => {
  const exit = await Effect.runPromiseExit(
    leaf.run("stream", args, {
      profile: "default",
      verbose: false,
      output: "text",
      apiKey: "test-key",
      ...globals,
    }),
  );
  if (Exit.isSuccess(exit)) return;
  const failure = Cause.squash(exit.cause) as { error?: unknown };
  throw failure.error ?? failure;
};
