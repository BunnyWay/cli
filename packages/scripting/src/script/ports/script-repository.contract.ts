import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type {
  LinkedPullZoneId,
  Script,
  ScriptId,
  ScriptSummary,
} from "../domain/script.ts";
import type { ScriptRepositoryService } from "./script-repository.ts";

/** What a `ScriptRepository` contract case is handed. */
export interface ScriptRepositorySubject {
  readonly repository: ScriptRepositoryService;
  /** Every script the account holds, as the model reads it: at least one of each kind, one with variables. */
  readonly held: ReadonlyArray<Script>;
  /** An id no script has. */
  readonly missing: ScriptId;
  /** The hostnames of a pull zone a creation made, as the account's pull zones hold them. */
  readonly zoneHostnames: (zone: LinkedPullZoneId) => Effect.Effect<
    ReadonlyArray<{
      readonly name: string;
      readonly system: boolean;
      readonly managed: boolean;
    }>,
    unknown
  >;
  /** Makes the next creation be refused by the API. */
  readonly refuseCreate: Effect.Effect<void>;
}

/** A script without its dates: a creation's answer and a read give the same instant in two forms, and the model keeps what each says. */
const undated = ({ lastModified: _lastModified, ...script }: Script) => script;

export const scriptRepositoryContract = defineContract<ScriptRepositorySubject>(
  "ScriptRepository",
  {
    "get returns a script of any kind, with its variables as stored": (s) =>
      Effect.gen(function* () {
        expect(new Set(s.held.map((script) => script.kind))).toEqual(
          new Set(["standalone", "middleware", "dns"]),
        );
        expect(s.held.some((script) => script.variables.length > 1)).toBe(true);
        for (const script of s.held) {
          expect(yield* s.repository.get(script.id)).toEqual(script);
        }
      }),

    "get fails with ScriptNotFound, naming the id, when no script has it": (
      s,
    ) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(s.repository.get(s.missing));
        expect(failure._tag).toBe("ScriptNotFound");
        expect(failure).toMatchObject({ id: s.missing });
      }),

    "list holds the standalone and middleware scripts, and no DNS script": (
      s,
    ) =>
      Effect.gen(function* () {
        const listed = yield* s.repository.list;
        expect(new Set(listed.map((script) => script.id))).toEqual(
          new Set(
            s.held
              .filter((script) => script.kind !== "dns")
              .map((script) => script.id),
          ),
        );
      }),

    "list is in order of name": (s) =>
      Effect.gen(function* () {
        const names = (yield* s.repository.list).map((script) => script.name);
        expect(names.length).toBeGreaterThan(2);
        // The subject's account must tell the orders apart, or this case holds of any adapter.
        const asHeld = s.held
          .filter((script) => script.kind !== "dns")
          .map((script) => script.name);
        expect(asHeld).not.toEqual(
          [...asHeld].sort((a, b) => a.localeCompare(b)),
        );
        expect([...asHeld].sort()).not.toEqual(
          [...asHeld].sort((a, b) => a.localeCompare(b)),
        );
        expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
      }),

    "a listed script is the script get returns, less its variables": (s) =>
      Effect.gen(function* () {
        for (const summary of yield* s.repository.list) {
          const { variables: _variables, ...rest } = yield* s.repository.get(
            summary.id,
          );
          expect<ScriptSummary>(summary).toEqual(rest);
        }
      }),

    "create gives the script that get then returns, apart from its dates: named and of the kind asked, with no pull zone when none is asked for":
      (s) =>
        Effect.gen(function* () {
          const created = yield* s.repository.create({
            name: "contract-made",
            kind: "middleware",
            pullZone: Option.none(),
          });
          expect(created).toMatchObject({
            name: "contract-made",
            kind: "middleware",
            pullZones: [],
            variables: [],
          });
          expect(Option.isNone(created.defaultHostname)).toBe(true);
          expect(s.held.map((script) => script.id)).not.toContain(created.id);
          expect(undated(yield* s.repository.get(created.id))).toEqual(
            undated(created),
          );
          expect(
            (yield* s.repository.list).map((script) => script.id),
          ).toContain(created.id);
        }),

    "a script created with a pull zone is served through it: the zone, under the name asked, answers to its system hostname and to the one the script gives as its own, both managed":
      (s) =>
        Effect.gen(function* () {
          const created = yield* s.repository.create({
            name: "contract-zoned",
            kind: "standalone",
            pullZone: Option.some({ name: Option.some("contract-zone") }),
          });
          expect(undated(yield* s.repository.get(created.id))).toEqual(
            undated(created),
          );
          const [zone, ...others] = created.pullZones;
          if (zone === undefined) throw new Error("no pull zone was made");
          expect(others).toEqual([]);
          expect(zone.name).toBe("contract-zone");
          // As recorded for a creation: two hostnames, no more.
          const hostnames = yield* s.zoneHostnames(zone.id);
          expect(hostnames.map((hostname) => hostname.managed)).toEqual([
            true,
            true,
          ]);
          expect(hostnames.filter((hostname) => hostname.system)).toHaveLength(
            1,
          );
          const own = hostnames.find((hostname) => !hostname.system);
          // The script reports its hostname with a scheme; the zone lists it bare.
          expect(zone.hostname).toBe(`https://${own?.name}`);
          expect(created.defaultHostname).toEqual(Option.some(zone.hostname));
        }),

    "a pull zone asked for without a name is given one": (s) =>
      Effect.gen(function* () {
        const created = yield* s.repository.create({
          name: "contract-unnamed",
          kind: "standalone",
          pullZone: Option.some({ name: Option.none() }),
        });
        expect(created.pullZones).toHaveLength(1);
        expect(created.pullZones[0]?.name).not.toBe("");
      }),

    "two creations under one name give two scripts, each with its own id": (
      s,
    ) =>
      Effect.gen(function* () {
        // Without a pull zone, as recorded: a second creation that asks for one has not been.
        const twin = {
          name: "contract-twin",
          kind: "standalone",
          pullZone: Option.none(),
        } as const;
        const first = yield* s.repository.create(twin);
        const second = yield* s.repository.create(twin);
        expect(second.id).not.toBe(first.id);
        expect((yield* s.repository.get(first.id)).name).toBe("contract-twin");
        expect((yield* s.repository.get(second.id)).name).toBe("contract-twin");
      }),

    "a creation the API refuses is a failure, and makes no script": (s) =>
      Effect.gen(function* () {
        const before = (yield* s.repository.list).map((script) => script.id);
        yield* s.refuseCreate;
        const failure = yield* Effect.flip(
          s.repository.create({
            name: "contract-refused",
            kind: "standalone",
            pullZone: Option.none(),
          }),
        );
        // This holds that an error status is a failure and nothing more: no refusal of a creation has been recorded.
        expect(failure._tag).toBe("ApiRejected");
        expect((yield* s.repository.list).map((script) => script.id)).toEqual(
          before,
        );
      }),

    "delete takes the script away: it is no longer read or listed, and the others are":
      (s) =>
        Effect.gen(function* () {
          const [gone, ...kept] = (yield* s.repository.list).map(
            (script) => script.id,
          );
          if (gone === undefined) throw new Error("the account lists nothing");
          expect(kept.length).toBeGreaterThan(0);
          yield* s.repository.delete(gone);
          const failure = yield* Effect.flip(s.repository.get(gone));
          expect(failure).toMatchObject({ _tag: "ScriptNotFound", id: gone });
          expect((yield* s.repository.list).map((script) => script.id)).toEqual(
            kept,
          );
          for (const id of kept)
            expect((yield* s.repository.get(id)).id).toBe(id);
        }),

    "delete fails with ScriptNotFound, naming the id, when no script has it, and when the script is already gone":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(s.repository.delete(s.missing));
          expect(failure).toMatchObject({
            _tag: "ScriptNotFound",
            id: s.missing,
          });
          const [once] = (yield* s.repository.list).map((script) => script.id);
          if (once === undefined) throw new Error("the account lists nothing");
          yield* s.repository.delete(once);
          const again = yield* Effect.flip(s.repository.delete(once));
          expect(again).toMatchObject({ _tag: "ScriptNotFound", id: once });
        }),
  },
);
