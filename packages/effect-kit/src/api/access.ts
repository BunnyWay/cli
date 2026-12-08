import type { Redacted } from "effect";

/** What one client needs to reach its API: the credential, and the host it is valid for. */
export interface ApiAccess {
  readonly credential: Redacted.Redacted<string>;
  readonly baseUrl: string;
}
