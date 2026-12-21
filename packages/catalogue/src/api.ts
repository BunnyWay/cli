/**
 * The port everything above the generated layer reaches the API through:
 * business objects, deploy, and the CLI and MCP interfaces.
 *
 * A caller names a catalogue command and gets the response value, typed by
 * what the command answers with (`generated/responses.ts`): the generated
 * client's response Schema, or the IR's for an API without a client.
 * `read` also checks the answer against it, so an answer that doesn't fit
 * (from a fake, a stand-in, or a client that let it through) is drift, not a
 * crash later on. A command named at run time (a settings group's), or one
 * whose spec declares no body, is read with a Schema the caller passes.
 *
 * - `apiLive`: the generated clients, through `execute`.
 * - `apiFake`: a function that answers, for tests that don't need HTTP.
 * - `apiInMemory`: a map of answers, built on `apiFake`.
 */
import { Context, Effect, Layer, Schema } from "effect";
import { findCommand } from "./catalogue.ts";
import { ApiDrift, type ApiFailure, ApiRejected } from "./failures.ts";
import type { CommandIds } from "./generated/ids.ts";
import { type CommandResponses, responseSchemas } from "./generated/responses.ts";
import { genericResponseSchema, irResponseSchema } from "./generic.ts";
import { CommandInputError, type Invocation } from "./input.ts";
import { type BunnyClients, execute } from "./operation.ts";

export type ApiError = ApiFailure | CommandInputError;

export interface ApiService {
  /** Run a catalogue command (`pullzones.create`) and return the response value as the client decoded it. */
  readonly run: (command: string, invocation: Invocation) => Effect.Effect<unknown, ApiError>;
}

export class Api extends Context.Service<Api, ApiService>()("@bunny.net/catalogue/Api") {}

/** Check a value against the part of a response a caller reads. */
export const narrow = <S extends Schema.Top>(command: string, schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(Schema.toType(schema) as unknown as Schema.Decoder<S["Type"]>)(value).pipe(
    Effect.mapError(
      (issue) =>
        new ApiDrift({
          operation: command,
          status: 200,
          detail: issue.message.split("\n").find((line) => line.includes("at [")) ?? "the answer doesn't fit the model",
        }),
    ),
  );

/**
 * What a command takes. Named in full (`"pullzones.get"`), its id parameters
 * must carry their brand, so a `StorageZoneId` can't be sent where a
 * `PullZoneId` belongs. A command named at run time (a settings group's) takes any.
 */
export type InvocationOf<C extends string> = C extends keyof CommandIds
  ? { readonly params: Readonly<Record<string, unknown>> & CommandIds[C]; readonly body?: unknown }
  : Invocation;

/**
 * What a command answers with. Named in full (`"storage.zones.get"`), its
 * response type; named at run time, or with no body in its spec, `unknown`.
 */
export type ResponseOf<C extends string> = C extends keyof CommandResponses ? CommandResponses[C] : unknown;

/**
 * Run a command through the port, typed by what it answers with. The live
 * port's clients have already decoded the answer with that Schema; `read`
 * checks it again.
 */
export const run = <C extends string>(
  command: C,
  invocation: InvocationOf<C>,
): Effect.Effect<ResponseOf<C>, ApiError, Api> =>
  Effect.gen(function* () {
    const api = yield* Api;
    return (yield* api.run(command, invocation as Invocation)) as ResponseOf<C>;
  });

/** The Schema a command's answer is checked with: its client's, or the IR's for an API without a client. */
export const responseSchema = (command: string): Schema.Top | undefined => {
  const generated = (responseSchemas as Readonly<Record<string, Schema.Top>>)[command];
  if (generated) return generated;
  const meta = findCommand(command);
  return meta ? genericResponseSchema(meta) : undefined;
};

/**
 * The IR's schema for a command whose answer reaches a model the overlay fixed
 * (`undeclaredNulls`), which its client's Schema rejects: checked when that one does.
 */
const fixedSchema = (command: string): Schema.Top | undefined => {
  const meta = findCommand(command);
  return meta?.response?.schema ? irResponseSchema(meta) : undefined;
};

/**
 * Run a command and check its answer. Named in full, it's checked with the
 * command's own response Schema and typed by it: `read("storage.zones.get",
 * { params: { id } })` is a `StorageZoneModel`. With `schema`, it's checked
 * with that instead: the part of the answer a caller reads, for a command
 * named at run time or one whose spec declares no body (`pullzones.create`).
 */
export function read<C extends keyof CommandResponses & string>(
  command: C,
  invocation: InvocationOf<C>,
): Effect.Effect<CommandResponses[C], ApiError, Api>;
export function read<C extends string, S extends Schema.Top>(
  command: C,
  invocation: InvocationOf<C>,
  schema: S,
): Effect.Effect<S["Type"], ApiError, Api>;
export function read(command: string, invocation: Invocation, schema?: Schema.Top) {
  return Effect.flatMap(run(command, invocation as InvocationOf<string>), (value) => {
    const checked = schema ?? responseSchema(command);
    if (!checked) return Effect.succeed(value);
    const fixed = schema ? undefined : fixedSchema(command);
    return fixed
      ? narrow(command, checked, value).pipe(
          Effect.catch((drift) => narrow(command, fixed, value).pipe(Effect.mapError(() => drift))),
        )
      : narrow(command, checked, value);
  });
}

/** The port over the generated clients. The host provides the clients for one credential. */
export const apiLive: Layer.Layer<Api, never, BunnyClients> = Layer.effect(
  Api,
  Effect.gen(function* () {
    const clients = yield* Effect.context<BunnyClients>();

    return {
      run: (id, invocation) => {
        const command = findCommand(id);
        if (!command) return Effect.fail(new CommandInputError({ message: `No command "${id}". Run the generator.` }));

        return execute(command, invocation).pipe(Effect.provide(clients));
      },
    };
  }),
);

/** A recorded call to a fake API. */
export interface ApiCall {
  readonly command: string;
  readonly invocation: Invocation;
}

/** The port over a function. Each call is pushed onto `calls`, so a test can check what was asked. */
export const apiFake = (
  answer: (command: string, invocation: Invocation) => Effect.Effect<unknown, ApiError>,
  calls: Array<ApiCall> = [],
) =>
  Layer.succeed(Api, {
    run: (command, invocation) => {
      calls.push({ command, invocation });

      return answer(command, invocation);
    },
  });

/** A recorded answer, or a failure, for `apiInMemory`. */
export type MemoryAnswer = { readonly value: unknown } | { readonly fail: ApiFailure };

/**
 * The port over a map of answers, keyed `command id` (`scripts.get 12`) or
 * just `command`. A missing key is a 404. Each call's key is pushed onto
 * `keys`.
 */
export const apiInMemory = (answers: Readonly<Record<string, MemoryAnswer>>, keys: Array<string> = []) =>
  apiFake((command, invocation) => {
    const id = invocation.params.id;
    const key = id === undefined ? command : `${command} ${String(id)}`;
    keys.push(key);
    const answer = answers[key] ?? answers[command];
    if (!answer) return Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }));

    return "fail" in answer ? Effect.fail(answer.fail) : Effect.succeed(answer.value);
  });
