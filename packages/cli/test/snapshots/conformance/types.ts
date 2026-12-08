/**
 * The capture a recording session writes (outside the repository) and the
 * fixture the sanitiser builds from it (committed).
 *
 * Both hold the same exchange shape, so the conformance test can run the
 * session against the fake API, sanitise the result with the same code and
 * compare like with like.
 */

export type SessionName = "script" | "creation" | "pullzone";

export const SESSION_NAMES: ReadonlyArray<SessionName> = [
  "script",
  "creation",
  "pullzone",
];

export interface QueryPair {
  name: string;
  value: string;
}

export interface RecordedRequest {
  method: string;
  /** The path as sent in a capture; the route template in a fixture. */
  path: string;
  /** In the order sent: the encoding of a repeated name is a drift case. */
  query: QueryPair[];
  /** Parsed JSON, or null when no body was sent. Headers are never recorded. */
  body: unknown;
}

/** An empty body and a JSON `null` are different answers; this tells them apart. */
export type BodyKind = "empty" | "json" | "text";

export interface RecordedResponse {
  status: number;
  contentType: string | null;
  bodyKind: BodyKind;
  /** Parsed JSON, the text, or null when empty. */
  body: unknown;
}

export interface Exchange {
  label: string;
  request: RecordedRequest;
  response: RecordedResponse;
}

export interface SessionOptions {
  /** Whether the pull-zone session issued a certificate. */
  issue: boolean;
}

export interface Capture {
  session: SessionName;
  options: SessionOptions;
  /** False when the session stopped early; the sanitiser refuses it. */
  complete: boolean;
  exchanges: Exchange[];
}

export interface FixtureExchange extends Exchange {
  /** "spec" marks an exchange written by hand because it could not be recorded. */
  source: "recording" | "spec";
}

export interface Fixture {
  session: SessionName;
  options: SessionOptions;
  exchanges: FixtureExchange[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
