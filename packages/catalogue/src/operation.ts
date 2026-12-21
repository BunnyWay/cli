import { BunnyCompute } from "@bunny.net/api-client-effect-v4-compute";
import { BunnyCore } from "@bunny.net/api-client-effect-v4-core";
import { BunnyDatabase } from "@bunny.net/api-client-effect-v4-database";
import { BunnyMagicContainers } from "@bunny.net/api-client-effect-v4-magic-containers";
import {
  type BunnyClientError,
  BunnyCredentials,
  type BunnyResponseError,
} from "@bunny.net/api-client-effect-v4-runtime";
import { Context, Effect, Layer, Option, type Redacted, Ref, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Catalogue, type CommandMeta } from "./catalogue.ts";
import { type ClientInput, decodeInput, toClientInput } from "./codec.ts";
import { type ApiFailure, present, toApiFailure } from "./failures.ts";
import { operations } from "./generated/operations.ts";
import { responseSchemas } from "./generated/responses.ts";
import { clientMethod, genericApi, irResponseSchema, sendGeneric } from "./generic.ts";
import { CommandInputError, type Invocation } from "./input.ts";
import { type Resilience, resilient } from "./resilience.ts";

type ClientFailure = BunnyClientError | BunnyResponseError<{ readonly status: number; readonly value: unknown }>;

/** Everything `execute` can fail with. */
export type BunnyFailure = ApiFailure;

/** One generated client call, and which client runs it. `input` is validated by the client. */
export interface Operation {
  readonly client: "core" | "compute" | "database" | "containers";
  readonly run: (
    // biome-ignore lint/suspicious/noExplicitAny: each entry is typed against its own client in the generated file
    client: any,
    input: unknown,
  ) => Effect.Effect<{ readonly status: number; readonly value: unknown }, ClientFailure>;
}

export type Operations = Record<string, Operation>;

export const BASE_URL = "https://api.bunny.net";

export interface ClientOptions {
  /**
   * Another host for the core, compute and Magic Containers APIs (staging): Magic Containers is at its
   * `/mc` path. The database API keeps its own.
   */
  readonly baseUrl?: string;
  /** The transport. Fetch by default; the CLI wraps it for `--verbose`, tests swap in a fake API. */
  readonly http?: Layer.Layer<HttpClient.HttpClient>;
  /**
   * Retries and the per-request timeout (`resilience.ts`), over whichever
   * transport. Left out, the defaults; every client built here has them.
   */
  readonly resilience?: Partial<Resilience>;
}

/** The options the clients were built with, so a call can rebuild one around its own transport. */
export class ClientSettings extends Context.Service<ClientSettings, { readonly baseUrl?: string }>()(
  "@bunny.net/catalogue/ClientSettings",
) {}

/** Magic Containers' options: its own server, or the `/mc` path of another host. */
const containersSettings = (settings: { readonly baseUrl?: string }) =>
  settings.baseUrl ? { baseUrl: `${settings.baseUrl.replace(/\/$/, "")}/mc` } : {};

/** Bunny Database's options: the `/database` path of another host (`BUNNYNET_API_URL`), as its own server has. */
const databaseSettings = (settings: { readonly baseUrl?: string }) =>
  settings.baseUrl ? { baseUrl: `${settings.baseUrl.replace(/\/$/, "")}/database` } : {};

/** Every generated client for one credential. The CLI builds it once, the HTTP MCP server once per request. */
export const clientLayer = (apiKey: string | Redacted.Redacted<string>, options: ClientOptions = {}) => {
  const core = options.baseUrl ? { baseUrl: options.baseUrl } : {};

  return Layer.mergeAll(
    BunnyCore.layer(core),
    BunnyCompute.layer(core),
    BunnyDatabase.layer(databaseSettings(core)),
    BunnyMagicContainers.layer(containersSettings(core)),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        BunnyCredentials.layer(apiKey),
        Layer.effect(
          HttpClient.HttpClient,
          Effect.map(HttpClient.HttpClient, (client) => resilient(client, options.resilience)),
        ).pipe(Layer.provide(options.http ?? FetchHttpClient.layer)),
        Layer.succeed(ClientSettings, core),
      ),
    ),
  );
};

