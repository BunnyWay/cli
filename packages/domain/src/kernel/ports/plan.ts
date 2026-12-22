/**
 * What a dry run would do on this machine, next to the `Api` and `Files`
 * plans (`@bunny.net/catalogue`). The planning adapters of the local ports
 * write their steps here instead of acting, and `wait` writes what it would
 * wait for instead of polling. An interface prints them after the requests:
 * "Then it would run `npm run build` in site/."
 */
import { Context } from "effect";

export interface LocalPlan {
  /** "would run `npm run build` in site", "would open https://…", "would wait for …", in order. */
  readonly steps: Array<string>;
}

export const makeLocalPlan = (): LocalPlan => ({ steps: [] });

/**
 * The plan of the dry run in progress, if this is one. Kernel helpers that
 * aren't ports (`wait`) read it to plan instead of acting; an interface sets
 * it with the planning adapters, from the same plan. Unset, nothing is a dry run.
 */
export const Planning = Context.Reference<LocalPlan | undefined>("@bunny.net/domain/Planning", {
  defaultValue: () => undefined,
});
