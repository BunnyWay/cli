import { describe, expect, test } from "bun:test";
import { ApiError } from "./errors.ts";
import {
  authMiddleware,
  type ClientOptions,
  redactSecrets,
} from "./middleware.ts";
import { captureError, jsonResponse } from "./test-helpers.ts";

function runRequest(options: ClientOptions, request: Request) {
  const mw = authMiddleware(options);
  return mw.onRequest!({ request } as never) as Promise<Request>;
}

/**
 * A request that records every attempt to clone or consume its body, so a test
 * can prove the middleware left a large binary upload untouched.
 */
function spyRequest(url: string, init: RequestInit) {
  const request = new Request(url, init);
  const reads: string[] = [];
  const spied = ["clone", "json", "text", "arrayBuffer", "blob"] as const;
  for (const name of spied) {
    const original = Request.prototype[name] as (
      this: Request,
      ...args: unknown[]
    ) => unknown;
    Object.defineProperty(request, name, {
      value: (...args: unknown[]) => {
        reads.push(name);
        return original.apply(request, args);
      },
    });
  }
  return { request, reads };
}

function runResponse(
  options: ClientOptions,
  response: Response,
  parseAs: "json" | "text" = "json",
): Promise<unknown> {
  const mw = authMiddleware(options);
  return Promise.resolve(
    mw.onResponse!({ response, options: { parseAs } } as never),
  );
}

describe("authMiddleware onRequest", () => {
  test("injects the AccessKey and a default User-Agent", async () => {
    const request = await runRequest(
      { apiKey: "secret-key" },
      new Request("https://api.bunny.net/region"),
    );
    expect(request.headers.get("AccessKey")).toBe("secret-key");
    expect(request.headers.get("User-Agent")).toBe("bunnynet-api");
  });

  test("honors a custom User-Agent", async () => {
    const request = await runRequest(
      { apiKey: "k", userAgent: "bunny-cli/1.2.3" },
      new Request("https://api.bunny.net/region"),
    );
    expect(request.headers.get("User-Agent")).toBe("bunny-cli/1.2.3");
  });

  test("logs the request line only when verbose with an onDebug callback", async () => {
    const logs: string[] = [];
    await runRequest(
      { apiKey: "k", verbose: true, onDebug: (m) => logs.push(m) },
      new Request("https://api.bunny.net/region", { method: "GET" }),
    );
    expect(logs).toContain("→ GET https://api.bunny.net/region");
  });

  // Reading an octet-stream body would buffer a whole video upload into memory just to log it.
  test("never reads a non-JSON request body", async () => {
    const logs: string[] = [];
    const { request, reads } = spyRequest(
      "https://video.bunnycdn.com/library/1/videos/abc",
      {
        method: "PUT",
        headers: {
          "content-type": "application/octet-stream",
          "content-length": "12",
        },
        body: new Blob(["binary-bytes"]),
      },
    );

    await runRequest(
      { apiKey: "k", verbose: true, onDebug: (m) => logs.push(m) },
      request,
    );

    expect(reads).toEqual([]);
    expect(logs).toContain(
      "→ Body (application/octet-stream): 12 bytes, not logged",
    );
  });

  test("does not log when onDebug is set but verbose is false", async () => {
    const logs: string[] = [];
    await runRequest(
      { apiKey: "k", verbose: false, onDebug: (m) => logs.push(m) },
      new Request("https://api.bunny.net/region"),
    );
    expect(logs).toEqual([]);
  });
});