export type BunnyClients = BunnyCore | BunnyCompute | BunnyDatabase | BunnyMagicContainers;

const service = (client: Operation["client"]): Effect.Effect<unknown, never, BunnyClients> =>
  Effect.gen(function* () {
    if (client === "compute") return yield* BunnyCompute;
    if (client === "database") return yield* BunnyDatabase;
    if (client === "containers") return yield* BunnyMagicContainers;

    return yield* BunnyCore;
  });

/**
 * A client whose transport keeps the response text, for an operation whose
 * spec declares no body on success while the API sends one (`POST /pullzone`).
 * The generated client never reads such a body, so reading it here is safe.
 */
const capturing = (client: Operation["client"], captured: Ref.Ref<string | undefined>) =>
  Effect.gen(function* () {
    const http = yield* Effect.serviceOption(HttpClient.HttpClient);
    const credentials = yield* Effect.serviceOption(BunnyCredentials);
    // Clients provided some other way (a test's fake) are used as they are.
    if (Option.isNone(http) || Option.isNone(credentials)) return yield* service(client);
    const settings = Option.getOrElse(yield* Effect.serviceOption(ClientSettings), () => ({}));
    const tapped = http.value.pipe(
      HttpClient.tap((response) =>
        response.status >= 200 && response.status < 300
          ? response.text.pipe(
              Effect.flatMap((text) => Ref.set(captured, text)),
              Effect.ignore,
            )
          : Effect.void,
      ),
    );
    const provide = <A, E>(make: Effect.Effect<A, E, HttpClient.HttpClient | BunnyCredentials>) =>
      make.pipe(
        Effect.provideService(HttpClient.HttpClient, tapped),
        Effect.provideService(BunnyCredentials, credentials.value),
      );
    if (client === "compute") return yield* provide(BunnyCompute.make(settings));
    if (client === "database") return yield* provide(BunnyDatabase.make(databaseSettings(settings)));
    if (client === "containers") return yield* provide(BunnyMagicContainers.make(containersSettings(settings)));

    return yield* provide(BunnyCore.make(settings));
  });

