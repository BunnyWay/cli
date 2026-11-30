import { expect, test } from "bun:test";
import { thumbnailSource } from "./thumbnail.ts";

// The endpoint takes one source per call, so two would silently drop one.
test("thumbnailSource refuses both sources at once", () => {
  expect(() => thumbnailSource("https://example.com/t.jpg", "./t.jpg")).toThrow(
    /Pass either --url or --file, not both/,
  );
});

test("thumbnailSource needs a real source: blank is missing, --url must be http(s)", () => {
  expect(() => thumbnailSource("  ", " ")).toThrow(/A thumbnail is required/);
  expect(() => thumbnailSource("./local.jpg", undefined)).toThrow(
    /Not an http\(s\) URL/,
  );
});

test("thumbnailSource refuses a credential-bearing --url without echoing the secret", () => {
  for (const url of [
    "https://alice:hunter2@example.com/t.jpg",
    "https://bucket.s3.amazonaws.com/t.jpg?X-Amz-Signature=hunter2",
    "ftp://alice:hunter2@example.com/t.jpg",
  ]) {
    let message = "";
    try {
      thumbnailSource(url, undefined);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("hunter2");
  }
  expect(
    thumbnailSource("https://example.com/t.jpg?w=1200", undefined),
  ).toEqual({ url: "https://example.com/t.jpg?w=1200" });
});
