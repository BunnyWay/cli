/**
 * The generic executor: runs a command of an API that has no generated
 * Effect client (Stream, today), straight from the IR.
 *
 * It builds the operation descriptor a generated client would have (method,
 * path, base URL, how the key is sent) and hands it to the same runtime
 * executor the generated clients use, so requests, credential redaction and
 * failures are the same. The answer is decoded with the JSON Schema the IR
 * carries for it, so a body that doesn't fit the spec is drift here too.
 *
 * An API can take a key per resource instead of the account key (a video
 * library's API key). The IR says where it's read (`apis.<client>.key`):
 * it's fetched once per resource with the account key, kept `Redacted`, and
 * sent in place of the account key. A 401 with a remembered key reads it
 * again, once, in case it was rotated.
 */
import {
  BunnyCredentials,
  type BunnyCredentialsShape,
  BunnyDecodeError,
  executeOperation,
  type HttpMethod,
  type OperationDescriptor,
  type ResponseSpec,
} from "@bunny.net/api-client-effect-v4-runtime";
import type { ApiMeta, ResourceKey } from "@bunny.net/ir";
import { Effect, JsonSchema, Option, Redacted, Schema, SchemaRepresentation } from "effect";
import { HttpClient } from "effect/http";
import { Catalogue, type CommandMeta, findCommand } from "./catalogue.ts";
import type { ClientInput } from "./codec.ts";
import { ApiDrift, type ApiFailure, ApiInputRejected, ApiRejected, NotLoggedIn, toApiFailure } from "./failures.ts";
import { idSchemas } from "./generated/ids.ts";
import type { CommandInputError, Invocation } from "./input.ts";

type Codec = Schema.Codec<unknown, unknown, never, never>;

/** The API a command belongs to, when no generated client runs it. */
export const genericApi = (command: CommandMeta): ApiMeta | undefined => {
  const api = Catalogue.apis?.[command.client];

  return api && !api.clientPackage ? api : undefined;
};

/** The name errors use for an operation, as the generated clients do: `Video_List` → `videoList`. */
export const clientMethod = (operationId: string) => {
  const joined = operationId.replace(/_/g, "");

  return joined.charAt(0).toLowerCase() + joined.slice(1);
};

const decoders = new Map<string, Codec>();

/** The command's success body as an Effect Schema, built once from the IR's JSON Schema. */
export const genericResponseSchema = (command: CommandMeta): Schema.Top | undefined =>
  genericApi(command) ? decoderFor(command) : undefined;

/**
 * The command's success body as the IR describes it: the spec with the overlay's
 * fixes (`undeclaredNulls`), which a generated client's own Schema doesn't have.
 */
export const irResponseSchema = (command: CommandMeta): Codec | undefined => decoderFor(command);

const decoderFor = (command: CommandMeta): Codec | undefined => {
  const schema = command.response?.schema;
  if (!schema) return undefined;
  const cached = decoders.get(command.id);
  if (cached) return cached;
  const built = SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(schema)) as Codec;
  decoders.set(command.id, built);

  return built;
};

/** Dates as the wire sends them. The input codec decodes ISO strings to `Date`. */
const wire = (record: Readonly<Record<string, unknown>> | undefined) =>
  record
    ? Object.fromEntries(
        Object.entries(record).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]),
      )
    : undefined;

const Input = Schema.Struct({
  path: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  query: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  body: Schema.optionalKey(Schema.Unknown),
});

const json = { schema: Schema.Unknown as Codec, kind: "json" } as const;
const SUCCESS: ResponseSpec = {
  "200": json,
  "201": json,
  "202": json,
  "204": { schema: Schema.Unknown as Codec, kind: "empty" },
};
/** Any other status is the API's error; its body is read, parsed when it's JSON. */
const ERROR: ResponseSpec = { default: { schema: Schema.Unknown as Codec, kind: "empty" } };

const descriptor = (command: CommandMeta, api: ApiMeta): OperationDescriptor<ResponseSpec, ResponseSpec> => ({
  name: clientMethod(command.operationId),
  method: command.method as HttpMethod,
  path: command.httpPath,
  // `httpPath` already carries the server's path (`/database/...`), so only the origin is added.
  baseUrl: new URL(command.server ?? api.baseUrl).origin,
  ...(api.auth && !command.anonymous ? { security: { type: "apiKey", ...api.auth } as const } : {}),
  input: Input as unknown as OperationDescriptor<ResponseSpec, ResponseSpec>["input"],
  ...(command.body?.contentType ? { contentType: command.body.contentType } : {}),
  success: SUCCESS,
  error: ERROR,
});

