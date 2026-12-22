/** The adapter interface, and what every adapter is built from: its input's values and its auth headers. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { Web } from "../../kernel/ports/index.ts";
import type { Download, SourceAuth, SourceListing, SourceVideo } from "../model.ts";
import type { SourceFailure } from "./http.ts";

/** What the engine needs from a source. */
export interface Adapter {
  /** Its videos, and folders where it has them; one folder's with `folder`. */
  readonly list: (folder: string | undefined) => Effect.Effect<SourceListing, SourceFailure, Web>;
  /** Where Stream fetches one video from; none when the source has no file to give (yet). */
  readonly download: (video: SourceVideo) => Effect.Effect<Download | undefined, SourceFailure, Web>;
  /** The value its tag holds for a video: its id, or (S3, whose keys are names) the id's SHA-256. */
  readonly tagValue: (id: string) => Effect.Effect<string>;
}

/**
 * What an adapter reads a source with: a connection's values (credentials,
 * the account, bucket or site), and the run's own settings for S3. Held
 * here and in the adapter only: never returned, planned or failed with.
 */
export interface SourceInput {
  readonly [key: string]: unknown;
  readonly awsRegion?: string;
  readonly s3Endpoint?: string;
  readonly s3Prefix?: string;
  readonly includeTs?: boolean;
  readonly urlTtl?: number;
}

/** `awsAccessKeyId` → `aws-access-key-id`: the flag an input field is set with. */
const flagOf = (key: string) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** A value the source needs. `connect`'s rules ask for it first; this is for a connection saved without it. */
export const required = (input: SourceInput, key: string) => {
  const value = input[key];
  return typeof value === "string" && value !== ""
    ? Effect.succeed(value)
    : Effect.fail(
        new CommandInputError({
          message: `The connection has no --${flagOf(key)}`,
          hint: "Save it again with `bunny stream import connect <source> --name <name>`.",
        }),
      );
};

export const optional = (input: SourceInput, key: string) => {
  const value = input[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const basic = (user: string, password: string) => ({ Authorization: `Basic ${base64(`${user}:${password}`)}` });

/**
 * The headers a source's API takes, from its `auth` in the overlay and the
 * fields it names: a bearer token, or a user and password (sent as basic
 * auth: Mux's API, Brightcove's token exchange). SigV4 signs each request.
 */
export const authHeaders = (auth: SourceAuth, input: SourceInput) => {
  switch (auth.scheme) {
    case "bearer":
      return Effect.map(required(input, auth.token), bearer);
    case "basic":
    case "oauth-client-credentials":
      return Effect.map(Effect.all([required(input, auth.user), required(input, auth.password)]), ([user, password]) =>
        basic(user, password),
      );
    case "aws-sigv4":
      return Effect.fail(
        new CommandInputError({ message: "an S3 source signs each request: it has no fixed headers" }),
      );
  }
};

export const asIs = (id: string) => Effect.succeed(id);
