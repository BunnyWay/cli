import { describe, expect, test } from "bun:test";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { HttpClient, HttpClientRequest } from "@effect/platform";
import { Effect } from "effect";
import {
  createFakeApi,
  type FakeApi,
  FROM_SPEC,
  HAND_TYPED,
  ZONE_INFERENCES,
} from "./handler.ts";
import {
  ACCOUNT_ID,
  CANARY,
  DEFAULT_CODE,
  IDS,
  ZONE_PASSWORD_FORM,
  zonePasswordOf,
} from "./seed.ts";
import { createFakeStorage } from "./storage.ts";

const KEY = "test-key";

type Send = (
  method: string,
  path: string,
  body?: unknown,
  key?: string | null,
) => Promise<{ status: number; body: unknown; contentType: string | null }>;

/** The two mounts: the handler called directly, and the same handler behind a loopback socket. */
const mounts: Array<
  [string, (fake: FakeApi) => { send: Send; stop: () => void }]
> = [
  [
    "in memory",
    (fake) => ({
      send: (method, path, body, key = KEY) =>
        read(
          fake.handle(
            new Request(`http://fake.test${path}`, init(method, body, key)),
          ),
        ),
      stop: () => {},
    }),
  ],
  [
    "over a loopback socket",
    (fake) => {
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request) => fake.handle(request),
      });
      return {
        send: (method, path, body, key = KEY) =>
          read(
            fetch(
              `http://127.0.0.1:${server.port}${path}`,
              init(method, body, key),
            ),
          ),
        stop: () => server.stop(true),
      };
    },
  ],
];

