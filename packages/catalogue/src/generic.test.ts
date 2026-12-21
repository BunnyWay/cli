/**
 * Per-resource keys over a long-lived client (the MCP server): read once per
 * library and account, and read again when a remembered one is refused.
 */
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { describe, expect, test } from "vitest";
import { findCommand } from "./catalogue.ts";
import { clientLayer, execute } from "./operation.ts";

const list = findCommand("stream.videos.list");
if (!list) throw new Error("No stream.videos.list: run pnpm generate");

/** A fake bunny.net: library 42's key is `key-<n>`, rotated by `rotate()`; Stream accepts only the current one. */
const fakeApi = () => {
  let generation = 1;
  const sent: Array<string> = [];
  const layer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) =>
      Effect.sync(() => {
        const key = (request.headers as Record<string, string>).accesskey;
        sent.push(`${url.host}${url.pathname} ${key}`);
        const answer = url.host.startsWith("video.")
          ? key === `key-${generation}`
            ? { status: 200, body: { totalItems: 0, currentPage: 1, itemsPerPage: 100, items: [] } }
            : { status: 401, body: { message: "Unauthorized" } }
          : { status: 200, body: { Id: 42, ApiKey: `key-${generation}` } };

        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(answer.body), {
            status: answer.status,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    ),
  );

  return { layer, sent, rotate: () => generation++ };
};

describe("per-resource keys", () => {
  test("read once per library, and again when the remembered one is refused", async () => {
    const api = fakeApi();
    const clients = clientLayer("account", { http: api.layer });
    const call = execute(list, { params: { libraryId: 42 } });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* call;
        yield* call;
        api.rotate();
        yield* call;
      }).pipe(Effect.provide(clients)),
    );
    expect(api.sent).toEqual([
      "api.bunny.net/videolibrary/42 account",
      "video.bunnycdn.com/library/42/videos key-1",
      "video.bunnycdn.com/library/42/videos key-1",
      "video.bunnycdn.com/library/42/videos key-1",
      "api.bunny.net/videolibrary/42 account",
      "video.bunnycdn.com/library/42/videos key-2",
    ]);
  });

  test("one account's library keys are never used for another's", async () => {
    const api = fakeApi();
    const call = execute(list, { params: { libraryId: 42 } });
    await Effect.runPromise(call.pipe(Effect.provide(clientLayer("account-a", { http: api.layer }))));
    await Effect.runPromise(call.pipe(Effect.provide(clientLayer("account-b", { http: api.layer }))));
    expect(api.sent.filter((line) => line.startsWith("api."))).toEqual([
      "api.bunny.net/videolibrary/42 account-a",
      "api.bunny.net/videolibrary/42 account-b",
    ]);
  });
});