describe("authMiddleware onResponse", () => {
  test("passes through an OK JSON response without throwing", async () => {
    const result = await runResponse(
      { apiKey: "k" },
      jsonResponse({ Items: [] }, 200),
    );
    expect(result).toBeUndefined();
  });

  test("normalizes Core/Compute ApiErrorData (Message + Field)", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse({ Message: "Bad zone.", Field: "ZoneId" }, 400),
      ),
    )) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.message).toBe("Bad zone.");
    expect(error.field).toBe("ZoneId");
  });

  test("normalizes Magic Containers RFC 7807 (detail + errors[])", async () => {
    const errors = [{ field: "image", message: "must be linux/amd64" }];
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse(
          { title: "Bad Request", detail: "Invalid image.", errors },
          422,
        ),
      ),
    )) as ApiError;
    expect(error.status).toBe(422);
    expect(error.message).toBe("Invalid image.");
    expect(error.validationErrors).toEqual(errors);
  });

  test("falls back to RFC 7807 title when there is no detail", async () => {
    const error = (await captureError(
      runResponse({ apiKey: "k" }, jsonResponse({ title: "Conflict" }, 409)),
    )) as ApiError;
    expect(error.message).toBe("Conflict");
  });

  // Stream's StatusModel uses a lowercase message, which the Core extractor misses.
  test("normalizes the Stream StatusModel (lowercase message)", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse(
          { success: false, message: "URL validation failed", statusCode: 400 },
          400,
        ),
      ),
    )) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.message).toBe("URL validation failed");
  });

  // Stream Live answers 400s with a generic message and the real reason in `data`.
  test("prefers the Stream StatusModel's data reasons over its generic message", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse(
          {
            data: [
              "Cannot delete live stream while a publisher is connected, stop publishing to it first",
            ],
            success: false,
            message: "Invalid request",
            statusCode: 400,
          },
          400,
        ),
      ),
    )) as ApiError;
    expect(error.status).toBe(400);
    expect(error.message).toBe(
      "Cannot delete live stream while a publisher is connected, stop publishing to it first",
    );
  });

  test("joins several data reasons and ignores non-string entries", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse(
          {
            data: ["Title is required.", 42, "", "DVR window is too long."],
            message: "Invalid request",
          },
          400,
        ),
      ),
    )) as ApiError;
    expect(error.message).toBe("Title is required. DVR window is too long.");
  });

  test("says a repeated data reason once", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse(
          {
            data: [
              "Output DNS resolution failed.",
              "Output DNS resolution failed. ",
              "Title is required.",
            ],
            message: "Invalid request",
          },
          400,
        ),
      ),
    )) as ApiError;
    expect(error.message).toBe(
      "Output DNS resolution failed. Title is required.",
    );
  });

  test("keeps the message when data is not a list of reasons", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        jsonResponse({ data: { id: 1 }, message: "Invalid request" }, 400),
      ),
    )) as ApiError;
    expect(error.message).toBe("Invalid request");
  });

  test("uses a short text/plain body on a client error", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response("Invalid thumbnail file size.", {
          status: 400,
          headers: { "content-type": "text/plain; charset=utf-8" },
        }),
      ),
    )) as ApiError;
    expect(error.status).toBe(400);
    expect(error.message).toBe("Invalid thumbnail file size.");
  });

  test("uses a short JSON string body on a client error", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response(
          JSON.stringify("Could not fetch the thumbnail URL: 404."),
          {
            status: 422,
            headers: { "content-type": "application/json" },
          },
        ),
      ),
    )) as ApiError;
    expect(error.status).toBe(422);
    expect(error.message).toBe("Could not fetch the thumbnail URL: 404.");
    const server = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response(JSON.stringify("boom"), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      ),
    )) as ApiError;
    expect(server.message).toBe("Internal server error.");
  });

  test("ignores a text/plain body on a 401 or 5xx, and an HTML body", async () => {
    const plain = (status: number) =>
      new Response("boom", {
        status,
        headers: { "content-type": "text/plain" },
      });
    const unauthorized = (await captureError(
      runResponse({ apiKey: "k" }, plain(401)),
    )) as ApiError;
    expect(unauthorized.message).toBe("Unauthorized. Check your API key.");
    const server = (await captureError(
      runResponse({ apiKey: "k" }, plain(500)),
    )) as ApiError;
    expect(server.message).toBe("Internal server error.");
    const html = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response("<html>Bad gateway</html>", {
          status: 400,
          headers: { "content-type": "text/html" },
        }),
      ),
    )) as ApiError;
    expect(html.message).toBe("API request failed (400).");
  });

  test("uses a friendly status message for an empty error body", async () => {
    const error = (await captureError(
      runResponse({ apiKey: "k" }, new Response(null, { status: 401 })),
    )) as ApiError;
    expect(error.status).toBe(401);
    expect(error.message).toBe("Unauthorized. Check your API key.");
  });

  test("falls back to a generic message for an unknown empty-body status", async () => {
    const error = (await captureError(
      runResponse({ apiKey: "k" }, new Response(null, { status: 418 })),
    )) as ApiError;
    expect(error.message).toBe("API request failed (418).");
  });

  test("throws when an OK response carries a non-JSON body (proxy/CDN interception)", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response("<html>Captive portal</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      ),
    )) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(200);
    expect(error.message).toContain("non-JSON");
    expect(error.message).toContain("Captive portal");
  });

  test("allows an OK response with a non-JSON but empty body", async () => {
    const result = await runResponse(
      { apiKey: "k" },
      new Response("", {
        status: 204,
        headers: { "content-type": "text/plain" },
      }),
    );
    expect(result).toBeUndefined();
  });

  test("allows an OK text/plain download body when parseAs is text (e.g. DNS zone-file export)", async () => {
    const result = await runResponse(
      { apiKey: "k" },
      new Response("$ORIGIN example.com.\nwww IN CNAME example.b-cdn.net.", {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
      "text",
    );
    expect(result).toBeUndefined();
  });

  test("allows an OK application/octet-stream download body when parseAs is text", async () => {
    const result = await runResponse(
      { apiKey: "k" },
      new Response("binary-ish payload", {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      }),
      "text",
    );
    expect(result).toBeUndefined();
  });

  test("throws on a non-JSON body when parseAs is json (proxy serving text/plain to a JSON call)", async () => {
    const error = (await captureError(
      runResponse(
        { apiKey: "k" },
        new Response("upstream connect error", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      ),
    )) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toContain("non-JSON");
  });
});

test("redactSecrets walks nested objects and arrays, redacting only secret strings", () => {
  let deep: unknown = { ApiKey: "too-deep" };
  for (let i = 0; i < 10; i++) deep = { next: deep };
  const out = redactSecrets({
    zone: { Name: "z", Password: "p" },
    auth: [{ authToken: "t" }],
    keyCount: 3,
    // A false positive is the safe direction.
    Monkey: "not a secret",
    deep,
  });
  expect(out).toMatchObject({
    zone: { Name: "z", Password: "[redacted]" },
    auth: [{ authToken: "[redacted]" }],
    keyCount: 3,
    Monkey: "[redacted]",
  });
  // Past the depth limit the walk bails to the marker rather than the raw value.
  expect(JSON.stringify(out)).not.toContain("too-deep");
});

test("verbose response body dumps are redacted", async () => {
  const logs: string[] = [];
  await runResponse(
    { apiKey: "k", verbose: true, onDebug: (m) => logs.push(m) },
    jsonResponse({ Id: 1, Name: "my-library", ApiKey: "rw-secret" }, 200),
  );
  const dump = logs.join("\n");
  expect(dump).toContain("my-library");
  expect(dump).not.toContain("rw-secret");
  expect(dump).toContain("[redacted]");
});

test("redactSecrets redacts secret parameters in bare query strings and any URL scheme's query", () => {
  const out = redactSecrets({
    playerQueryParameters:
      "previewToken=HS256-preview-secret&previewExpires=1800000000&token=view-secret&expires=1800000000",
    srt: "srt://global.srt.mediadelivery.net:8890?streamid=publish:live/key-secret",
    note: "a=b and plain text",
  });
  const dump = JSON.stringify(out);
  expect(dump).not.toContain("preview-secret");
  expect(dump).not.toContain("view-secret");
  expect(dump).not.toContain("key-secret");
  expect(out).toMatchObject({
    playerQueryParameters:
      "previewToken=[redacted]&previewExpires=1800000000&token=[redacted]&expires=1800000000",
    note: "a=b and plain text",
  });
});

test("verbose request body dumps are redacted and read from a clone", async () => {
  const logs: string[] = [];
  const { request, reads } = spyRequest(
    "https://video.bunnycdn.com/library/1/videos/fetch",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: "https://example.com/v.mp4",
        headers: { Authorization: "Bearer origin-secret" },
      }),
    },
  );
  await runRequest(
    { apiKey: "k", verbose: true, onDebug: (m) => logs.push(m) },
    request,
  );
  const dump = logs.join("\n");
  expect(dump).toContain("https://example.com/v.mp4");
  expect(dump).not.toContain("origin-secret");
  // The request about to be sent must keep its body unread.
  expect(reads).toEqual(["clone"]);
});

