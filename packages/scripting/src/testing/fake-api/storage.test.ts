import { describe, expect, test } from "bun:test";
import { fakeApi, runEffect } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { TEST_KEY } from "../over-fake.ts";
import { CANARY } from "./seed.ts";
import {
  createFakeStorage,
  type FakeStorage,
  STORAGE_INFERENCES,
  seedStorage,
  sha256Of,
  UNSUPPORTED_REGION,
} from "./storage.ts";

/**
 * The fake storage host on its two mounts: the handler called directly,
 * and the same handler behind the loopback listener the kit starts.
 */

const ZONE = "assets";
const KEY = CANARY.zonePassword;

interface Sent {
  readonly status: number;
  readonly body: string;
}

type Send = (
  method: string,
  path: string,
  options?: {
    readonly key?: string | null;
    readonly body?: string | Uint8Array;
    readonly checksum?: string;
  },
) => Promise<Sent>;

const init = (
  method: string,
  options: Parameters<Send>[2] = {},
): RequestInit => ({
  method,
  headers: {
    ...(options.key === null ? {} : { AccessKey: options.key ?? KEY }),
    ...(options.checksum === undefined ? {} : { Checksum: options.checksum }),
    ...(options.body === undefined
      ? {}
      : { "Content-Type": "application/octet-stream" }),
  },
  body: options.body,
});

const read = async (response: Response): Promise<Sent> => ({
  status: response.status,
  body: await response.text(),
});

/** Runs `body` against a fresh fake on one mount. */
const onMount = (
  mount: "in memory" | "over the storage listener",
  body: (fake: FakeStorage, send: Send, base: string) => Promise<void>,
): Promise<void> => {
  const fake = createFakeStorage();
  if (mount === "in memory") {
    const base = "http://127.0.0.1:1";
    return body(
      fake,
      async (method, path, options) =>
        read(
          await fake.handle(
            new Request(`${base}${path}`, init(method, options)),
          ),
        ),
      base,
    );
  }
  return runEffect(
    Effect.flatMap(fakeApi(fake.handle).served, ({ baseUrl }) =>
      Effect.promise(() =>
        body(
          fake,
          async (method, path, options) =>
            read(await fetch(`${baseUrl}${path}`, init(method, options))),
          baseUrl,
        ),
      ),
    ),
  );
};

const MOUNTS = ["in memory", "over the storage listener"] as const;

const names = (sent: Sent): ReadonlyArray<string> =>
  (JSON.parse(sent.body) as ReadonlyArray<{ ObjectName: string }>).map(
    (entry) => entry.ObjectName,
  );

const entryNamed = (sent: Sent, name: string): Record<string, unknown> =>
  (JSON.parse(sent.body) as ReadonlyArray<Record<string, unknown>>).find(
    (entry) => entry.ObjectName === name,
  ) ?? {};

