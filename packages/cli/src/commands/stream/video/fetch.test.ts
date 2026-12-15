import { expect, test } from "bun:test";
import { terminal } from "@/commands/stream/test-layer.ts";
import { fetchUrlArg, parseFetchHeaders, validateFetchUrl } from "./fetch.ts";

test("parseFetchHeaders splits on the first colon and needs a name", () => {
  expect(parseFetchHeaders(["Referer: https://example.com/a"])).toEqual({
    Referer: "https://example.com/a",
  });
  expect(() => parseFetchHeaders([": value"])).toThrow(/Invalid --header/);
});

// A local path here is almost certainly a mistaken `fetch` for an `upload`.
test("validateFetchUrl rejects a local path", () => {
  expect(() => validateFetchUrl("./video.mp4")).toThrow(/Not an http\(s\) URL/);
});

test("fetchUrlArg errors with usage when the URL is missing and there is nobody to ask", async () => {
  await expect(terminal().run(fetchUrlArg(undefined, "json"))).rejects.toThrow(
    "A video URL is required.",
  );
});

test("fetchUrlArg asks for a missing URL interactively", async () => {
  const term = terminal({
    interactive: true,
    answers: [" https://example.com/video.mp4 "],
  });
  expect(await term.run(fetchUrlArg(undefined, "text"))).toBe(
    "https://example.com/video.mp4",
  );
});

// The parser splits list flags on commas, so a header value with a comma is put back together.
test("parseFetchHeaders keeps a comma inside a header value", () => {
  expect(
    parseFetchHeaders(["Accept: text/html", " application/json", "X-A: 1"]),
  ).toEqual({ Accept: "text/html, application/json", "X-A": "1" });
});