test("redacts credentials from debug bodies", async () => {
  const logs: string[] = [];
  await runRequest(
    { apiKey: "k", verbose: true, onDebug: (m) => logs.push(m) },
    new Request("https://api.bunny.net/registries?token=urltok", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "ghcr",
        passwordCredentials: { userName: "notrab", password: "ghp_secret" },
        url: "https://bucket.s3.amazonaws.com/clip.mp4?X-Amz-Signature=sig123",
        note: "pull from https://u:pw123@git.example.com/r.git?sig=qsig#top",
        headers: { Authorization: "Bearer bearer123", "X-Api-Key": "xkey123" },
      }),
    }),
  );

  const traced = logs.join("\n");
  expect(traced).not.toContain("ghp_secret");
  expect(traced).not.toContain("sig123");
  expect(traced).not.toContain("bearer123");
  expect(traced).not.toContain("xkey123");
  expect(traced).not.toMatch(/urltok|pw123|qsig/);
  expect(traced).toContain(
    "pull from https://[redacted]@git.example.com/r.git?[redacted]#[redacted]",
  );
  expect(traced).toContain(
    "https://bucket.s3.amazonaws.com/clip.mp4?[redacted]",
  );
  expect(traced).toContain("notrab");
});

// Stream Live endpoints configured outside the CLI can carry a token in the fragment.
test("redactSecrets redacts URL fragments and fragment parameters", () => {
  expect(redactSecrets("rtmps://host/app#token=secret")).toBe(
    "rtmps://host/app#[redacted]",
  );
  expect(redactSecrets("rtmp://host/app?a=1#token=secret")).toBe(
    "rtmp://host/app?[redacted]#[redacted]",
  );
  expect(redactSecrets("rtmp://host/app")).toBe("rtmp://host/app");
  expect(redactSecrets("expires=1#token=secret")).toBe(
    "expires=1#token=[redacted]",
  );
});