const parsed = (text: string | undefined) => {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** Decode an invocation and split it into the client's input. */
export const buildInput = (command: CommandMeta, invocation: Invocation) =>
  Effect.map(decodeInput(command, invocation), (decoded) => toClientInput(command, decoded));

/** The request a command would send, for `--dry-run`. */
export const describeRequest = (command: CommandMeta, input: ClientInput) => {
  const path = (input.path ?? {}) as Record<string, unknown>;
  const url = new URL(
    command.httpPath.replace(/\{(\w+)\}/g, (_, name: string) => String(path[name])),
    command.server ?? Catalogue.apis?.[command.client]?.baseUrl ?? BASE_URL,
  );
  for (const [key, value] of Object.entries((input.query ?? {}) as Record<string, unknown>)) {
    url.searchParams.set(key, value instanceof Date ? value.toISOString() : String(value));
  }

  const bytes = input.body instanceof Uint8Array ? `<${input.body.byteLength} bytes>` : undefined;
  const key = Catalogue.apis?.[command.client]?.key;

  return {
    method: command.method,
    url: url.toString(),
    body: bytes ?? input.body,
    // Said, never shown: the key is only read when the request is sent.
    ...(key && !command.anonymous ? { credential: key.description } : {}),
  };
};

/** Send already-decoded input through the generated client. Returns the response value. */
export const send: (
  command: CommandMeta,
  input: ClientInput,
) => Effect.Effect<unknown, ApiFailure | CommandInputError, BunnyClients> = Effect.fn("bunny.send")(function* (
  command: CommandMeta,
  input: ClientInput,
) {
  // An API without a generated client: the generic executor, with a per-resource key read through `execute`.
  const generic = genericApi(command);
  if (generic) return yield* sendGeneric(command, generic, input, execute);
  // A body the spec leaves out (`undeclaredRequestBodies`), which the generated client can't send: the
  // generic executor sends it, with the account key as the client would, at the run's API host.
  if (command.body?.contentType) {
    const settings = Option.getOrUndefined(yield* Effect.serviceOption(ClientSettings));
    const api = Catalogue.apis?.[command.client];
    const contentType = command.body.contentType;
    // A text body read from a file arrives as bytes: sent as its text, not `1,2,3`.
    const body =
      input.body instanceof Uint8Array && contentType.startsWith("text/")
        ? new TextDecoder().decode(input.body)
        : input.body;
    return yield* sendGeneric(
      command,
      {
        baseUrl: settings?.baseUrl ?? api?.baseUrl ?? BASE_URL,
        auth: { in: "header", name: "AccessKey" },
      },
      { ...input, body },
      execute,
    );
  }
  const operation = (operations as Operations)[command.id];
  if (!operation) {
    return yield* new CommandInputError({ message: `No operation for "${command.id}". Run the generator.` });
  }
  // The answer's text is kept: for a body the spec leaves out, and for one the client's own Schema
  // rejects, which the IR's (the spec with the overlay's fixes) may still accept.
  const captured = yield* Ref.make<string | undefined>(undefined);
  const client = yield* capturing(operation.client, captured);
  const sent = yield* operation.run(client, input).pipe(
    // A success with a 2xx the spec doesn't list (200 where it says 201) is still that success: its body
    // is read as the documented one's.
    Effect.catchIf(
      (error) => {
        const unexpected = error as { readonly _tag?: string; readonly status?: number };
        return (
          unexpected._tag === "BunnyUnexpectedStatusError" &&
          typeof unexpected.status === "number" &&
          unexpected.status >= 200 &&
          unexpected.status < 300
        );
      },
      (error) =>
        Effect.gen(function* () {
          const body = (error as { readonly body?: unknown }).body;
          const schema =
            (responseSchemas as Readonly<Record<string, Schema.Top>>)[command.id] ?? irResponseSchema(command);
          if (!schema || body === undefined || body === "") return { value: body };
          return {
            value: yield* Schema.decodeUnknownEffect(schema as Schema.Decoder<unknown>)(body).pipe(
              Effect.catch(() =>
                irResponseSchema(command)
                  ? Schema.decodeUnknownEffect(irResponseSchema(command) as Schema.Decoder<unknown>)(body)
                  : Effect.fail(undefined),
              ),
              Effect.mapError(() => error),
            ),
          };
        }),
    ),
    Effect.catchIf(
      (error) => (error as { readonly _tag?: string })._tag === "BunnyDecodeError",
      (error) =>
        Effect.gen(function* () {
          const schema = irResponseSchema(command);
          const text = parsed(yield* Ref.get(captured));
          if (!schema || text === undefined) return yield* Effect.fail(error);
          return {
            value: yield* Schema.decodeUnknownEffect(schema as Schema.Decoder<unknown>)(text).pipe(
              Effect.mapError(() => error),
            ),
          };
        }),
    ),
    Effect.mapError((error) => toApiFailure(error, clientMethod(command.operationId))),
  );

  return command.undeclaredBody && sent.value === undefined ? parsed(yield* Ref.get(captured)) : sent.value;
});

/** Decode, then send: one catalogue command, end to end. */
export const execute = (
  command: CommandMeta,
  invocation: Invocation,
): Effect.Effect<unknown, ApiFailure | CommandInputError, BunnyClients> =>
  Effect.flatMap(buildInput(command, invocation), (input) => send(command, input));

/**
 * A one-line, secret-free message for any failure `execute` can produce,
 * plus `details`: the raw error body, for callers that show more.
 */
export const describeFailure = (error: BunnyFailure | CommandInputError): { message: string; details?: unknown } => ({
  message: present(error).document.error,
  ...(error._tag === "ApiRejected" && error.body !== undefined ? { details: error.body } : {}),
});
