/**
 * Reaching the API from a command: the run's credential, the transport,
 * and `--verbose` tracing. Commands wrap their API work in `withApi`, so a
 * command that never calls the API (help, `--dry-run`, `search`) never
 * needs a key.
 */
import {
  accountLive,
  apiLive,
  apiPlanning,
  bodyWithheld,
  clientLayer,
  DEFAULT_TIMEOUT_SECONDS,
  type FilesPlan,
  filesLive,
  filesPlanning,
  makeFilesPlan,
  type Plan,
  type Retry,
  registryLive,
  withholdSecrets,
} from "@bunny.net/catalogue";
import { type LocalPlan, makeLocalPlan } from "@bunny.net/domain";
import { Console, Context, Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { optionalEnv } from "./config-file.ts";
import { type Credential, resolveCredential } from "./credentials.ts";
import { LocalEffects, RunCredential, withLocalPlan, withProgress } from "./local.ts";
import { remoteLive } from "./remote.ts";
import { timeoutFlag, verboseFlag } from "./settings.ts";
import { sqlLive } from "./sql.ts";
import { studioLive } from "./studio.ts";
import { terminalLive } from "./terminal.ts";

/** The HTTP transport. Fetch in real runs; tests swap in a fake API. */
export const Transport = Context.Reference<Layer.Layer<HttpClient.HttpClient>>("bunny/cli/Transport", {
  defaultValue: () => FetchHttpClient.layer,
});

/**
 * The per-request timeout in seconds when neither `--timeout` nor
 * BUNNYNET_TIMEOUT says: the catalogue's default. Tests set 0, since their
 * clock moves instantly and a timeout raced against a request would fire at once.
 */
export const DefaultTimeout = Context.Reference<number>("bunny/cli/DefaultTimeout", {
  defaultValue: () => DEFAULT_TIMEOUT_SECONDS,
});

/** This run's per-request timeout in milliseconds: `--timeout`, BUNNYNET_TIMEOUT, else the default. 0 is none. */
export const requestTimeout = Effect.gen(function* () {
  const flag = yield* timeoutFlag;
  const env = Number(yield* optionalEnv("BUNNYNET_TIMEOUT"));
  const seconds = Option.isSome(flag) ? flag.value : Number.isFinite(env) && env >= 0 ? env : yield* DefaultTimeout;

  return Math.max(0, seconds) * 1000;
});

const seconds = (millis: number) => (millis < 1000 ? `${millis}ms` : `${(millis / 1000).toFixed(1)}s`);

/** A retry, for `--verbose`: what came back, and how long until the next try. */
const traceRetry = (retry: Retry) =>
  Console.error(
    `↻ ${retry.method} ${retry.url}: ${/^\d+$/.test(retry.reason) ? `answered ${retry.reason}` : retry.reason}, retry ${retry.attempt} of ${retry.retries} in ${seconds(retry.delay)}`,
  );

const MAX_TRACE = 2_000;

/** A body for the trace: JSON with secrets withheld, cut short. Never raw text that might hold one. */
const traceBody = (text: string | undefined) => {
  if (!text) return undefined;
  try {
    const shown = JSON.stringify(withholdSecrets(JSON.parse(text)));

    return shown.length > MAX_TRACE ? `${shown.slice(0, MAX_TRACE)}… (${shown.length} chars)` : shown;
  } catch {
    return `<${text.length} chars, not JSON>`;
  }
};

const requestText = (body: { readonly _tag: string }) => {
  if (body._tag !== "Uint8Array") return undefined;
  const bytes = body as unknown as { readonly text?: string; readonly body: Uint8Array };

  return bytes.text ?? new TextDecoder().decode(bytes.body);
};

/** Logs each request and response on stderr. Credentials are headers, which are never printed. */
const traced = (client: HttpClient.HttpClient) =>
  client.pipe(
    // The request first, so it shows even when no answer comes.
    HttpClient.tapRequest((request) => {
      const sent = bodyWithheld(request.method, request.url) ? "<withheld>" : traceBody(requestText(request.body));

      return Console.error([`→ ${request.method} ${request.url}`, ...(sent ? [`  ${sent}`] : [])].join("\n"));
    }),
    HttpClient.transformResponse((effect) =>
      Effect.gen(function* () {
        const started = Date.now();
        const response = yield* effect;
        const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
        const received = traceBody(text);
        yield* Console.error(
          [`← ${response.status} in ${Date.now() - started}ms`, ...(received ? [`  ${received}`] : [])].join("\n"),
        );
        // The body was read for the trace; hand the client a fresh copy.
        const empty = text === "" || response.status === 204 || response.status === 304;

        return HttpClientResponse.fromWeb(
          response.request,
          new Response(empty ? null : text, {
            status: response.status,
            headers: response.headers as Record<string, string>,
          }),
        );
      }),
    ),
  );

/** The run's transport: Fetch (or a test's fake), traced under `--verbose`. */
const transport = Effect.gen(function* () {
  const base = yield* Transport;
  if (!(yield* verboseFlag)) return base;

  const tracedLayer: Layer.Layer<HttpClient.HttpClient> = Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, traced),
  ).pipe(Layer.provide(base));

  return tracedLayer;
});

