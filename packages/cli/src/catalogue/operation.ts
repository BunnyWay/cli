import {
  BunnyCore,
  type BunnyCoreService,
} from "@bunny.net/api-client-effect-core";
import {
  type ApiFailure,
  apiClient,
  type ClientFailure,
  type CredentialFailure,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Context, Data, Effect, Layer } from "effect";
import {
  type ApiCredential,
  accountAccess,
  BUNNY_API_URL,
} from "@/core/effect/credential.ts";
import { toValue } from "./enums.ts";
import type { CommandMeta, FieldMeta } from "./types.ts";

/** One generated client call; its input is assembled from the catalogue and checked by the client. */
export type Operation = (
  client: BunnyCoreService,
  input: unknown,
) => Effect.Effect<
  { readonly status: number; readonly value: unknown },
  ClientFailure
>;

export type Operations = Readonly<Record<string, Operation>>;

/** What was typed, by the API's name for each input. */
export interface Invocation {
  readonly params: Readonly<Record<string, unknown>>;
  readonly body: Readonly<Record<string, unknown>> | undefined;
}

/** The input a person gave does not make a request: a value missing or one that does not read. */
export class CatalogueInputError extends Data.TaggedError(
  "CatalogueInputError",
)<{
  readonly message: string;
  readonly hint?: string;
}> {}

/** The Core API client for this run, built when a command first calls it. */
export class CoreClient extends Context.Tag("@bunny.net/cli/CoreClient")<
  CoreClient,
  Effect.Effect<BunnyCoreService, CredentialFailure>
>() {}

export const coreClientLayer: Layer.Layer<
  CoreClient,
  never,
  ApiCredential | HttpClient.HttpClient
> = Layer.effect(
  CoreClient,
  apiClient(BunnyCore, accountAccess(BUNNY_API_URL)),
);

const coerce = (field: FieldMeta, value: unknown): unknown => {
  const named =
    field.enum && field.enumNames
      ? toValue(
          {
            values: field.enum as ReadonlyArray<number>,
            names: field.enumNames,
          },
          value,
        )
      : value;
  if (field.type === "array" && typeof named === "string") {
    return named.split(",").map((item) => item.trim());
  }
  if (field.format === "date-time" && typeof named === "string") {
    return new Date(named);
  }
  return named;
};

/** The `--flag` that sets an input, for a message about it. */
export const flagOf = (field: FieldMeta, kind: "path" | "query" | "body") =>
  kind === "path" ? `<${field.flag}>` : `--${field.flag}`;

/** Flat values in, the client's `{ path, query, body }` out; a missing required value fails naming its flag. */
export const buildInput = (
  meta: CommandMeta,
  invocation: Invocation,
): Effect.Effect<Record<string, unknown>, CatalogueInputError> =>
  Effect.gen(function* () {
    const path: Record<string, unknown> = {};
    const query: Record<string, unknown> = {};
    for (const param of meta.params) {
      const value = invocation.params[param.name];
      if (value === undefined) {
        if (param.required) {
          return yield* new CatalogueInputError({
            message: `Missing ${flagOf(param, meta.dx.positional?.includes(param.name) ? "path" : param.in)}.`,
            hint: `Run \`bunny ${meta.path.join(" ")} --help\` for usage.`,
          });
        }
        continue;
      }
      (param.in === "path" ? path : query)[param.name] = coerce(param, value);
    }
    const body: Record<string, unknown> = {};
    for (const field of meta.body?.fields ?? []) {
      const value = invocation.body?.[field.name];
      if (value === undefined) {
        if (field.required) {
          return yield* new CatalogueInputError({
            message: `Missing ${flagOf(field, meta.dx.positional?.includes(field.name) ? "path" : "body")}.`,
            hint: `Run \`bunny ${meta.path.join(" ")} --help\` for usage.`,
          });
        }
        continue;
      }
      body[field.name] = coerce(field, value);
    }
    return {
      ...(Object.keys(path).length > 0 ? { path } : {}),
      ...(Object.keys(query).length > 0 ? { query } : {}),
      ...(meta.body ? { body } : {}),
    };
  });

/** The request a command would send, for `--dry-run`: nothing secret is in it, the key travels in a header. */
export const describeRequest = (
  meta: CommandMeta,
  input: Record<string, unknown>,
) => {
  const path = (input.path ?? {}) as Record<string, unknown>;
  const url = new URL(
    meta.http.path.replace(/\{(\w+)\}/g, (_, name: string) =>
      encodeURIComponent(String(path[name])),
    ),
    BUNNY_API_URL,
  );
  for (const [key, value] of Object.entries(
    (input.query ?? {}) as Record<string, unknown>,
  )) {
    url.searchParams.set(
      key,
      value instanceof Date ? value.toISOString() : String(value),
    );
  }
  return {
    method: meta.http.method,
    url: url.toString(),
    ...(input.body === undefined ? {} : { body: input.body }),
  };
};

/** Run one generated operation, its failures as the kit's. */
export const call = (
  operations: Operations,
  id: string,
  input: Record<string, unknown>,
): Effect.Effect<
  unknown,
  ApiFailure | CredentialFailure | CatalogueInputError,
  CoreClient
> =>
  Effect.gen(function* () {
    const operation = operations[id];
    if (!operation) {
      return yield* new CatalogueInputError({
        message: `No operation for "${id}".`,
        hint: "Regenerate the catalogue.",
      });
    }
    const client = yield* yield* CoreClient;
    const answer = yield* withApiFailures(operation(client, input));
    return answer.value;
  });