for (const mount of MOUNTS) {
  describe(`the fake storage host, ${mount}`, () => {
    test("the listener is on the loopback literal, and nowhere else", () =>
      onMount(mount, async (_fake, _send, base) => {
        expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      }));

    test("a listing answers the fourteen fields the SDK's schema names, for each entry of one directory", () =>
      onMount(mount, async (_fake, send) => {
        const listed = await send("GET", `/${ZONE}/`);
        expect(listed.status).toBe(200);
        expect(names(listed)).toEqual([
          "index.html",
          "img",
          "legacy.txt",
          ".bunny",
          "empty",
        ]);
        expect(Object.keys(entryNamed(listed, "index.html")).sort()).toEqual([
          "Checksum",
          "ContentType",
          "DateCreated",
          "Guid",
          "IsDirectory",
          "LastChanged",
          "Length",
          "ObjectName",
          "Path",
          "ReplicatedZones",
          "ServerId",
          "StorageZoneId",
          "StorageZoneName",
          "UserId",
        ]);
        expect(entryNamed(listed, "index.html")).toMatchObject({
          IsDirectory: false,
          Length: 16,
          Checksum: sha256Of(new TextEncoder().encode("<h1>seeded</h1>\n")),
          Path: `/${ZONE}/`,
          StorageZoneName: ZONE,
        });
        // The seed holds a directory entry and a file with no checksum.
        expect(entryNamed(listed, "img")).toMatchObject({
          IsDirectory: true,
          Length: 0,
          Checksum: null,
        });
        expect(entryNamed(listed, "empty")).toMatchObject({
          IsDirectory: true,
        });
        expect(entryNamed(listed, "legacy.txt")).toMatchObject({
          IsDirectory: false,
          Checksum: null,
        });
        const below = await send("GET", `/${ZONE}/img/`);
        expect(names(below)).toEqual(["logo.png"]);
        expect(entryNamed(below, "logo.png")).toMatchObject({
          Path: `/${ZONE}/img/`,
          Length: 6,
        });
        expect(names(await send("GET", `/${ZONE}/empty/`))).toEqual([]);
      }));

    test("an upload stores the bytes, and the checksum then listed is computed from them, never echoed", () =>
      onMount(mount, async (fake, send) => {
        const bytes = new Uint8Array([0, 1, 2, 254, 255]);
        const sum = sha256Of(bytes);
        expect(
          (
            await send("PUT", `/${ZONE}/data.bin`, {
              body: bytes,
              checksum: sum,
            })
          ).status,
        ).toBe(201);
        // In lower case the header is the same checksum; what is listed is the fake's own spelling of what arrived.
        expect(
          (
            await send("PUT", `/${ZONE}/lower.bin`, {
              body: bytes,
              checksum: sum.toLowerCase(),
            })
          ).status,
        ).toBe(201);
        // No header at all: stored, and listed with the checksum of the bytes.
        expect(
          (await send("PUT", `/${ZONE}/bare.bin`, { body: bytes })).status,
        ).toBe(201);
        const listed = await send("GET", `/${ZONE}/`);
        for (const name of ["data.bin", "lower.bin", "bare.bin"]) {
          expect(entryNamed(listed, name)).toMatchObject({
            Length: 5,
            Checksum: sum,
          });
        }
        expect(
          fake.state.zones.get(ZONE)?.files.get("data.bin")?.bytes,
        ).toEqual(bytes);
        expect(fake.log[0]).toMatchObject({
          method: "PUT",
          path: `/${ZONE}/data.bin`,
          checksum: sum,
          contentType: "application/octet-stream",
          bytes: 5,
          status: 201,
          handled: true,
        });
      }));

    test("an upload whose Checksum is not the body's is 400, and nothing is stored or replaced", () =>
      onMount(mount, async (fake, send) => {
        const before = fake.state.zones.get(ZONE)?.files.get("index.html");
        for (const path of ["new.txt", "index.html"]) {
          expect(
            (
              await send("PUT", `/${ZONE}/${path}`, {
                body: "what arrived",
                checksum: sha256Of(new TextEncoder().encode("something else")),
              })
            ).status,
          ).toBe(400);
        }
        expect(fake.state.zones.get(ZONE)?.files.has("new.txt")).toBe(false);
        expect(fake.state.zones.get(ZONE)?.files.get("index.html")).toBe(
          before,
        );
      }));

    test("an upload over a stored path replaces it", () =>
      onMount(mount, async (_fake, send) => {
        await send("PUT", `/${ZONE}/index.html`, { body: "new" });
        expect(
          entryNamed(await send("GET", `/${ZONE}/`), "index.html"),
        ).toMatchObject({
          Length: 3,
          Checksum: sha256Of(new TextEncoder().encode("new")),
        });
      }));

    test("a deletion removes that file and no other", () =>
      onMount(mount, async (_fake, send) => {
        expect((await send("DELETE", `/${ZONE}/index.html`)).status).toBe(200);
        expect(names(await send("GET", `/${ZONE}/`))).toEqual([
          "img",
          "legacy.txt",
          ".bunny",
          "empty",
        ]);
        expect(names(await send("GET", `/${ZONE}/img/`))).toEqual(["logo.png"]);
      }));

    test("it accepts the zone's password and refuses the account's key, on every route", () =>
      onMount(mount, async (fake, send) => {
        const before = [...(fake.state.zones.get(ZONE)?.files.keys() ?? [])];
        for (const key of [TEST_KEY, "", null, `${KEY}x`, KEY.toLowerCase()]) {
          expect((await send("GET", `/${ZONE}/`, { key })).status).toBe(401);
          expect(
            (await send("GET", `/${ZONE}/index.html`, { key })).status,
          ).toBe(401);
          expect(
            (await send("PUT", `/${ZONE}/x.txt`, { key, body: "x" })).status,
          ).toBe(401);
          expect(
            (await send("DELETE", `/${ZONE}/index.html`, { key })).status,
          ).toBe(401);
        }
        expect([...(fake.state.zones.get(ZONE)?.files.keys() ?? [])]).toEqual(
          before,
        );
        // What it was sent is in its log, so that a test can count a key that should never have arrived.
        expect(
          fake.log.filter((entry) => entry.accessKey === TEST_KEY),
        ).toHaveLength(4);
      }));

    test("a download answers the bytes of that file, as they are stored, and 404 for one that is not there", () =>
      onMount(mount, async (fake, send) => {
        const seeded = await send("GET", `/${ZONE}/index.html`);
        expect(seeded).toEqual({ status: 200, body: "<h1>seeded</h1>\n" });
        expect((await send("GET", `/${ZONE}/img/logo.png`)).status).toBe(200);
        // Under a dot name too: the host has no rule of what a sync owns.
        expect((await send("GET", `/${ZONE}/.bunny/assets.json`)).body).toBe(
          "{}\n",
        );
        const absent = await send("GET", `/${ZONE}/absent.txt`);
        expect(absent).toEqual({ status: 404, body: "" });
        expect(fake.log.every((entry) => entry.handled)).toBe(true);
        expect(fake.log.at(-1)).toMatchObject({ method: "GET", bytes: 0 });
      }));

    test("what is no route of the four is answered 501 and logged as not handled", () =>
      onMount(mount, async (fake, send) => {
        for (const [method, path] of [
          // The directory forms of an upload and of a deletion, and a method no route has: the client sends none of them.
          ["PUT", `/${ZONE}/img/`],
          ["DELETE", `/${ZONE}/img/`],
          ["DELETE", `/${ZONE}/`],
          ["POST", `/${ZONE}/index.html`],
        ] as const) {
          expect((await send(method, path)).status).toBe(501);
        }
        expect(fake.log.map((entry) => entry.handled)).toEqual([
          false,
          false,
          false,
          false,
        ]);
        expect(fake.state.zones.get(ZONE)?.files.has("img/logo.png")).toBe(
          true,
        );
      }));

    test("a fault answers in place of a route, as often as it says", () =>
      onMount(mount, async (fake, send) => {
        fake.faults.push(
          { method: "GET", path: `/${ZONE}/`, status: 503, times: 1 },
          {
            method: "PUT",
            path: /\.css$/,
            status: 500,
            body: "<html>",
            after: 1,
          },
        );
        expect((await send("GET", `/${ZONE}/`)).status).toBe(503);
        expect((await send("GET", `/${ZONE}/`)).status).toBe(200);
        expect(
          (await send("PUT", `/${ZONE}/a.css`, { body: "a" })).status,
        ).toBe(201);
        expect(await send("PUT", `/${ZONE}/b.css`, { body: "b" })).toEqual({
          status: 500,
          body: "<html>",
        });
        expect(fake.state.zones.get(ZONE)?.files.has("b.css")).toBe(false);
        // A fault is the host's answer to a request it let in: a wrong key is refused first.
        expect(
          (await send("PUT", `/${ZONE}/c.css`, { key: TEST_KEY, body: "c" }))
            .status,
        ).toBe(401);
      }));

    test("it counts the requests it is answering at one time", () =>
      onMount(mount, async (fake, send) => {
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        fake.hold = () => held;
        const both = Promise.all([
          send("GET", `/${ZONE}/`),
          send("GET", `/${ZONE}/img/`),
        ]);
        // Both have arrived before either is answered.
        while (fake.log.length < 2) await new Promise((r) => setTimeout(r, 1));
        release();
        await both;
        expect(fake.mostInFlight()).toBe(2);
        fake.hold = undefined;
        await send("GET", `/${ZONE}/`);
        expect(fake.mostInFlight()).toBe(2);
      }));

    describe("what it does that the SDK's source does not say", () => {
      /** One test to each line of the list: a line with none does not compile, and one that is not on the list fails below. */
      const HELD: Record<
        (typeof STORAGE_INFERENCES)[number],
        (fake: FakeStorage, send: Send) => Promise<void>
      > = {
        "a DELETE of nothing answers 404": async (_fake, send) => {
          expect((await send("DELETE", `/${ZONE}/absent.txt`)).status).toBe(
            404,
          );
          // A directory is not a file: there is nothing at that name to delete.
          expect((await send("DELETE", `/${ZONE}/img`)).status).toBe(404);
          expect((await send("DELETE", `/${ZONE}/index.html`)).status).toBe(
            200,
          );
          expect((await send("DELETE", `/${ZONE}/index.html`)).status).toBe(
            404,
          );
        },
        "a GET of a directory's name, with no slash after it, answers 404":
          async (_fake, send) => {
            // A directory is not a file: there is nothing at that name to download.
            expect((await send("GET", `/${ZONE}/img`)).status).toBe(404);
            expect((await send("GET", `/${ZONE}/empty`)).status).toBe(404);
            // The control: with the slash it is a listing.
            expect((await send("GET", `/${ZONE}/img/`)).status).toBe(200);
          },
        "a missing directory lists as 404": async (_fake, send) => {
          expect((await send("GET", `/${ZONE}/absent/`)).status).toBe(404);
          expect((await send("GET", `/${ZONE}/img/absent/`)).status).toBe(404);
          // A file is not a directory.
          expect((await send("GET", `/${ZONE}/index.html/`)).status).toBe(404);
          // The root of a zone is always there, and so is a directory that holds nothing.
          await send("DELETE", `/${ZONE}/img/logo.png`);
          expect((await send("GET", `/${ZONE}/img/`)).status).toBe(404);
          expect((await send("GET", `/${ZONE}/empty/`)).status).toBe(200);
          expect((await send("GET", `/${ZONE}/`)).status).toBe(200);
        },
        "a PUT creates the directories on the way": async (_fake, send) => {
          expect((await send("GET", `/${ZONE}/a/`)).status).toBe(404);
          expect(
            (await send("PUT", `/${ZONE}/a/b/c.txt`, { body: "c" })).status,
          ).toBe(201);
          expect(names(await send("GET", `/${ZONE}/`))).toContain("a");
          expect(names(await send("GET", `/${ZONE}/a/`))).toEqual(["b"]);
          expect(names(await send("GET", `/${ZONE}/a/b/`))).toEqual(["c.txt"]);
        },
        "a wrong key, or a zone that is not there, is 401": async (
          _fake,
          send,
        ) => {
          expect(
            (await send("GET", `/${ZONE}/`, { key: "wrong" })).status,
          ).toBe(401);
          expect((await send("GET", "/no-such-zone/")).status).toBe(401);
          expect((await send("GET", "/")).status).toBe(401);
          expect(
            (await send("PUT", "/no-such-zone/a.txt", { body: "a" })).status,
          ).toBe(401);
          expect((await send("DELETE", "/no-such-zone/a.txt")).status).toBe(
            401,
          );
        },
        "names are percent-decoded": async (fake, send) => {
          expect(
            (
              await send("PUT", `/${ZONE}/d%20e/a%20b%2B%25%23%3F%C3%A9.txt`, {
                body: "x",
              })
            ).status,
          ).toBe(201);
          const name = `a b+%#?${String.fromCodePoint(0xe9)}.txt`;
          expect(fake.state.zones.get(ZONE)?.files.has(`d e/${name}`)).toBe(
            true,
          );
          expect(names(await send("GET", `/${ZONE}/d%20e/`))).toEqual([name]);
          expect(fake.log.at(-1)).toMatchObject({
            raw: `/${ZONE}/d%20e/`,
            path: `/${ZONE}/d e/`,
          });
          expect(
            (await send("DELETE", `/${ZONE}/d%20e/a%20b%2B%25%23%3F%C3%A9.txt`))
              .status,
          ).toBe(200);
          // A name that decodes to hold a separator, or does not decode, names nothing.
          expect((await send("DELETE", `/${ZONE}/img%2Flogo.png`)).status).toBe(
            400,
          );
          expect((await send("GET", `/${ZONE}/%E0%A4%A/`)).status).toBe(400);
        },
      };

      test("the list names exactly what is held here", () => {
        expect(Object.keys(HELD).sort()).toEqual(
          [...STORAGE_INFERENCES].sort(),
        );
        expect(new Set(STORAGE_INFERENCES).size).toBe(
          STORAGE_INFERENCES.length,
        );
      });

      for (const inference of STORAGE_INFERENCES) {
        test(inference, () =>
          onMount(mount, (fake, send) => HELD[inference](fake, send)),
        );
      }
    });
  });
}

describe("the seeded storage", () => {
  test("holds the seeded account's storage zones, under the passwords the account lists", () => {
    const storage = seedStorage();
    expect([...storage.zones.keys()]).toEqual([ZONE]);
    expect(storage.zones.get(ZONE)?.password).toBe(CANARY.zonePassword);
    expect(storage.zones.get(ZONE)?.password).not.toBe(TEST_KEY);
    // And as the account's API states them: the region, and not marked deleted.
    expect(storage.zones.get(ZONE)).toMatchObject({
      region: "DE",
      deleted: false,
    });
  });

  test("knows one region that has no storage host, and two seeds share nothing", () => {
    const one = seedStorage();
    const other = seedStorage();
    expect([...one.unsupportedRegions]).toEqual([
      UNSUPPORTED_REGION.toLowerCase(),
    ]);
    one.zones.get(ZONE)?.files.clear();
    expect(other.zones.get(ZONE)?.files.size).toBeGreaterThan(0);
  });
});