/**
 * Per-resource keys read so far, per account credential: an MCP server over
 * HTTP serves several accounts, and one's library keys are never another's.
 */
const remembered = new WeakMap<BunnyCredentialsShape, Map<string, Redacted.Redacted<string>>>();

/** Reads a resource's key with the account key: runs `key.from` through the generated clients. */
export type ReadKey<R> = (
  command: CommandMeta,
  invocation: Invocation,
) => Effect.Effect<unknown, ApiFailure | CommandInputError, R>;

/** A resource id checked against the brand the key is read by. */
const brandedId = (operation: string, key: ResourceKey, value: unknown) => {
  const schema = idSchemas[key.brand] as Codec | undefined;
  if (!schema) return Effect.die(new Error(`No id brand ${key.brand}: run pnpm generate`));

  return Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => new ApiInputRejected({ operation, detail: `${key.param} isn't a ${key.brand}` })),
  );
};

const resourceKey = <R>(
  client: string,
  key: ResourceKey,
  id: unknown,
  account: BunnyCredentialsShape,
  readKey: ReadKey<R>,
  fresh: boolean,
) =>
  Effect.gen(function* () {
    const cache = remembered.get(account) ?? new Map<string, Redacted.Redacted<string>>();
    remembered.set(account, cache);
    const slot = `${client}:${String(id)}`;
    const known = cache.get(slot);
    if (known && !fresh) return { key: known, remembered: true };
    const from = findCommand(key.from);
    if (!from) return yield* new ApiDrift({ operation: key.from, status: 0, detail: "the IR has no such command" });
    const answer = yield* readKey(from, { params: { [key.fromParam]: id } });
    const value = (answer as Record<string, unknown> | undefined)?.[key.field];
    if (typeof value !== "string" || value === "") {
      return yield* new ApiDrift({
        operation: clientMethod(from.operationId),
        status: 200,
        detail: `no ${key.field}: can't read ${key.description}`,
      });
    }
    const redacted = Redacted.make(value);
    cache.set(slot, redacted);

    return { key: redacted, remembered: false };
  });

/** Send already-decoded input to an API without a generated client. */
export const sendGeneric = <R>(command: CommandMeta, api: ApiMeta, input: ClientInput, readKey: ReadKey<R>) =>
  Effect.gen(function* () {
    const operation = clientMethod(command.operationId);
    const http = yield* Effect.serviceOption(HttpClient.HttpClient);
    const account = yield* Effect.serviceOption(BunnyCredentials);
    if (Option.isNone(account)) return yield* new NotLoggedIn({ operation });
    if (Option.isNone(http)) return yield* Effect.die(new Error(`No HttpClient to send ${command.id} with`));
    const op = descriptor(command, api);
    const request = {
      ...(input.path ? { path: wire(input.path) } : {}),
      ...(input.query ? { query: wire(input.query) } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
    };

    const key = api.key && !command.anonymous ? api.key : undefined;
    // The resource's id, as its brand (`VideoLibraryId`): the same one `key.from` reads the key by.
    const resource = key ? yield* brandedId(operation, key, input.path?.[key.param]) : undefined;
    const keyFor = (fresh: boolean) =>
      key ? resourceKey(command.client, key, resource, account.value, readKey, fresh) : Effect.succeed(undefined);
    const call = (derived: { readonly key: Redacted.Redacted<string> } | undefined) =>
      executeOperation(
        { http: http.value, credentials: derived ? { accessKey: derived.key } : account.value, options: {} },
        op,
        request,
      ).pipe(Effect.mapError((error) => toApiFailure(error, operation)));

    const derived = yield* keyFor(false);
    const sent = yield* call(derived).pipe(
      // A remembered key that's refused may have been rotated since: read it again, once.
      Effect.catchIf(
        (error): error is ApiRejected =>
          error instanceof ApiRejected && error.status === 401 && derived?.remembered === true,
        () => Effect.flatMap(keyFor(true), call),
      ),
    );
    const decoder = decoderFor(command);
    if (decoder && sent.value !== undefined) {
      yield* Schema.decodeUnknownEffect(decoder)(sent.value).pipe(
        Effect.mapError((cause) =>
          toApiFailure(new BunnyDecodeError({ operation, status: sent.status, cause }), operation),
        ),
      );
    }

    // The answer as sent: decoding only checks it, so fields the spec doesn't know yet stay visible.
    return sent.value;
  });
