/**
 * AWS Signature Version 4, for S3 listing and presigned URLs. Hashing and
 * signing with Web Crypto: there in Node, Bun and Edge Scripting alike.
 */
import { Effect } from "effect";
import { hex, sha256 } from "../../kernel/ports/index.ts";

const encoder = new TextEncoder();
const hmac = (key: ArrayBuffer | Uint8Array, text: string) =>
  Effect.promise(async () => {
    const imported = await crypto.subtle.importKey(
      "raw",
      key instanceof Uint8Array ? new Uint8Array(key) : key,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return crypto.subtle.sign("HMAC", imported, encoder.encode(text));
  });

/** RFC 3986 encoding, as SigV4 wants it; a path keeps its slashes. */
export const awsEncode = (text: string, path = false) =>
  [...encoder.encode(text)]
    .map((byte) => {
      const char = String.fromCharCode(byte);
      return /[A-Za-z0-9\-_.~]/.test(char) || (path && char === "/")
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    })
    .join("");

export interface AwsCredentials {
  readonly key: string;
  readonly secret: string;
  readonly session?: string;
  readonly region: string;
}

/** `20130524T000000Z`. */
const amzDate = (millis: number) =>
  new Date(millis)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

/**
 * AWS Signature Version 4 for S3, as a header (`authorization`) or a
 * presigned URL (`query`, valid for `expires` seconds). Only `host` and the
 * `x-amz-*` headers are signed; the payload is `UNSIGNED-PAYLOAD`.
 */
export const signS3 = (
  credentials: AwsCredentials,
  method: string,
  url: URL,
  now: number,
  mode: { readonly query: true; readonly expires: number } | { readonly query: false },
) =>
  Effect.gen(function* () {
    const stamp = amzDate(now);
    const day = stamp.slice(0, 8);
    const scope = `${day}/${credentials.region}/s3/aws4_request`;
    const params = new Map<string, string>([...url.searchParams.entries()]);
    const headers = new Map<string, string>([["host", url.host]]);
    if (mode.query) {
      params.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
      params.set("X-Amz-Credential", `${credentials.key}/${scope}`);
      params.set("X-Amz-Date", stamp);
      params.set("X-Amz-Expires", String(mode.expires));
      params.set("X-Amz-SignedHeaders", "host");
      if (credentials.session) params.set("X-Amz-Security-Token", credentials.session);
    } else {
      headers.set("x-amz-content-sha256", "UNSIGNED-PAYLOAD");
      headers.set("x-amz-date", stamp);
      if (credentials.session) headers.set("x-amz-security-token", credentials.session);
    }
    const query = [...params.entries()]
      .map(([name, value]) => [awsEncode(name), awsEncode(value)] as const)
      .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
      .map(([name, value]) => `${name}=${value}`)
      .join("&");
    const names = [...headers.keys()].sort();
    const canonical = [
      method,
      awsEncode(decodeURIComponent(url.pathname), true),
      query,
      ...names.map((name) => `${name}:${headers.get(name)}`),
      "",
      names.join(";"),
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const toSign = ["AWS4-HMAC-SHA256", stamp, scope, yield* sha256(canonical)].join("\n");
    let key: ArrayBuffer = yield* hmac(encoder.encode(`AWS4${credentials.secret}`), day);
    for (const part of [credentials.region, "s3", "aws4_request"]) key = yield* hmac(key, part);
    const signature = hex(yield* hmac(key, toSign));

    if (mode.query) return { url: `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`, headers: {} };
    const sent: Record<string, string> = Object.fromEntries([...headers.entries()].filter(([name]) => name !== "host"));
    sent.authorization = `AWS4-HMAC-SHA256 Credential=${credentials.key}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
    return { url: `${url.origin}${url.pathname}${query ? `?${query}` : ""}`, headers: sent };
  });
