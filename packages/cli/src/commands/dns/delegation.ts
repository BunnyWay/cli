import { Effect } from "effect";
import {
  checkDelegation,
  checkDelegations,
  type DelegationCheck,
} from "@/core/dns-nameservers.ts";
import { Output } from "@/core/effect/output.ts";
import { detectRegistrar } from "@/core/registrar.ts";

/** A domain's live registrar delegation; never fails, an unreadable answer is `unknown`. */
export const delegationOf = (domain: string, expected: readonly string[]) =>
  Effect.promise(() => checkDelegation(domain, expected));

/** Delegation for many domains, bounded, in input order. */
export const delegationsOf = (
  items: { domain: string; expected?: readonly string[] }[],
): Effect.Effect<DelegationCheck[]> =>
  Effect.promise(() => checkDelegations(items));

/** Where to change the nameservers, and what to change them to. */
export const printNameserverSteps = (
  domain: string,
  nameservers: readonly string[],
) =>
  Effect.gen(function* () {
    const registrar = yield* Effect.promise(() =>
      detectRegistrar(domain).catch(() => null),
    );
    const output = yield* Output;
    yield* output.log(
      `Now update your nameservers at ${registrar ?? "your domain registrar"} to:`,
    );
    yield* output.log("");
    for (const ns of nameservers) yield* output.log(`  ${ns}`);
    yield* output.log("");
    yield* output.dim(
      `Propagation can take up to 48 hours. Verify with:\n  bunny dns zones ns ${domain}`,
    );
  });
