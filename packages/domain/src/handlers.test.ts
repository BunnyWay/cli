/**
 * Handlers are typed by the IR: each takes the id and input the generated
 * Schemas decode for the actions naming it, so one that expects anything
 * else doesn't compile, and each may reach only the local ports its actions'
 * `needs` open. Checked by `tsc` (`@ts-expect-error`) and run here.
 */
import { Effect, Schema } from "effect";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  Browser,
  Git,
  type Handlers,
  Inputs,
  Probe,
  type PullZoneId,
  runProcess,
  type StorageZoneId,
} from "./index.ts";

const done = Effect.succeed(null);

describe("typed handlers", () => {
  test("a handler gets the decoded id and input its actions declare", () => {
    const handlers: Handlers = {
      actions: {
        "storage.create": (_, id, input) => {
          expectTypeOf(id).toEqualTypeOf<undefined>();
          expectTypeOf(input).toEqualTypeOf<Inputs.StorageZonesCreateInput>();
          // Defaulted in the IR, so always there; optional and undefaulted, so maybe not.
          expectTypeOf(input.tier).toEqualTypeOf<"hdd" | "ssd">();
          expectTypeOf(input.pullZone).toEqualTypeOf<boolean | undefined>();
          return done;
        },
        "storage.status": (_, id) => {
          expectTypeOf(id).toEqualTypeOf<StorageZoneId>();
          return done;
        },
        "sites.deploy": (_, __, input) => {
          // A local directory arrives listed (read later, through LocalFile), with the path it was listed from.
          expectTypeOf(input.dir.files).toEqualTypeOf<
            ReadonlyArray<{ readonly path: string; readonly size: number }>
          >();
          expectTypeOf(input.dir.path).toEqualTypeOf<string>();
          // It needs git and probe in the IR, so it may reach those ports.
          return Effect.andThen(
            Git.use((git) => git.repository(input.dir.path)),
            Probe.use((probe) => probe.get("https://example.com")).pipe(Effect.ignore),
          );
        },
      },
    };
    expect(Object.keys(handlers.actions ?? {})).toHaveLength(3);
  });

  test("a handler typed otherwise doesn't compile", () => {
    const wrongInput: Handlers = {
      actions: {
        // @ts-expect-error: create's input has no required `size`
        "storage.create": (_, __, input: { readonly size: number }) => Effect.succeed(input.size),
      },
    };
    const wrongId: Handlers = {
      actions: {
        // @ts-expect-error: a storage zone's status takes its StorageZoneId, not a PullZoneId
        "storage.status": (_, id: PullZoneId) => Effect.succeed(id),
      },
    };
    const unknownName: Handlers = {
      actions: {
        // @ts-expect-error: no action in the IR names this handler
        "storage.resize": () => done,
      },
    };
    const wrongChoices: Handlers = {
      choices: {
        // @ts-expect-error: storage.main-regions is given the tier, which isn't a number
        "storage.main-regions": ({ tier }: { readonly tier: number }) => [{ title: String(tier), value: tier }],
      },
    };
    const undeclaredPort: Handlers = {
      actions: {
        // @ts-expect-error: storage.create needs nothing local in the IR, so it can't run a program
        "storage.create": () => runProcess({ command: "rm", args: ["-rf", "/"] }),
      },
    };
    const portItDoesNotNeed: Handlers = {
      actions: {
        // @ts-expect-error: sites.deploy needs git and probe, not a browser
        "sites.deploy": () => Browser.use((browser) => browser.open("https://example.com")),
      },
    };
    expect([wrongInput, wrongId, unknownName, wrongChoices, undeclaredPort, portItDoesNotNeed]).toHaveLength(6);
  });

  test("the generated input decodes ids and rules before a handler sees them", () => {
    expect(() => Schema.decodeUnknownSync(Inputs.SitesCreateInput)({ name: "-bad" })).toThrow(/3-47 lowercase/);
    expect(Schema.decodeUnknownSync(Inputs.objectIds.sites)(4)).toBe(4);
    expect(() => Schema.decodeUnknownSync(Inputs.objectIds.sites)(0)).toThrow();
  });
});
