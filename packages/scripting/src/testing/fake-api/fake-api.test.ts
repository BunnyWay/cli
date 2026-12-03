import { describe, expect, test } from "bun:test";
import { effectTest, fakeApi } from "@bunny.net/effect-kit/testing";
import { HttpClient, HttpClientRequest } from "@effect/platform";
import { Effect } from "effect";
import { createFakeApi, type FakeApi } from "./handler.ts";
import { CANARY, IDS } from "./seed.ts";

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
        expect(put).toEqual({ status: 204, body: null, contentType: null });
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
        await send("PUT", `/compute/script/${IDS.gamma}/secrets`, {
          Name: "TOKEN",
          Secret: "stored-not-returned",
        });
        const list = await send("GET", `/compute/script/${IDS.gamma}/secrets`);
        expect(JSON.stringify(list.body)).not.toContain("stored-not-returned");
        expect(fake.state.scripts.get(IDS.gamma)?.secrets[0]?.value).toBe(
          "stored-not-returned",
        );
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
          // A name held by the other kind, in both directions.
          [
            "PUT",
            `/compute/script/${IDS.alpha}/variables`,
            { Name: "api_token", DefaultValue: "x" },
            400,
          ],
          [
            "PUT",
            `/compute/script/${IDS.alpha}/secrets`,
            { Name: "greeting", Secret: "x" },
            400,
          ],
          // Publishing with nothing to publish, a release that does not exist, a deleted one.
          ["POST", `/compute/script/${IDS.alpha}/publish`, {}, 400],
          [
            "POST",
            `/compute/script/${IDS.alpha}/publish/no-such-uuid`,
            {},
            404,
          ],
          [
            "POST",
            `/compute/script/${IDS.alpha}/publish/release-uuid-3002`,
            {},
            404,
          ],
          // Removing what is not there.
          [
            "DELETE",
            `/compute/script/${IDS.alpha}/variables/1`,
            undefined,
            404,
          ],
          ["DELETE", `/compute/script/${IDS.alpha}/secrets/1`, undefined, 404],
          // Creating a script with a taken name, or none.
          [
            "POST",
            "/compute/script",
            { Name: "alpha-standalone", ScriptType: 1 },
            400,
          ],
          ["POST", "/compute/script", { ScriptType: 1 }, 400],
          // Hostnames: an unknown zone, a duplicate, one held by another zone, an invalid name.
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
            400,
          ],
          // Removing a system hostname, or one that is not on the zone.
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
            400,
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

    test("a request without a known key is answered 401 with no body", async () => {
      const { send, stop } = start();
      try {
        expect(await send("GET", "/compute/script", undefined, null)).toEqual({
          status: 401,
          body: null,
          contentType: null,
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

    test("publishing uploaded code creates a live release and archives the previous one", async () => {
      const { send, stop } = start();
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
          expect.objectContaining({ Code: "new code" }),
        ]);
        // And then there is nothing left to publish.
        expect(
          (await send("POST", `/compute/script/${IDS.alpha}/publish`, {}))
            .status,
        ).toBe(400);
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
