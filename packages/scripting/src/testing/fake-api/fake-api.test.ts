import { describe, expect, test } from "bun:test";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { HttpClient, HttpClientRequest } from "@effect/platform";
import { Effect } from "effect";
import { createFakeApi, type FakeApi } from "./handler.ts";
import { CANARY, DEFAULT_CODE, IDS } from "./seed.ts";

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
