import { type Account, accountLayer } from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import type { Layer } from "effect";
import {
  type ApiCredential,
  accountAccess,
  BUNNY_API_URL,
} from "./credential.ts";

/**
 * The account the run's key belongs to, for a command: the tag, the id's
 * type and the failure of an answer that names no account. A command may
 * not import the kit's `api` entry, so it takes them from here, as it
 * takes a credential's failures from the edge.
 */
export {
  Account,
  type AccountId,
  AccountIdMissing,
  type AccountService,
} from "@bunny.net/effect-kit/api";

/**
 * `Account` over the core API, with the run's credential and transport:
 * `GET /user` goes where every other call of the account goes, with the
 * same key. Nothing is resolved and nothing is sent until a command runs
 * `id`.
 */
export const liveAccountLayer: Layer.Layer<
  Account,
  never,
  ApiCredential | HttpClient.HttpClient
> = accountLayer(accountAccess(BUNNY_API_URL));