/** The clients for one credential, with `--verbose` saying where the key came from (never the key). */
export const credentialLayer = (credential: Credential) =>
  Effect.gen(function* () {
    if (yield* verboseFlag) {
      yield* Console.error(
        `Using the API key from ${credential.source}${credential.baseUrl ? `, API at ${credential.baseUrl}` : ""}`,
      );
    }

    // The generated clients, the `Api`, `Files`, `Registry` and `Account` ports over them for everything above the generated layer,
    // the local ports (a probe goes through the same transport, so `--verbose` shows it too), and `Sql`,
    // which makes its database tokens through this `Api`, the live one even in a dry run.
    // The key reaches a program only when it asks for it on stdin (`docker login`), through `RunCredential`.
    return Layer.provideMerge(
      Layer.mergeAll(
        Layer.provideMerge(sqlLive, apiLive),
        filesLive,
        registryLive,
        accountLive,
        terminalLive,
        remoteLive,
        Layer.provideMerge(studioLive, apiLive),
        yield* LocalEffects,
      ),
      Layer.merge(
        clientLayer(credential.apiKey, {
          ...(credential.baseUrl ? { baseUrl: credential.baseUrl } : {}),
          http: yield* transport,
          resilience: {
            timeout: yield* requestTimeout,
            ...((yield* verboseFlag) ? { onRetry: traceRetry } : {}),
          },
        }),
        Layer.succeed(RunCredential, credential.apiKey),
      ),
    );
  });

/** The clients for this run's credential. */
export const apiLayer = (fallback?: Parameters<typeof resolveCredential>[0]) =>
  Effect.flatMap(resolveCredential(fallback), credentialLayer);

/** Run API work with one credential's clients, whatever this run would otherwise use (`bunny login` checking a new key). */
export const withCredential = <A, E, R>(credential: Credential, effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(credentialLayer(credential), (layer) => Effect.provide(effect, layer));

/**
 * Run work that needs this machine but no credential (`bunny login` opening
 * a browser): the run's local ports, a probe over its transport.
 */
export const withLocalEffects = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const local = (yield* LocalEffects).pipe(Layer.provide(yield* transport));
    return yield* Effect.provide(withProgress(effect), local);
  });

/**
 * Run API work for `--dry-run`: reads reach the API as usual, writes are
 * recorded in `plan` and never sent; local effects are recorded in `local`
 * (programs that change nothing still run), and nothing is waited for.
 * The credential is needed for the reads.
 */
export const withPlan = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  plan: Plan,
  files: FilesPlan = makeFilesPlan(),
  local: LocalPlan = makeLocalPlan(),
  fallback?: Parameters<typeof resolveCredential>[0],
) =>
  Effect.flatMap(apiLayer(fallback), (layer) =>
    withLocalPlan(effect, local).pipe(
      Effect.provide(Layer.mergeAll(apiPlanning(plan), filesPlanning(files))),
      Effect.provide(layer),
    ),
  );

/**
 * Run API work with the run's clients, the `Api` and `Files` ports and the
 * local ones, and progress on stderr. The credential is resolved here, not before.
 */
export const withApi = <A, E, R>(effect: Effect.Effect<A, E, R>, fallback?: Parameters<typeof resolveCredential>[0]) =>
  Effect.flatMap(apiLayer(fallback), (layer) => Effect.provide(withProgress(effect), layer));
