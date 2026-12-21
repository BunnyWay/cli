/**
 * A raw request: `bunny api GET /pullzone`, for what no command covers yet.
 *
 * It goes through the same runtime executor as the generated clients and
 * the generic one, with the run's credential and `HttpClient`: the key is
 * sent the way every bunny.net request sends it (`AccessKey`, never shown),
 * `--verbose` traces it with secrets withheld, and a failure is the same
 * `ApiFailure` every command fails with. No fetch of its own, no auth of its own.
 *
 * Only the CLI offers it. MCP doesn't: a raw request skips everything that
 * keeps an agent safe (tool groups, hidden operations, secrets kept out of
 * answers, destructive hints per operation).
 */
import {
  BunnyCredentials,
  executeOperation,
  type HttpMethod,
  type OperationDescriptor,
  type ResponseSpec,
} from "@bunny.net/api-client-effect-v4-runtime";
import { Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Catalogue, type CommandMeta } from "./catalogue.ts";
import { ApiInputRejected, NotLoggedIn, toApiFailure } from "./failures.ts";
import { BASE_URL, ClientSettings } from "./operation.ts";

export const RAW_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type RawMethod = (typeof RAW_METHODS)[number];

export interface RawRequest {
  readonly method: RawMethod;
  /** A path on the API, with a query string if it has one: `/pullzone?page=2`. */
  readonly path: string;
  readonly body?: unknown;
}

/** The name failures and traces use for it: `GET /pullzone`. */
const operationOf = (request: Pick<RawRequest, "method" | "path">) => `${request.method} ${request.path}`;

/** The path as a URL on the API, or a failure for one that would leave it (`//evil.example`, a full URL). */
export const rawUrl = (request: Pick<RawRequest, "method" | "path">, baseUrl = BASE_URL) =>
  Effect.suspend(() => {
    const base = new URL(baseUrl);
    const path = request.path.startsWith("/") ? request.path : `/${request.path}`;
    const url = URL.parse(path, base);
    // The key goes to the API's host only, never wherever a path could point.
    return url && url.origin === base.origin && !path.startsWith("//")
      ? Effect.succeed(url)
      : Effect.fail(
          new ApiInputRejected({
            operation: operationOf(request),
            detail: `the path must be one on ${base.origin}, like /pullzone`,
          }),
        );
  });

/** The run's API origin: `--api-url`/the profile's, else api.bunny.net. */
const baseUrl = Effect.map(Effect.serviceOption(ClientSettings), (settings) =>
  Option.getOrElse(
    Option.flatMap(settings, (each) => Option.fromNullishOr(each.baseUrl)),
    () => BASE_URL,
  ),
);

/** The URL a request goes to, for `--dry-run`: no credential needed, nothing sent. */
export const describeRaw = (request: RawRequest, base = BASE_URL) =>
  Effect.map(rawUrl(request, base), (url) => ({
    method: request.method,
    url: url.href,
    ...(request.body !== undefined ? { body: request.body } : {}),
  }));

const pattern = (command: CommandMeta) =>
  new RegExp(`^${command.httpPath.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{\w+\\?\}/g, "[^/]+")}/?$`);

/** The API's own origin: a command on another host (logs, Stream) isn't what a path here reaches. */
const onApi = (command: CommandMeta) =>
  new URL(command.server ?? Catalogue.apis?.[command.client]?.baseUrl ?? BASE_URL).origin === new URL(BASE_URL).origin;

/** Commands on the API, the most literal paths first, so `/pullzone/{id}/stats` isn't taken for `/pullzone/{id}`. */
const patterns = Catalogue.commands
  .filter(onApi)
  .map((command) => ({ command, path: pattern(command), wild: (command.httpPath.match(/\{/g) ?? []).length }))
  .sort((a, b) => a.wild - b.wild);

/** The command that sends this request, if one does: worth a mention, since a command checks its input and shapes its answer. */
export const commandForRaw = (request: Pick<RawRequest, "method" | "path">): CommandMeta | undefined => {
  const path = URL.parse(request.path, BASE_URL)?.pathname;
  if (!path) return undefined;

  return patterns.find(({ command, path: re }) => command.method.toUpperCase() === request.method && re.test(path))
    ?.command;
};

const text = {
  schema: Schema.String as unknown as Schema.Codec<unknown, unknown, never, never>,
  kind: "text",
} as const;
const SUCCESS: ResponseSpec = Object.fromEntries(
  ["200", "201", "202", "203", "204", "205", "206"].map((status) => [status, text]),
);
/** Any other status is the API's error, its body read as JSON when it is. */
const ERROR: ResponseSpec = {
  default: { schema: Schema.Unknown as Schema.Codec<unknown, unknown, never, never>, kind: "empty" },
};

const Input = Schema.Struct({
  query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  body: Schema.optionalKey(Schema.Unknown),
});

/** A body as the API sent it: JSON when it is, else its text; nothing for an empty one. */
const parsed = (body: unknown) => {
  if (typeof body !== "string" || body === "") return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body;
  }
};

/** Send it with the run's credential and transport, and answer with the status and the body. */
export const sendRaw = (request: RawRequest) =>
  Effect.gen(function* () {
    const operation = operationOf(request);
    const http = yield* Effect.serviceOption(HttpClient.HttpClient);
    const credentials = yield* Effect.serviceOption(BunnyCredentials);
    if (Option.isNone(credentials)) return yield* new NotLoggedIn({ operation });
    if (Option.isNone(http)) return yield* Effect.die(new Error(`No HttpClient to send ${operation} with`));
    const url = yield* rawUrl(request, yield* baseUrl);
    const descriptor: OperationDescriptor<ResponseSpec, ResponseSpec> = {
      name: operation,
      method: request.method as HttpMethod,
      path: url.pathname,
      baseUrl: url.origin,
      security: { type: "apiKey", in: "header", name: "AccessKey" },
      input: Input as unknown as OperationDescriptor<ResponseSpec, ResponseSpec>["input"],
      success: SUCCESS,
      error: ERROR,
    };
    const query = Object.fromEntries(url.searchParams);
    const sent = yield* executeOperation(
      { http: http.value, credentials: credentials.value, options: {} },
      descriptor,
      {
        ...(Object.keys(query).length > 0 ? { query } : {}),
        ...(request.body !== undefined ? { body: request.body } : {}),
      },
    ).pipe(Effect.mapError((error) => toApiFailure(error, operation)));

    return { status: Number(sent.status), body: parsed(sent.value) };
  });
