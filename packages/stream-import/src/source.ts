/** What a source adapter is built from, without the engine: no Node built-ins, so it also runs in a browser or an Edge Script. */
export * from "./constants.ts";
export type * from "./contracts.ts";
export { UserError } from "./errors.ts";
export type { Http, HttpOptions, Query, RequestOptions } from "./http.ts";
export {
  createHttp,
  HttpError,
  isHttpError,
  TransientHttpError,
} from "./http.ts";
export { isHttpsUrl, trimTrailingSlashes } from "./sanitize.ts";
