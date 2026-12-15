import {
  type ApiFailure,
  type ClientFailure,
  type CredentialFailure,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Data, Effect } from "effect";
import { BUNNY_API_URL } from "@/core/effect/credential.ts";
import { operations } from "@/generated/catalogue/operations.ts";
import { type ApiName, Clients } from "./clients.ts";

/** Where each API answers, for `--dry-run`. */
const API_URLS: Readonly<Record<ApiName, string>> = {
  core: BUNNY_API_URL,
  compute: BUNNY_API_URL,
  "magic-containers": `${BUNNY_API_URL}/mc`,
  database: `${BUNNY_API_URL}/database`,
};

import { toValue } from "./enums.ts";
import type { CommandMeta, FieldMeta } from "./types.ts";

/** One generated client call, on the API it belongs to; its input is assembled from the catalogue and checked by the client. */
export interface Operation {
  readonly api: ApiName;
  readonly run: (
    client: any,
    input: unknown,
  ) => Effect.Effect<
    { readonly status: number; readonly value: unknown },
    ClientFailure
  >;
}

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
    `${API_URLS[meta.api]}${meta.http.path.replace(/\{(\w+)\}/g, (_, name: string) => encodeURIComponent(String(path[name])))}`,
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
/** Call one catalogue operation by id with its input as the client takes it: `{ path, query, body }`. Hand-written commands call the API this way too. */
export const call = (
  id: string,
  input: Record<string, unknown> = {},
): Effect.Effect<
  unknown,
  ApiFailure | CredentialFailure | CatalogueInputError,
  Clients
> =>
  Effect.gen(function* () {
    const operation = operations[id];
    if (!operation) {
      return yield* new CatalogueInputError({
        message: `No operation for "${id}". Name it in the overlay and regenerate.`,
      });
    }
    const client = yield* Effect.flatMap(Clients, (clients) =>
      clients.get(operation.api),
    );
    const answer = yield* withApiFailures(operation.run(client, input));
    return answer.value;
  });