function init(method: string, body: unknown, key: string | null): RequestInit {
  return {
    method,
    headers: {
      ...(key ? { AccessKey: key } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
}

async function read(pending: Promise<Response>) {
  const response = await pending;
  const text = await response.text();
  return {
    status: response.status,
    contentType: response.headers.get("content-type"),
    body: text === "" ? null : JSON.parse(text),
  };
}

for (const [name, mount] of mounts) {
  describe(`fake API, ${name}`, () => {
    const start = () => {
      const fake = createFakeApi({ validKeys: [KEY] });
      return { fake, ...mount(fake) };
    };

    test("a write is read back: it reads the body it is sent", async () => {
      const { send, stop, fake } = start();
      try {
        const put = await send(
          "PUT",
          `/compute/script/${IDS.gamma}/variables`,
          {
            Name: "NEW_NAME",
            DefaultValue: "new value",
          },
        );
        // Creating answers with what was created; writing it again answers with nothing.
        expect(put).toEqual({
          status: 200,
          body: {
            Id: expect.any(Number),
            Name: "NEW_NAME",
            Required: false,
            DefaultValue: "new value",
          },
          contentType: "application/json; charset=utf-8",
        });
        expect(
          await send("PUT", `/compute/script/${IDS.gamma}/variables`, {
            Name: "NEW_NAME",
            DefaultValue: "new value",
          }),
        ).toEqual({ status: 204, body: null, contentType: null });
        const script = await send("GET", `/compute/script/${IDS.gamma}`);
        expect(
          (script.body as { EdgeScriptVariables: unknown[] })
            .EdgeScriptVariables,
        ).toEqual([
          expect.objectContaining({
            Name: "NEW_NAME",
            DefaultValue: "new value",
          }),
        ]);
        expect(fake.log.at(0)?.body).toEqual({
          Name: "NEW_NAME",
          DefaultValue: "new value",
        });
      } finally {
        stop();
      }
    });

    test("a secret's value is stored and never sent back", async () => {
      const { send, stop, fake } = start();
      try {
        const created = await send(
          "PUT",
          `/compute/script/${IDS.gamma}/secrets`,
          { Name: "TOKEN", Secret: "stored-not-returned" },
        );
        // The answer to a create carries seven fractional digits and no zone; the listing carries neither.
        expect(created).toEqual({
          status: 200,
          body: {
            Id: expect.any(Number),
            Name: "TOKEN",
            LastModified: "2026-03-05T12:00:00.1234567",
          },
          contentType: "application/json; charset=utf-8",
        });
        expect(
          await send("PUT", `/compute/script/${IDS.gamma}/secrets`, {
            Name: "TOKEN",
            Secret: "stored-not-returned",
          }),
        ).toEqual({ status: 204, body: null, contentType: null });
        const list = await send("GET", `/compute/script/${IDS.gamma}/secrets`);
        expect(list.body).toEqual({
          Secrets: [
            {
              Id: expect.any(Number),
              Name: "TOKEN",
              LastModified: "2026-03-05T12:00:00",
            },
          ],
        });
        expect(JSON.stringify(created.body)).not.toContain(
          "stored-not-returned",
        );
        expect(fake.state.scripts.get(IDS.gamma)?.secrets[0]?.value).toBe(
          "stored-not-returned",
        );
      } finally {
        stop();
      }
    });

    test("a DNS zone search for a hostname does not find the zone of its parent domain, as recorded", async () => {
      const { send, stop, fake } = start();
      try {
        fake.state.dnsZones.push({ Id: 7100, Domain: "example.com" });
        const items = async (search: string) =>
          (
            (await send("GET", `/dnszone?search=${search}`)).body as {
              Items: unknown[];
            }
          ).Items.length;
        // Staging, 2026-11-25: the account held a zone for a parent of the name searched, and the search returned none.
        expect(await items("shop.example.com")).toBe(0);
        // Not recorded: that a zone's own domain finds it. The commands rely on it after creating a zone.
        expect(await items("example.com")).toBe(1);
      } finally {
        stop();
      }
    });

    test("it refuses what the API refuses", async () => {
      const { send, stop } = start();
      try {
        const refusals: Array<[string, string, unknown, number]> = [
          // An unknown script, on every route that names one.
          ["GET", `/compute/script/${IDS.missing}`, undefined, 404],
          ["DELETE", `/compute/script/${IDS.missing}`, undefined, 404],
          ["POST", `/compute/script/${IDS.missing}/code`, { Code: "x" }, 404],
          ["POST", `/compute/script/${IDS.missing}/publish`, {}, 404],
          ["GET", `/compute/script/${IDS.missing}/releases`, undefined, 404],
          ["GET", `/compute/script/${IDS.missing}/statistics`, undefined, 404],
          ["GET", `/compute/script/${IDS.missing}/secrets`, undefined, 404],
          [
            "PUT",
            `/compute/script/${IDS.missing}/variables`,
            { Name: "A", DefaultValue: "b" },
            404,
          ],
          // Publishing a release that does not exist, or a deleted one: a 400, not a 404.
          [
            "POST",
            `/compute/script/${IDS.alpha}/publish/no-such-uuid`,
            {},
            400,
          ],
          [
            "POST",
            `/compute/script/${IDS.alpha}/publish/release-uuid-3002`,
            {},
            400,
          ],
          // Removing what is not there.
          [
            "DELETE",
            `/compute/script/${IDS.alpha}/variables/1`,
            undefined,
            404,
          ],
          ["DELETE", `/compute/script/${IDS.alpha}/secrets/1`, undefined, 404],
          // Creating a script with no name. A name already taken is not refused: see the test of creation below.
          ["POST", "/compute/script", { ScriptType: 1 }, 400],
          // Hostnames: an unknown zone and a duplicate, as recorded. One held by another zone is answered like a duplicate, by inference. An invalid name is not refused: the API was recorded failing on one (500), and the fake answers alike for every name its pattern rejects.
          ["GET", "/pullzone/2999", undefined, 404],
          [
            "POST",
            `/pullzone/${IDS.alphaZone}/addHostname`,
            { Hostname: "plain.example.org" },
            400,
          ],
          [
            "POST",
            `/pullzone/${IDS.alphaZone}/addHostname`,
            { Hostname: "beta-zone-a.b-cdn.test" },
            400,
          ],
          [
            "POST",
            `/pullzone/${IDS.alphaZone}/addHostname`,
            { Hostname: "not_a_domain" },
            500,
          ],
          // Deleting a pull zone that does not exist. Only the recorder's cleanup deletes one.
          ["DELETE", `/pullzone/${IDS.missing}`, undefined, 404],
          // Removing a system hostname (the fake's invention: no session tries it), or one that is not on the zone (recorded).
          [
            "DELETE",
            `/pullzone/${IDS.alphaZone}/removeHostname`,
            { Hostname: "alpha-zone.b-cdn.test" },
            400,
          ],
          [
            "DELETE",
            `/pullzone/${IDS.alphaZone}/removeHostname`,
            { Hostname: "nowhere.example.net" },
            400,
          ],
          // Force SSL turned on for a hostname without a certificate, as recorded.
          [
            "POST",
            `/pullzone/${IDS.alphaZone}/setForceSSL`,
            { Hostname: "plain.example.org", ForceSSL: true },
            400,
          ],
          // Force SSL on a hostname the zone does not have.
          [
            "POST",
            `/pullzone/${IDS.alphaZone}/setForceSSL`,
            { Hostname: "nowhere.example.net", ForceSSL: true },
            400,
          ],
          // A certificate for a hostname on no zone, and for one whose DNS does not point here.
          [
            "GET",
            "/pullzone/loadFreeCertificate?hostname=nowhere.example.net",
            undefined,
            404,
          ],
          [
            "GET",
            "/pullzone/loadFreeCertificate?hostname=plain.example.org",
            undefined,
            400,
          ],
        ];
        for (const [method, path, body, status] of refusals) {
          const answer = await send(method, path, body);
          expect(`${method} ${path} -> ${answer.status}`).toBe(
            `${method} ${path} -> ${status}`,
          );
        }
      } finally {
        stop();
      }
    });

    test("what is not there is answered 404 with the API's error body, and an unknown release 400 with none", async () => {
      const { send, stop } = start();
      const body = (what: string) => ({
        ErrorKey: "edgeScript.not_found",
        Field: "EdgeScript",
        Message: `The requested ${what} was not found`,
      });
      try {
        for (const [method, path, what] of [
          ["GET", `/compute/script/${IDS.missing}`, "Edge Script"],
          ["DELETE", `/compute/script/${IDS.missing}`, "Edge Script"],
          [
            "DELETE",
            `/compute/script/${IDS.alpha}/variables/1`,
            "environment variable",
          ],
          ["DELETE", `/compute/script/${IDS.alpha}/secrets/1`, "secret"],
        ] as const) {
          expect([path, await send(method, path)]).toEqual([
            path,
            {
              status: 404,
              body: body(what),
              contentType: "application/json; charset=utf-8",
            },
          ]);
        }
        expect(
          await send(
            "POST",
            `/compute/script/${IDS.alpha}/publish/no-such-uuid`,
            {},
          ),
        ).toEqual({ status: 400, body: null, contentType: null });
      } finally {
        stop();
      }
    });

    test("a variable and a secret may hold the same name, and a name is its exact spelling", async () => {
      const { send, stop, fake } = start();
      const variables = `/compute/script/${IDS.alpha}/variables`;
      const secrets = `/compute/script/${IDS.alpha}/secrets`;
      try {
        // `API_TOKEN` is a secret of alpha, `GREETING` a variable.
        expect(
          (
            await send("PUT", variables, {
              Name: "API_TOKEN",
              DefaultValue: "x",
            })
          ).status,
        ).toBe(200);
        expect(
          (await send("PUT", secrets, { Name: "GREETING", Secret: "x" }))
            .status,
        ).toBe(200);
        // Another spelling is another name: created, not updated.
        expect(
          (
            await send("PUT", variables, {
              Name: "greeting",
              DefaultValue: "x",
            })
          ).status,
        ).toBe(200);
        expect(
          (await send("PUT", secrets, { Name: "api_token", Secret: "x" }))
            .status,
        ).toBe(200);
        const entry = fake.state.scripts.get(IDS.alpha);
        expect(
          entry?.script.EdgeScriptVariables.map((held) => held.Name),
        ).toEqual([
          "GREETING",
          "Mixed_Case",
          "REGION",
          "API_TOKEN",
          "greeting",
        ]);
        expect(entry?.secrets.map((held) => held.Name)).toEqual([
          "API_TOKEN",
          "GREETING",
          "api_token",
        ]);
      } finally {
        stop();
      }
    });

    test("a created script answers 201 with a zoned date of seven digits, and reads back with neither", async () => {
      const { send, stop } = start();
      try {
        const created = await send("POST", "/compute/script", {
          Name: "new-script",
          ScriptType: 1,
        });
        const body = created.body as { Id: number; LastModified: string };
        expect([created.status, body.LastModified]).toEqual([
          201,
          "2026-03-05T12:00:00.1234567Z",
        ]);
        const read = (await send("GET", `/compute/script/${body.Id}`)).body as {
          LastModified: string;
          CurrentReleaseId: number;
        };
        expect([read.LastModified, read.CurrentReleaseId]).toEqual([
          "2026-03-05T12:00:00",
          -1,
        ]);
      } finally {
        stop();
      }
    });

    test("a script made with a pull zone: two managed hostnames, schemes on the script's side, a zone that names its script and outlives it", async () => {
      const { send, stop } = start();
      try {
        const created = (
          await send("POST", "/compute/script", {
            Name: "zoned",
            ScriptType: 1,
            CreateLinkedPullZone: true,
          })
        ).body as {
          Id: number;
          DefaultHostname: string;
          SystemHostname: string;
          LinkedPullZones: Array<{ Id: number; DefaultHostname: string }>;
        };
        const linked = created.LinkedPullZones[0];
        expect(created.LinkedPullZones.length).toBe(1);
        expect([created.SystemHostname, created.DefaultHostname]).toEqual([
          "https://zoned-zone.b-cdn.test",
          "https://zoned-zone.bunny-run.test",
        ]);
        expect(linked?.DefaultHostname).toBe(created.DefaultHostname);
        const zone = (await send("GET", `/pullzone/${linked?.Id}`)).body as {
          EdgeScriptId: number;
          Hostnames: Array<Record<string, unknown>>;
        };
        expect(zone.EdgeScriptId).toBe(created.Id);
        expect(
          zone.Hostnames.map((hostname) => [
            hostname.Value,
            hostname.IsSystemHostname,
            hostname.IsManagedHostname,
            hostname.HasCertificate,
            hostname.CertificateProvisionType,
          ]),
        ).toEqual([
          ["zoned-zone.b-cdn.test", true, true, true, 3],
          ["zoned-zone.bunny-run.test", false, true, true, 3],
        ]);
        expect(
          (await send("DELETE", `/compute/script/${created.Id}`)).status,
        ).toBe(204);
        const after = await send("GET", `/pullzone/${linked?.Id}`);
        expect([
          after.status,
          (after.body as { EdgeScriptId: number }).EdgeScriptId,
        ]).toEqual([200, -1]);
      } finally {
        stop();
      }
    });

    test("a name already taken is accepted: a second script of that name, with its own id and no pull zone of its own", async () => {
      const { send, stop } = start();
      try {
        const taken = await send("POST", "/compute/script", {
          Name: "alpha-standalone",
          ScriptType: 1,
          CreateLinkedPullZone: false,
        });
        const body = taken.body as {
          Id: number;
          Name: string;
          LinkedPullZones: unknown[];
        };
        expect([taken.status, body.Name, body.LinkedPullZones]).toEqual([
          201,
          "alpha-standalone",
          [],
        ]);
        expect(body.Id).not.toBe(IDS.alpha);
      } finally {
        stop();
      }
    });

    test("a script with no traffic gets a zero for each step of the window, and no average", async () => {
      const { send, stop } = start();
      const counts = async (query: string) => {
        const body = (
          await send("GET", `/compute/script/${IDS.beta}/statistics${query}`)
        ).body as Record<string, Record<string, number>>;
        const keys = Object.keys(body.RequestsServedChart ?? {});
        return [
          keys.length,
          Object.keys(body.AverageCpuTimeChart ?? {}).length,
          Object.keys(body.TotalCpuTimeChart ?? {}).length,
          keys[0],
          keys.at(-1),
        ];
      };
      try {
        // No window: from a month before the fake's today to today.
        expect(await counts("")).toEqual([
          29,
          0,
          29,
          "2026-02-05T00:00:00Z",
          "2026-03-05T00:00:00Z",
        ]);
        expect(await counts("?dateFrom=2026-03-01")).toEqual([
          5,
          0,
          5,
          "2026-03-01T00:00:00Z",
          "2026-03-05T00:00:00Z",
        ]);
        // An instant and a date alone name the same days, and an hourly window runs to the end of its last day.
        for (const to of ["2026-03-03", "2026-03-03T00:00:00.000Z"]) {
          expect(await counts(`?dateFrom=2026-03-01&dateTo=${to}`)).toEqual([
            3,
            0,
            3,
            "2026-03-01T00:00:00Z",
            "2026-03-03T00:00:00Z",
          ]);
          expect(
            await counts(`?dateFrom=2026-03-01&dateTo=${to}&hourly=true`),
          ).toEqual([
            72,
            0,
            72,
            "2026-03-01T00:00:00Z",
            "2026-03-03T23:00:00Z",
          ]);
        }
      } finally {
        stop();
      }
    });

    test("a request without a known key is answered 401 with the API's error body", async () => {
      const { send, stop } = start();
      try {
        expect(await send("GET", "/compute/script", undefined, null)).toEqual({
          status: 401,
          body: {
            ErrorKey: "authentication.failed",
            Field: null,
            Message: "Authentication is required.",
          },
          contentType: "application/json; charset=utf-8",
        });
        expect(
          (await send("GET", "/compute/script", undefined, "other")).status,
        ).toBe(401);
      } finally {
        stop();
      }
    });

    test("an unknown route is answered 501 and marked unhandled", async () => {
      const { send, stop, fake } = start();
      try {
        expect((await send("GET", "/videolibrary")).status).toBe(501);
        expect(fake.log.at(-1)?.handled).toBe(false);
      } finally {
        stop();
      }
    });

    test("every publish makes a live release of the script's code and archives the previous one", async () => {
      const { send, stop, fake } = start();
      try {
        await send("POST", `/compute/script/${IDS.alpha}/code`, {
          Code: "new code",
        });
        expect(
          (await send("POST", `/compute/script/${IDS.alpha}/publish`, {}))
            .status,
        ).toBe(204);
        const releases = (
          (await send("GET", `/compute/script/${IDS.alpha}/releases`)).body as {
            Items: Array<{ Status: number; Code: string }>;
          }
        ).Items;
        expect(releases.filter((release) => release.Status === 1)).toEqual([
          expect.objectContaining({
            Code: "new code",
            Author: "Fake Author",
            DateReleased: "2026-03-05T12:00:00",
            DatePublished: "2026-03-05T12:00:00",
          }),
        ]);
        // Publishing again, with nothing changed, makes one more release of the same code.
        expect(
          (await send("POST", `/compute/script/${IDS.alpha}/publish`, {}))
            .status,
        ).toBe(204);
        // And so does publishing a script nothing was ever uploaded to.
        expect(
          (await send("POST", `/compute/script/${IDS.gamma}/publish`, {}))
            .status,
        ).toBe(204);
        const after = async (id: number) =>
          (
            (await send("GET", `/compute/script/${id}/releases`)).body as {
              Items: Array<{ Status: number; Code: string }>;
            }
          ).Items.map((release) => [
            release.Status,
            release.Code === "new code",
          ]);
        expect((await after(IDS.alpha)).slice(0, 2)).toEqual([
          [1, true],
          [0, true],
        ]);
        expect(await after(IDS.gamma)).toEqual([[1, false]]);
        // The script names the release that is live.
        const current = async (id: number) => {
          const script = (await send("GET", `/compute/script/${id}`)).body as {
            CurrentReleaseId: number;
          };
          const live = (
            (await send("GET", `/compute/script/${id}/releases`)).body as {
              Items: Array<{ Id: number; Status: number }>;
            }
          ).Items.filter((release) => release.Status === 1);
          return [live.length, live[0]?.Id === script.CurrentReleaseId];
        };
        expect(await current(IDS.alpha)).toEqual([1, true]);
        expect(await current(IDS.gamma)).toEqual([1, true]);
        // Publishing a release by name makes it the live one, and the script says so.
        expect(
          (
            await send(
              "POST",
              `/compute/script/${IDS.alpha}/publish/release-uuid-3004`,
              {},
            )
          ).status,
        ).toBe(204);
        expect(await current(IDS.alpha)).toEqual([1, true]);
        expect(fake.state.scripts.get(IDS.alpha)?.script.CurrentReleaseId).toBe(
          3004,
        );
        // A script holds code from the moment it is created: publishing it at once makes a release of that.
        const created = (
          await send("POST", "/compute/script", {
            Name: "published-at-once",
            ScriptType: 1,
          })
        ).body as { Id: number };
        await send("POST", `/compute/script/${created.Id}/publish`, {});
        const first = (
          (await send("GET", `/compute/script/${created.Id}/releases`))
            .body as { Items: Array<{ Code: string }> }
        ).Items;
        expect(first.map((release) => release.Code)).toEqual([DEFAULT_CODE]);
      } finally {
        stop();
      }
    });

    test("issuing a certificate changes the zone; a silent issuance does not", async () => {
      const { send, stop, fake } = start();
      const certified = async (hostname: string) =>
        (
          (await send("GET", `/pullzone/${IDS.alphaZone}`)).body as {
            Hostnames: Array<{ Value: string; HasCertificate: boolean }>;
          }
        ).Hostnames.find((entry) => entry.Value === hostname)?.HasCertificate;
      try {
        await send("POST", `/pullzone/${IDS.alphaZone}/addHostname`, {
          Hostname: "a.example.net",
        });
        await send("POST", `/pullzone/${IDS.alphaZone}/addHostname`, {
          Hostname: "b.example.net",
        });
        fake.state.certificateSilent.add("b.example.net");
        expect(
          (
            await send(
              "GET",
              "/pullzone/loadFreeCertificate?hostname=a.example.net",
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await send(
              "GET",
              "/pullzone/loadFreeCertificate?hostname=b.example.net",
            )
          ).status,
        ).toBe(200);
        expect(await certified("a.example.net")).toBe(true);
        expect(await certified("b.example.net")).toBe(false);
      } finally {
        stop();
      }
    });

    test("lists page, filter by type, and hold back pull zones unless asked", async () => {
      const { send, stop } = start();
      try {
        const all = (
          await send(
            "GET",
            "/compute/script?type=1&type=2&includeLinkedPullzones=true",
          )
        ).body as {
          Items: Array<{ Id: number; LinkedPullZones: unknown }>;
          HasMoreItems: boolean;
        };
        expect(all.Items.map((item) => item.Id).sort()).toEqual([
          IDS.alpha,
          IDS.beta,
          IDS.gamma,
        ]);
        const bare = (await send("GET", "/compute/script?type=0")).body as {
          Items: Array<{ Id: number; LinkedPullZones: unknown }>;
        };
        expect(
          bare.Items.map((item) => [item.Id, item.LinkedPullZones]),
        ).toEqual([[IDS.delta, null]]);
        const paged = (
          await send(
            "GET",
            `/compute/script/${IDS.alpha}/releases?page=2&perPage=3`,
          )
        ).body as {
          Items: unknown[];
          HasMoreItems: boolean;
          CurrentPage: number;
        };
        expect([
          paged.Items.length,
          paged.HasMoreItems,
          paged.CurrentPage,
        ]).toEqual([1, false, 2]);
      } finally {
        stop();
      }
    });

    test("the release listing holds the whole history from the asked page on, unless a test asks for pages", async () => {
      const { send, stop, fake } = start();
      const listing = async (query: string) => {
        const body = (
          await send("GET", `/compute/script/${IDS.alpha}/releases${query}`)
        ).body as {
          Items: unknown[];
          HasMoreItems: boolean;
          CurrentPage: number;
          TotalItems: number;
        };
        return [
          body.Items.length,
          body.HasMoreItems,
          body.CurrentPage,
          body.TotalItems,
        ];
      };
      try {
        // Alpha has four releases. `perPage` cuts nothing.
        expect(await listing("")).toEqual([4, false, 1, 4]);
        expect(await listing("?page=1&perPage=1")).toEqual([4, false, 1, 4]);
        expect(await listing("?page=2&perPage=1")).toEqual([3, false, 2, 4]);
        expect(await listing("?page=99&perPage=1")).toEqual([0, false, 99, 4]);
        fake.state.pagedReleases = true;
        expect(await listing("?page=1&perPage=1")).toEqual([1, true, 1, 4]);
        expect(await listing("?page=4&perPage=1")).toEqual([1, false, 4, 4]);
      } finally {
        stop();
      }
    });

    test("a fault answers in place of the route, for as many requests as it says", async () => {
      const { send, stop, fake } = start();
      try {
        fake.faults.push({
          method: "GET",
          path: "/compute/script",
          status: 500,
          times: 1,
          after: 1,
        });
        const statuses = [];
        for (let index = 0; index < 3; index++) {
          statuses.push((await send("GET", "/compute/script")).status);
        }
        expect(statuses).toEqual([200, 500, 200]);
      } finally {
        stop();
      }
    });

    test("a storage zone is created: 201 with the zone, its own id and a password in the fake's one form, and the list and a read by its id answer it", async () => {
      const { send, stop, fake } = start();
      try {
        const created = await send("POST", "/storagezone", {
          Name: "fresh-zone",
          Region: "NY",
        });
        const id = fake.state.nextId - 1;
        const zone = {
          Id: id,
          Name: "fresh-zone",
          Region: "NY",
          Password: zonePasswordOf(id),
          Deleted: false,
          PullZones: [],
        };
        expect(created).toEqual({
          status: 201,
          body: zone,
          contentType: "application/json; charset=utf-8",
        });
        expect(id).not.toBe(IDS.storageZone);
        expect((await send("GET", `/storagezone/${id}`)).body).toEqual(zone);
        // The list answers every zone, and a search the ones whose name holds the text.
        expect((await send("GET", "/storagezone")).body).toMatchObject([
          { Name: "assets" },
          { Name: "fresh-zone" },
        ]);
        expect((await send("GET", "/storagezone?search=fresh")).body).toEqual([
          zone,
        ]);
        expect((await send("GET", "/storagezone?search=absent")).body).toEqual(
          [],
        );
        // An id no zone has: the 404 the spec declares, with no body.
        expect(await send("GET", "/storagezone/7999")).toEqual({
          status: 404,
          body: null,
          contentType: null,
        });
      } finally {
        stop();
      }
    });

    test("a pull zone is created: 201 with no body, and the list answers it under its own id with the origin sent and a system hostname in the seeded zones' form", async () => {
      const { send, stop, fake } = start();
      try {
        const created = await send("POST", "/pullzone", {
          Name: "fresh-pull-zone",
          OriginType: 2,
          StorageZoneId: IDS.storageZone,
        });
        expect(created).toEqual({ status: 201, body: null, contentType: null });
        const id = fake.state.nextId - 2;
        const zone = {
          Id: id,
          Name: "fresh-pull-zone",
          OriginUrl: "",
          Enabled: true,
          OriginType: 2,
          StorageZoneId: IDS.storageZone,
          Hostnames: [
            {
              Id: id + 1,
              Value: "fresh-pull-zone.b-cdn.test",
              ForceSSL: false,
              IsSystemHostname: true,
              IsManagedHostname: false,
              HasCertificate: true,
              Certificate: null,
              CertificateKey: null,
              CertificateKeyType: 0,
              CertificateProvisionType: 4,
            },
          ],
        };
        expect((await send("GET", `/pullzone/${id}`)).body).toEqual(zone);
        // The list answers every zone as an array, and a search the ones whose name holds the text.
        // The cast hides that a body is `unknown`, whatever JSON came: it says the list is an array of objects with a name, and the comparison below fails on anything else.
        const all = (await send("GET", "/pullzone")).body as Array<{
          Name: string;
        }>;
        expect(all.map((one) => one.Name)).toEqual([
          "alpha-zone",
          "beta-zone-a",
          "beta-zone-b",
          "stray-zone",
          "fresh-pull-zone",
        ]);
        expect((await send("GET", "/pullzone?search=fresh-pull")).body).toEqual(
          [zone],
        );
        expect((await send("GET", "/pullzone?search=absent")).body).toEqual([]);
        // The storage zone lists the pull zone that serves from it, beside the seeded one.
        expect(
          (await send("GET", `/storagezone/${IDS.storageZone}`)).body,
        ).toMatchObject({
          PullZones: [
            { Id: IDS.strayZone, Name: "stray-zone" },
            { Id: id, Name: "fresh-pull-zone" },
          ],
        });
        // An origin type sent without a storage zone is kept as sent, and so is neither.
        await send("POST", "/pullzone", { Name: "typed-only", OriginType: 2 });
        await send("POST", "/pullzone", { Name: "plain" });
        // The two casts hide that a body is `unknown`: each says a search answers an array, of which the first entry is taken. What an entry holds is left unknown, and asserted below.
        const [typed, plain] = (
          (await send("GET", "/pullzone?search=typed-only")).body as unknown[]
        ).concat(
          (await send("GET", "/pullzone?search=plain")).body as unknown[],
        );
        expect(typed).toMatchObject({ Name: "typed-only", OriginType: 2 });
        expect(typed).not.toHaveProperty("StorageZoneId");
        expect(plain).not.toHaveProperty("OriginType");
        expect(plain).not.toHaveProperty("StorageZoneId");
      } finally {
        stop();
      }
    });

    test("a pull zone is updated: 200 with the zone, which keeps the origin type beside the storage zone's id, each only as sent; a seeded zone states neither before", async () => {
      const { send, stop, fake } = start();
      try {
        const path = `/pullzone/${IDS.alphaZone}`;
        // The cast hides that a body is `unknown`: it says a zone's read answers an object, so that it can be spread below. No key of it is claimed.
        const before = (await send("GET", path)).body as Record<
          string,
          unknown
        >;
        expect(before).not.toHaveProperty("OriginType");
        expect(before).not.toHaveProperty("StorageZoneId");
        expect(before).not.toHaveProperty("EdgeRules");
        const updated = await send("POST", path, {
          OriginType: 2,
          StorageZoneId: IDS.storageZone,
        });
        expect(updated).toEqual({
          status: 200,
          body: { ...before, OriginType: 2, StorageZoneId: IDS.storageZone },
          contentType: "application/json; charset=utf-8",
        });
        expect((await send("GET", path)).body).toEqual(updated.body);
        // The type alone changes the type alone: the id is the one held.
        expect(
          (await send("POST", path, { OriginType: 4 })).body,
        ).toMatchObject({ OriginType: 4, StorageZoneId: IDS.storageZone });
        // A body that names neither changes neither.
        expect((await send("POST", path, { Name: "ignored" })).body).toEqual({
          ...before,
          OriginType: 4,
          StorageZoneId: IDS.storageZone,
        });
        expect(fake.state.pullZones.get(IDS.alphaZone)?.Name).toBe(
          "alpha-zone",
        );
      } finally {
        stop();
      }
    });

    test("an edge rule is added under a Guid of the fake's own, and updated in place by that Guid: 201 with no body both times, and the zone's read shows the rules", async () => {
      const { send, stop } = start();
      try {
        const path = `/pullzone/${IDS.strayZone}`;
        const rule = {
          ActionType: 21,
          ActionParameter1: "1001",
          ActionParameter2: "alpha-standalone",
          Triggers: [
            { Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 },
          ],
          ExtraActions: [{ ActionType: 24 }],
          TriggerMatchingType: 0,
          Description: "",
          Enabled: true,
        };
        const second = {
          ...rule,
          Triggers: [
            { Type: 9, PatternMatches: ["POST"], PatternMatchingType: 0 },
          ],
        };
        const rules = `${path}/edgerules/addOrUpdate`;
        const bare = { status: 201, body: null, contentType: null };
        expect(await send("POST", rules, rule)).toEqual(bare);
        expect(await send("POST", rules, second)).toEqual(bare);
        // The cast hides that a body is `unknown`: it says the zone's read holds its rules as an array. A read with none answers `undefined`, which the comparisons below fail on.
        const read = async () =>
          ((await send("GET", path)).body as { EdgeRules: unknown[] })
            .EdgeRules;
        // The cast hides what a rule holds: it says each has a Guid that is text, which the pattern below then holds the first to.
        const [first, other] = (await read()) as Array<{ Guid: string }>;
        expect(first?.Guid).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
        expect(other?.Guid).not.toBe(first?.Guid);
        expect(await read()).toEqual([
          { ...rule, Guid: first?.Guid },
          { ...second, Guid: other?.Guid },
        ]);
        const changed = {
          ...rule,
          Guid: first?.Guid,
          ActionParameter1: "1002",
          ActionParameter2: "beta-middleware",
        };
        expect(await send("POST", rules, changed)).toEqual(bare);
        // In place: the same Guid, the same position, and the other rule as it was.
        expect(await read()).toEqual([
          changed,
          { ...second, Guid: other?.Guid },
        ]);
      } finally {
        stop();
      }
    });

    describe("what the storage-zone and pull-zone routes answer that no recording and no spec says", () => {
      /** The seeded zone, marked deleted as the API marks one. */
      const markDeleted = (fake: FakeApi): void => {
        for (const zone of fake.state.storageZones) zone.Deleted = true;
      };

      /** A pull zone to add, serving from the seeded storage zone. Invented names. */
      const ADD = {
        Name: "fresh-pull-zone",
        OriginType: 2,
        StorageZoneId: IDS.storageZone,
      };
      /** The update that makes a zone serve from the seeded storage zone. */
      const SERVE = { OriginType: 2, StorageZoneId: IDS.storageZone };
      /** An edge rule the spec describes. */
      const RULE = {
        ActionType: 21,
        ActionParameter1: "1001",
        ActionParameter2: "alpha-standalone",
        Triggers: [
          { Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 },
        ],
        ExtraActions: [{ ActionType: 24 }],
        TriggerMatchingType: 0,
        Description: "",
        Enabled: true,
      };

      /** One test to each line of the list: a line with none does not compile, and one that is not on the list fails below. */
      const HELD: Record<
        (typeof ZONE_INFERENCES)[number],
        (fake: FakeApi, send: Send) => Promise<void>
      > = {
        "a key the fake does not accept answers 401 on the three routes, with the body recorded on a pull-zone read":
          async (fake, send) => {
            const recorded = (
              await send(
                "GET",
                `/pullzone/${IDS.alphaZone}`,
                undefined,
                "other",
              )
            ).body;
            expect(recorded).toEqual({
              Message: "Authorization has been denied for this request.",
            });
            for (const [method, path, body] of [
              ["GET", "/storagezone", undefined],
              ["GET", `/storagezone/${IDS.storageZone}`, undefined],
              ["POST", "/storagezone", { Name: "fresh-zone", Region: "DE" }],
            ] as const) {
              for (const key of ["other", null]) {
                const refused = await send(method, path, body, key);
                expect(refused.status).toBe(401);
                expect(refused.body).toEqual(recorded);
              }
            }
            // Nothing was created by the refused add.
            expect(fake.state.storageZones).toHaveLength(1);
          },
        "GET /storagezone lists a zone marked deleted, with Deleted: true":
          async (fake, send) => {
            // The control: the zone is listed before, and not marked.
            expect((await send("GET", "/storagezone")).body).toMatchObject([
              { Id: IDS.storageZone, Deleted: false },
            ]);
            markDeleted(fake);
            for (const path of [
              "/storagezone",
              "/storagezone?search=assets",
              "/storagezone?includeDeleted=false",
            ]) {
              expect((await send("GET", path)).body).toMatchObject([
                { Id: IDS.storageZone, Name: "assets", Deleted: true },
              ]);
            }
          },
        "GET /storagezone/{id} of a zone marked deleted answers 200 with Deleted: true":
          async (fake, send) => {
            markDeleted(fake);
            const read = await send("GET", `/storagezone/${IDS.storageZone}`);
            expect(read.status).toBe(200);
            expect(read.body).toMatchObject({
              Id: IDS.storageZone,
              Name: "assets",
              Deleted: true,
            });
          },
        "POST /storagezone with a name in use answers 400 with the error key storagezone.name_taken":
          async (fake, send) => {
            const taken = {
              status: 400,
              body: {
                ErrorKey: "storagezone.name_taken",
                Field: "Name",
                Message: "The storage zone name is already taken.",
              },
              contentType: "application/json; charset=utf-8",
            };
            const add = { Name: "assets", Region: "DE" };
            expect(await send("POST", "/storagezone", add)).toEqual(taken);
            // A zone marked deleted still holds its name.
            markDeleted(fake);
            expect(await send("POST", "/storagezone", add)).toEqual(taken);
            expect(fake.state.storageZones).toHaveLength(1);
            // The control: a name in other letter case is another name, and is created.
            expect(
              (await send("POST", "/storagezone", { ...add, Name: "Assets" }))
                .status,
            ).toBe(201);
          },
        "POST /storagezone without a name or a region answers 400 with the error key storagezone.invalid":
          async (fake, send) => {
            for (const [body, field] of [
              [{ Region: "DE" }, "Name"],
              [{ Name: "", Region: "DE" }, "Name"],
              [{ Name: 7, Region: "DE" }, "Name"],
              [{ Name: "fresh-zone" }, "Region"],
              [{ Name: "fresh-zone", Region: "" }, "Region"],
              [{}, "Name"],
            ] as const) {
              const refused = await send("POST", "/storagezone", body);
              expect(refused.status).toBe(400);
              expect(refused.body).toMatchObject({
                ErrorKey: "storagezone.invalid",
                Field: field,
              });
            }
            expect(fake.state.storageZones).toHaveLength(1);
          },
        "a key the fake does not accept answers 401 on the four pull-zone routes, with the body recorded on a pull-zone read":
          async (fake, send) => {
            const recorded = {
              Message: "Authorization has been denied for this request.",
            };
            const zones = fake.state.pullZones.size;
            for (const [method, path, body] of [
              ["GET", "/pullzone", undefined],
              ["POST", "/pullzone", ADD],
              ["POST", `/pullzone/${IDS.strayZone}`, SERVE],
              [
                "POST",
                `/pullzone/${IDS.strayZone}/edgerules/addOrUpdate`,
                RULE,
              ],
            ] as const) {
              for (const key of ["other", null]) {
                const refused = await send(method, path, body, key);
                expect(refused.status).toBe(401);
                expect(refused.body).toEqual(recorded);
              }
            }
            // Nothing was written by a refused request.
            expect(fake.state.pullZones.size).toBe(zones);
            expect(fake.state.pullZones.get(IDS.strayZone)).not.toHaveProperty(
              "EdgeRules",
            );
          },
        "POST /pullzone with a name in use answers 400 with the error key pullzone.name_taken; whether the API refuses such a name is asked of the owner's first real deploy, in the checklist's section on a second pull zone of the same name":
          async (fake, send) => {
            const zones = fake.state.pullZones.size;
            expect(
              await send("POST", "/pullzone", { ...ADD, Name: "stray-zone" }),
            ).toEqual({
              status: 400,
              body: {
                ErrorKey: "pullzone.name_taken",
                Field: "Name",
                Message: "The pull zone name is already taken.",
              },
              contentType: "application/json; charset=utf-8",
            });
            expect(fake.state.pullZones.size).toBe(zones);
            // The control: a name in other letter case is another name, and is created.
            expect(
              (await send("POST", "/pullzone", { ...ADD, Name: "Stray-zone" }))
                .status,
            ).toBe(201);
          },
        "POST /pullzone and POST /pullzone/{id} with a storage zone id that is not there answer 400 with the error key pullzone.storagezone_not_found":
          async (fake, send) => {
            const zones = fake.state.pullZones.size;
            const elsewhere = {
              ...SERVE,
              StorageZoneId: IDS.storageZone + 900,
            };
            const refused = {
              status: 400,
              body: {
                ErrorKey: "pullzone.storagezone_not_found",
                Field: "StorageZoneId",
                Message: "The requested storage zone was not found.",
              },
              contentType: "application/json; charset=utf-8",
            };
            expect(
              await send("POST", "/pullzone", { ...ADD, ...elsewhere }),
            ).toEqual(refused);
            expect(
              await send("POST", `/pullzone/${IDS.strayZone}`, elsewhere),
            ).toEqual(refused);
            expect(fake.state.pullZones.size).toBe(zones);
            const stray = fake.state.pullZones.get(IDS.strayZone);
            expect(stray).not.toHaveProperty("StorageZoneId");
            expect(stray).not.toHaveProperty("OriginType");
            // The control: the storage zone that is there is accepted by both.
            expect((await send("POST", "/pullzone", ADD)).status).toBe(201);
            expect(
              (await send("POST", `/pullzone/${IDS.strayZone}`, SERVE)).status,
            ).toBe(200);
          },
        "POST /pullzone without a name, and a rule that is not one the spec describes, answer 400 with the error key pullzone.invalid":
          async (fake, send) => {
            const zones = fake.state.pullZones.size;
            for (const body of [SERVE, { ...ADD, Name: "" }, { Name: 7 }, {}]) {
              const refused = await send("POST", "/pullzone", body);
              expect(refused.status).toBe(400);
              expect(refused.body).toMatchObject({
                ErrorKey: "pullzone.invalid",
                Field: "Name",
              });
            }
            expect(fake.state.pullZones.size).toBe(zones);
            const rules = `/pullzone/${IDS.strayZone}/edgerules/addOrUpdate`;
            for (const body of [
              { ...RULE, ActionType: 99 },
              { ...RULE, Triggers: "404" },
              { ...RULE, Unknown: true },
              [RULE],
            ]) {
              const refused = await send("POST", rules, body);
              expect(refused.status).toBe(400);
              expect(refused.body).toMatchObject({
                ErrorKey: "pullzone.invalid",
                Field: "EdgeRule",
              });
            }
            expect(fake.state.pullZones.get(IDS.strayZone)).not.toHaveProperty(
              "EdgeRules",
            );
          },
        "POST /pullzone/{id} and the rule add on a zone that is not there answer 404 with the recorded key pullZone.not_found":
          async (_fake, send) => {
            const recorded = await send("GET", "/pullzone/2999");
            expect(recorded.status).toBe(404);
            expect(recorded.body).toEqual({
              ErrorKey: "pullZone.not_found",
              Field: "PullZone",
              Message: "The requested Pull Zone was not found",
            });
            expect(await send("POST", "/pullzone/2999", SERVE)).toEqual(
              recorded,
            );
            expect(
              await send("POST", "/pullzone/2999/edgerules/addOrUpdate", RULE),
            ).toEqual(recorded);
          },
        "a rule update with a Guid the zone does not have answers 404 with the error key pullzone.edgerule_not_found":
          async (fake, send) => {
            const rules = `/pullzone/${IDS.strayZone}/edgerules/addOrUpdate`;
            expect((await send("POST", rules, RULE)).status).toBe(201);
            const before = structuredClone(
              fake.state.pullZones.get(IDS.strayZone)?.EdgeRules,
            );
            expect(before).toHaveLength(1);
            expect(
              await send("POST", rules, {
                ...RULE,
                Guid: "00000000-0000-4000-8000-00000000ffff",
              }),
            ).toEqual({
              status: 404,
              body: {
                ErrorKey: "pullzone.edgerule_not_found",
                Field: "Guid",
                Message: "The requested edge rule was not found",
              },
              contentType: "application/json; charset=utf-8",
            });
            // A rule of another zone is not this zone's.
            expect(
              (
                await send(
                  "POST",
                  `/pullzone/${IDS.alphaZone}/edgerules/addOrUpdate`,
                  { ...RULE, Guid: before?.[0]?.Guid },
                )
              ).status,
            ).toBe(404);
            expect(fake.state.pullZones.get(IDS.strayZone)?.EdgeRules).toEqual(
              before,
            );
          },
        "an update of a rule marked read-only answers 400 with the error key pullzone.edgerule_readonly":
          async (fake, send) => {
            const rules = `/pullzone/${IDS.strayZone}/edgerules/addOrUpdate`;
            await send("POST", rules, RULE);
            const zone = fake.state.pullZones.get(IDS.strayZone);
            const [held] = zone?.EdgeRules ?? [];
            if (zone === undefined || held === undefined) {
              throw new Error("the rule was not added");
            }
            const update = {
              ...RULE,
              Guid: held.Guid,
              ActionParameter2: "new",
            };
            // The control: the same update of a rule that is not marked is accepted.
            expect((await send("POST", rules, update)).status).toBe(201);
            zone.EdgeRules = (zone.EdgeRules ?? []).map((rule) => ({
              ...rule,
              ReadOnly: true,
            }));
            const marked = structuredClone(zone.EdgeRules);
            expect(marked).toMatchObject([
              { Guid: held.Guid, ActionParameter2: "new", ReadOnly: true },
            ]);
            expect(
              await send("POST", rules, { ...update, ActionParameter2: "x" }),
            ).toEqual({
              status: 400,
              body: {
                ErrorKey: "pullzone.edgerule_readonly",
                Field: "Guid",
                Message: "The edge rule is read-only.",
              },
              contentType: "application/json; charset=utf-8",
            });
            expect(zone.EdgeRules).toEqual(marked);
          },
        "the 201 of POST /pullzone and of the rule add carry no body; a fault sends one":
          async (fake, send) => {
            const rules = `/pullzone/${IDS.strayZone}/edgerules/addOrUpdate`;
            const bare = { status: 201, body: null, contentType: null };
            expect(await send("POST", "/pullzone", ADD)).toEqual(bare);
            expect(await send("POST", rules, RULE)).toEqual(bare);
            // With its `Guid`, the same route updates, and answers the same.
            const guid = fake.state.pullZones.get(IDS.strayZone)?.EdgeRules?.[0]
              ?.Guid;
            expect(await send("POST", rules, { ...RULE, Guid: guid })).toEqual(
              bare,
            );
            fake.faults.push(
              {
                method: "POST",
                path: "/pullzone",
                status: 201,
                body: { Id: 9100, Name: "from-a-fault" },
              },
              { method: "POST", path: rules, status: 201, body: RULE },
            );
            expect(
              (await send("POST", "/pullzone", { ...ADD, Name: "another" }))
                .body,
            ).toEqual({ Id: 9100, Name: "from-a-fault" });
            expect((await send("POST", rules, RULE)).body).toEqual(RULE);
          },
        "a storage zone answers with the pull zones that serve from it: one repointed to another storage zone leaves the first one's list and joins the second's":
          async (fake, send) => {
            const stray = { Id: IDS.strayZone, Name: "stray-zone" };
            const listOf = async (id: number) =>
              (await send("GET", `/storagezone/${id}`)).body;
            await send("POST", "/storagezone", {
              Name: "second-zone",
              Region: "DE",
            });
            const second = fake.state.storageZones.find(
              (zone) => zone.Name === "second-zone",
            )?.Id;
            if (second === undefined) {
              throw new Error("the second storage zone was not created");
            }
            // The control: before, the seeded zone lists it and the new one lists nothing.
            expect(await listOf(IDS.storageZone)).toMatchObject({
              PullZones: [stray],
            });
            expect(await listOf(second)).toMatchObject({ PullZones: [] });
            const repointed = await send("POST", `/pullzone/${IDS.strayZone}`, {
              OriginType: 2,
              StorageZoneId: second,
            });
            expect(repointed.status).toBe(200);
            expect(await listOf(IDS.storageZone)).toMatchObject({
              PullZones: [],
            });
            expect(await listOf(second)).toMatchObject({ PullZones: [stray] });
            // Pointed at the zone it already serves from, it is listed once.
            await send("POST", `/pullzone/${IDS.strayZone}`, {
              OriginType: 2,
              StorageZoneId: second,
            });
            expect(await listOf(second)).toMatchObject({ PullZones: [stray] });
          },
      };

      test("the list names exactly what is held here", () => {
        expect(Object.keys(HELD).sort()).toEqual([...ZONE_INFERENCES].sort());
        expect(new Set(ZONE_INFERENCES).size).toBe(ZONE_INFERENCES.length);
      });

      for (const inference of ZONE_INFERENCES) {
        test(inference, async () => {
          const { send, stop, fake } = start();
          try {
            await HELD[inference](fake, send);
          } finally {
            stop();
          }
        });
      }
    });

    test("GET /user answers the seeded account's id and no other field; a key the fake does not accept is answered its usual 401", async () => {
      const { send, stop, fake } = start();
      try {
        const answered = await send("GET", "/user");
        expect(answered).toEqual({
          status: 200,
          body: { AccountId: ACCOUNT_ID },
          contentType: "application/json; charset=utf-8",
        });
        // The id is the state's: a test that needs another account sets it.
        fake.state.accountId = "another-account";
        expect((await send("GET", "/user")).body).toEqual({
          AccountId: "another-account",
        });
        for (const key of ["other", null]) {
          const refused = await send("GET", "/user", undefined, key);
          expect(refused.status).toBe(401);
          // Not Core's recorded sentence: nothing was recorded for this route, so it gets the fake's default.
          expect(refused.body).toEqual({
            ErrorKey: "authentication.failed",
            Field: null,
            Message: "Authentication is required.",
          });
        }
        // Only a GET is served.
        expect((await send("POST", "/user", {})).status).toBe(501);
      } finally {
        stop();
      }
    });

    test("the seed carries the canaries a leak test needs", async () => {
      const { send, stop } = start();
      try {
        const script = JSON.stringify(
          (await send("GET", `/compute/script/${IDS.alpha}`)).body,
        );
        const zone = JSON.stringify(
          (await send("GET", `/pullzone/${IDS.alphaZone}`)).body,
        );
        expect(script).toContain(CANARY.deploymentKey);
        expect(zone).toContain(CANARY.certificateKey);
      } finally {
        stop();
      }
    });
  });
}

describe("the storage-zone routes and the fake storage host", () => {
  const KEYED = { AccessKey: KEY, "content-type": "application/json" };
  const add = (fake: FakeApi, name: string) =>
    fake.handle(
      new Request("http://fake.test/storagezone", {
        method: "POST",
        headers: KEYED,
        body: JSON.stringify({ Name: name, Region: "DE" }),
      }),
    );

  test("the routes no recording ties are the seven written from the generated client and the one typed by hand, and nothing else is", () => {
    expect([...FROM_SPEC].sort()).toEqual([
      "GET /pullzone",
      "GET /storagezone",
      "GET /storagezone/{id}",
      "GET /user",
      "POST /pullzone",
      "POST /pullzone/{id}",
      "POST /pullzone/{id}/edgerules/addOrUpdate",
      "POST /storagezone",
    ]);
    expect([...HAND_TYPED]).toEqual(["GET /user"]);
  });

  test("a zone the fake creates is in the storage host's store it was made with: under its name, with its id, its password and its region, and no file", async () => {
    const storage = createFakeStorage();
    const fake = createFakeApi({ validKeys: [KEY], storage: storage.state });
    expect((await add(fake, "fresh-zone")).status).toBe(201);
    const created = fake.state.storageZones.at(-1);
    if (created === undefined) throw new Error("the fake holds no zone");
    expect(created.Name).toBe("fresh-zone");
    const held = storage.state.zones.get("fresh-zone");
    expect(held).toEqual({
      id: created.Id,
      password: created.Password,
      region: "DE",
      deleted: false,
      files: new Map(),
      directories: new Set(),
    });
    expect([...storage.state.zones.keys()]).toEqual(["assets", "fresh-zone"]);
    // The storage host opens it with that password, and with no other.
    const list = (key: string) =>
      storage.handle(
        new Request("http://storage.test/fresh-zone/", {
          headers: { AccessKey: key },
        }),
      );
    expect((await list(created.Password)).status).toBe(200);
    expect((await list(CANARY.zonePassword)).status).toBe(401);
    expect((await list(KEY)).status).toBe(401);
    // A refused add puts nothing there.
    expect((await add(fake, "fresh-zone")).status).toBe(400);
    expect((await add(fake, "assets")).status).toBe(400);
    expect(storage.state.zones.size).toBe(2);
  });

  test("made with no store, the fake creates the zone all the same", async () => {
    const fake = createFakeApi({ validKeys: [KEY] });
    expect((await add(fake, "fresh-zone")).status).toBe(201);
    expect(fake.state.storageZones.map((zone) => zone.Name)).toEqual([
      "assets",
      "fresh-zone",
    ]);
  });

  test("every zone password the fake holds is in its one stated form, the seeded one and a created one, and the form finds nothing else", async () => {
    const storage = createFakeStorage();
    const fake = createFakeApi({ validKeys: [KEY], storage: storage.state });
    await add(fake, "fresh-zone");
    await add(fake, "another-zone");
    const passwords = [
      ...fake.state.storageZones.map((zone) => zone.Password),
      ...[...storage.state.zones.values()].map((zone) => zone.password),
    ];
    expect(passwords).toHaveLength(6);
    expect(new Set(passwords).size).toBe(3);
    const whole = new RegExp(`^(?:${ZONE_PASSWORD_FORM.source})$`);
    for (const password of passwords) expect(password).toMatch(whole);
    expect(CANARY.zonePassword).toMatch(whole);
    // The form finds each of them inside a text, and counts them.
    const found = [
      ...(JSON.stringify(fake.state.storageZones).match(
        new RegExp(ZONE_PASSWORD_FORM.source, "g"),
      ) ?? []),
    ];
    expect(found).toEqual(fake.state.storageZones.map((zone) => zone.Password));
    // The controls: the account's key, another canary of the seed, and a password of another shape.
    for (const other of [
      KEY,
      CANARY.deploymentKey,
      "zone-password-9001",
      "CANARY-zone-password-x-do-not-print",
    ]) {
      expect(other).not.toMatch(ZONE_PASSWORD_FORM);
    }
  });
});

describe("on the Effect transport", () => {
  // The contracts of the scripting adapters will mount this handler through the kit, both ways.
  for (const mount of ["inMemory", "served"] as const) {
    effectTest(
      `${mount}: a client's request reaches the handler and its answer comes back`,
      () =>
        Effect.gen(function* () {
          const fake = createFakeApi({ validKeys: [KEY] });
          const { baseUrl, http } = yield* fakeApi(fake.handle)[mount];
          const response = yield* Effect.flatMap(
            HttpClient.HttpClient,
            (client) =>
              client.execute(
                HttpClientRequest.get(
                  `${baseUrl}/compute/script/${IDS.alpha}`,
                ).pipe(HttpClientRequest.setHeader("AccessKey", KEY)),
              ),
          ).pipe(Effect.provide(http));
          expect(response.status).toBe(200);
          expect(yield* response.json).toMatchObject({ Id: IDS.alpha });
        }),
    );
  }
});
