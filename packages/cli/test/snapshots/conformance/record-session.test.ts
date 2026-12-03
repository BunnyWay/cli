import { afterAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakeApi, IDS, seedState } from "@bunny.net/scripting/testing";
import { countLiteral } from "./literal-search.ts";
import {
  insideGitWorkTree,
  insideOwnTree,
  ownTree,
  resolveOutsideRepo,
} from "./outside-repo.ts";
import {
  main,
  parseArguments,
  recordingOrigin,
  SIGNALS,
  type Surroundings,
  scrubber,
  unsafeEnvironment,
} from "./record-session.ts";
import { snapshot } from "./replay.ts";
import {
  keyProblem,
  linkedZone,
  runSession,
  SESSION_FAKES,
  zoneIsTheSessions,
} from "./sessions.ts";
import type { Capture } from "./types.ts";

const KEY = "fake-recorder-key-not-a-real-key";
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "conformance-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const listenersBefore = Object.fromEntries(
  SIGNALS.map((signal) => [signal, process.listenerCount(signal)]),
);

function surroundings(env: Record<string, string | undefined> = {}) {
  const fake = createFakeApi({ validKeys: [KEY] });
  const printed: string[] = [];
  const io: Surroundings = {
    env,
    transport: fake.handle,
    log: (line) => printed.push(line),
    error: (line) => printed.push(line),
  };
  return { fake, printed, io };
}

describe("where a capture may be written", () => {
  test("not inside this repository", () => {
    expect(() => resolveOutsideRepo(join(import.meta.dir, "captures"))).toThrow(
      "--out is inside this repository. Captures stay outside.",
    );
    expect(() => resolveOutsideRepo("captures")).toThrow(
      "--out is inside this repository. Captures stay outside.",
    );
  });

  test("not inside another work tree, whether .git is a directory or a file", () => {
    const repository = join(scratch, "other-repo");
    mkdirSync(join(repository, ".git"), { recursive: true });
    const linked = join(scratch, "linked-tree");
    mkdirSync(linked);
    writeFileSync(join(linked, ".git"), "gitdir: elsewhere\n");
    for (const root of [repository, linked]) {
      expect(insideGitWorkTree(join(root, "not", "yet", "there"))).toBe(true);
      expect(() => resolveOutsideRepo(join(root, "captures"))).toThrow(
        "--out is inside a git work tree. Captures stay outside any repository.",
      );
    }
  });

  test("a directory outside any work tree, existing or not", () => {
    const out = join(scratch, "plain", "captures");
    expect(insideGitWorkTree(out)).toBe(false);
    expect(resolveOutsideRepo(out)).toBe(out);
  });
});

describe("arguments", () => {
  test("a script session", () => {
    expect(parseArguments(["script", "--out", "/x", "--yes"])).toEqual({
      session: "script",
      out: "/x",
      dryRun: false,
      yes: true,
      issue: false,
      pullZoneId: undefined,
      domain: undefined,
      apiHost: undefined,
    });
    expect(
      parseArguments([
        "script",
        "--out",
        "/x",
        "--api-host",
        "Staging.Api.Test",
      ]).apiHost,
    ).toBe("staging.api.test");
  });

  test("a pull-zone session", () => {
    expect(
      parseArguments([
        "pullzone",
        "--pull-zone",
        "2004",
        "--domain",
        "Shop.Example.com",
        "--issue",
        "--out",
        "/x",
        "--dry-run",
      ]),
    ).toEqual({
      session: "pullzone",
      out: "/x",
      dryRun: true,
      yes: false,
      issue: true,
      pullZoneId: 2004,
      domain: "shop.example.com",
      apiHost: undefined,
    });
  });

  const refused: Array<[string, string[], string]> = [
    [
      "no session",
      ["--out", "/x"],
      "Name one session: script, creation or pullzone.",
    ],
    [
      "an unknown session",
      ["dns", "--out", "/x"],
      "Name one session: script, creation or pullzone.",
    ],
    ["no --out", ["script"], "--out is required."],
    [
      "--out without a value",
      ["script", "--out", "--yes"],
      "--out needs a value.",
    ],
    [
      "a key on the command line",
      ["script", "--out", "/x", "--api-key", KEY],
      "Unknown flag --api-key.",
    ],
    [
      "a pull zone without an id",
      ["pullzone", "--domain", "a.example.com", "--out", "/x"],
      "--pull-zone needs a pull zone id.",
    ],
    [
      "a pull zone id that is not a number",
      [
        "pullzone",
        "--pull-zone",
        "abc",
        "--domain",
        "a.example.com",
        "--out",
        "/x",
      ],
      "--pull-zone needs a pull zone id.",
    ],
    [
      "a domain with a scheme",
      [
        "pullzone",
        "--pull-zone",
        "1",
        "--domain",
        "https://a.example.com",
        "--out",
        "/x",
      ],
      "--domain needs a hostname, without a scheme.",
    ],
    [
      "--issue on the script session",
      ["script", "--issue", "--out", "/x"],
      "--pull-zone, --domain and --issue belong to the pullzone session.",
    ],
  ];
  for (const [name, argv, message] of refused) {
    test(`refuses ${name}`, () => {
      expect(() => parseArguments(argv)).toThrow(message);
    });
  }
});

describe("the recorder", () => {
  test("refuses an --out inside the repository before anything else", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(import.meta.dir, "fixtures", "raw");
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
    expect(printed[0]).toBe(
      "--out is inside this repository. Captures stay outside.",
    );
    expect(fake.log).toEqual([]);
  });

  test("--dry-run prints the plan and sends nothing, even with --yes", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "dry");
    expect(await main(["script", "--out", out, "--dry-run", "--yes"], io)).toBe(
      0,
    );
    expect(fake.log).toEqual([]);
    expect(printed).toContain("Dry run: nothing was sent.");
    expect(printed).toContain("It will create, and remove again:");
    const text = printed.join("\n");
    expect(text).toContain("script/create");
    expect(text).toContain("DELETE /compute/script/{id}");
    expect(countLiteral(text, KEY)).toBe(0);
    expect(() => readdirSync(out)).toThrow();
  });

  test("without --yes it prints the plan, sends nothing and fails", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    expect(await main(["script", "--out", join(scratch, "no-yes")], io)).toBe(
      1,
    );
    expect(fake.log).toEqual([]);
    expect(printed[printed.length - 1]).toBe(
      "Nothing was sent. Run again with --yes to record.",
    );
  });

  test("reads the key from BUNNY_RECORD_API_KEY and from no other variable", async () => {
    const { fake, printed, io } = surroundings({
      BUNNYNET_API_KEY: KEY,
      BUNNY_API_KEY: KEY,
    });
    expect(
      await main(["script", "--out", join(scratch, "no-key"), "--yes"], io),
    ).toBe(1);
    expect(printed[printed.length - 1]).toBe(
      "BUNNY_RECORD_API_KEY is not set.",
    );
    expect(fake.log).toEqual([]);
  });

  test("goes to the production API unless BUNNY_RECORD_API_URL names another host AND --api-host repeats it", async () => {
    const hosts = async (env: Record<string, string>, extra: string[] = []) => {
      const { fake, printed, io } = surroundings({
        BUNNY_RECORD_API_KEY: KEY,
        ...env,
      });
      const seen = new Set<string>();
      const redirects = new Set<string>();
      const out = join(scratch, `origin-${crypto.randomUUID()}`);
      const code = await main(["script", "--out", out, "--yes", ...extra], {
        ...io,
        transport: (request) => {
          seen.add(new URL(request.url).origin);
          redirects.add(request.redirect);
          return fake.handle(request);
        },
      });
      return {
        code,
        seen: [...seen],
        redirects: [...redirects],
        printed: printed.join("\n"),
      };
    };
    const staging = { BUNNY_RECORD_API_URL: "https://staging.api.test/" };

    const production = await hosts({});
    expect(production.seen).toEqual(["https://api.bunny.net"]);
    // The key must not follow a redirect to another host: every request refuses one.
    expect(production.redirects).toEqual(["error"]);
    // The CLI's own variable is not the recorder's.
    expect(
      (await hosts({ BUNNYNET_API_URL: "https://elsewhere.test" })).seen,
    ).toEqual(["https://api.bunny.net"]);

    // The variable alone moves nothing: a dotenv file can set it.
    for (const extra of [
      [],
      ["--api-host", "other.api.test"],
      // The whole host, port included, and nothing that merely ends like it.
      ["--api-host", "api.test"],
      ["--api-host", "staging.api.test:8443"],
      ["--api-host", "evil-staging.api.test"],
    ]) {
      const refused = await hosts(staging, extra);
      expect(refused.code).toBe(1);
      expect(refused.seen).toEqual([]);
      expect(refused.printed).toBe(
        extra.length === 0
          ? "BUNNY_RECORD_API_URL names a host that is not the production API. To record there, give that host again with --api-host. Nothing was sent."
          : "--api-host is not the host BUNNY_RECORD_API_URL names. Give the two the same host, port included. Nothing was sent.",
      );
    }
    // A port is part of the host: the flag must carry it too.
    const ported = { BUNNY_RECORD_API_URL: "https://staging.api.test:8443" };
    expect((await hosts(ported, ["--api-host", "staging.api.test"])).code).toBe(
      1,
    );
    expect(
      (await hosts(ported, ["--api-host", "staging.api.test:8443"])).seen,
    ).toEqual(["https://staging.api.test:8443"]);
    // Nor does the flag alone.
    const flagOnly = await hosts({}, ["--api-host", "staging.api.test"]);
    expect(flagOnly.code).toBe(1);
    expect(flagOnly.seen).toEqual([]);

    const staged = await hosts(staging, ["--api-host", "staging.api.test"]);
    expect(staged.code).toBe(0);
    expect(staged.seen).toEqual(["https://staging.api.test"]);
    expect(staged.redirects).toEqual(["error"]);
    expect(staged.printed).toContain(
      'Session "script" against https://staging.api.test.',
    );
    expect(staged.printed).toContain("That is not the production API");
  });

  test("a deployment under a path prefix: every request goes under it, and the capture holds the routes without it", async () => {
    expect(recordingOrigin("https://staging.api.test/edge/api/")).toEqual({
      origin: "https://staging.api.test/edge/api",
    });
    const { fake, io } = surroundings({
      BUNNY_RECORD_API_KEY: KEY,
      BUNNY_RECORD_API_URL: "https://staging.api.test/edge/api/",
    });
    const sent: string[] = [];
    const out = join(scratch, "prefixed");
    expect(
      await main(
        ["script", "--out", out, "--yes", "--api-host", "staging.api.test"],
        {
          ...io,
          transport: (request) => {
            const url = new URL(request.url);
            sent.push(url.pathname);
            // The fake serves the routes at its root: hand it the request without the prefix.
            url.pathname = url.pathname.replace(/^\/edge\/api/, "");
            return fake.handle(new Request(url.toString(), request));
          },
        },
      ),
    ).toBe(0);
    expect(sent.length).toBeGreaterThan(40);
    expect(sent.every((path) => path.startsWith("/edge/api/compute/"))).toBe(
      true,
    );
    const capture = JSON.parse(
      readFileSync(join(out, "script.json"), "utf8"),
    ) as Capture;
    expect(capture.complete).toBe(true);
    expect(JSON.stringify(capture)).not.toContain("edge/api");
  });

  test.each([
    ["plain HTTP", "http://staging.api.test", "it is not HTTPS"],
    [
      "a user and a password",
      "https://u:p@staging.api.test",
      "it carries a user or a password",
    ],
    [
      "a path that is not a plain prefix",
      "https://staging.api.test/a/b%2Fc",
      "its path is not a plain prefix",
    ],
    [
      "a dotted path",
      "https://staging.api.test/v2.1",
      "its path is not a plain prefix",
    ],
    [
      "a query",
      "https://staging.api.test/?key=1",
      "it has a query or a fragment",
    ],
    [
      "a fragment",
      "https://staging.api.test/#x",
      "it has a query or a fragment",
    ],
    ["something that is not a URL", "staging", "it is not a URL"],
  ])("refuses a BUNNY_RECORD_API_URL with %s, before anything is sent or planned", async (_name, url, problem) => {
    expect(recordingOrigin(url)).toEqual({ problem });
    const { fake, printed, io } = surroundings({
      BUNNY_RECORD_API_KEY: KEY,
      BUNNY_RECORD_API_URL: url,
    });
    expect(
      await main(["script", "--out", join(scratch, "bad-origin"), "--yes"], io),
    ).toBe(1);
    expect(printed).toEqual([
      `BUNNY_RECORD_API_URL cannot be used: ${problem}.`,
    ]);
    expect(fake.log).toEqual([]);
  });

  test("records the script session: a private file, no key in it or on the terminal", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "script-run");
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(0);

    const path = join(out, "script.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(out).mode & 0o777).toBe(0o700);
    expect(readdirSync(out)).toEqual(["script.json"]);
    const written = readFileSync(path, "utf8");
    const capture = JSON.parse(written) as Capture;
    expect(capture.complete).toBe(true);
    expect(capture.exchanges.length).toBe(fake.log.length);

    // The key reached the API, and nothing else.
    const sent = fake.log.filter((entry) => entry.accessKey === KEY).length;
    expect(sent).toBe(fake.log.length - 1);
    expect(countLiteral(written, KEY)).toBe(0);
    expect(countLiteral(printed.join("\n"), KEY)).toBe(0);
    // No header of any request is in the capture.
    expect(/accesskey|user-agent|content-type"/i.test(written)).toBe(false);
    expect(Object.keys(capture.exchanges[0]?.request ?? {}).sort()).toEqual([
      "body",
      "method",
      "path",
      "query",
    ]);

    // The secret values it set are the fixed fakes, and it left nothing behind.
    const secrets = fake.log
      .filter(
        (entry) => entry.method === "PUT" && entry.path.endsWith("/secrets"),
      )
      .map((entry) => (entry.body as { Secret: string }).Secret);
    expect(secrets).toEqual([...SESSION_FAKES.secretValues]);
    expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
    expect(printed[printed.length - 1]).toBe(
      "Everything the session created was removed.",
    );
  });

  test("an existing capture with open permissions is closed on rewrite", async () => {
    const { io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "rewrite");
    mkdirSync(out);
    writeFileSync(join(out, "script.json"), "old", { mode: 0o644 });
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(0);
    expect(statSync(join(out, "script.json")).mode & 0o777).toBe(0o600);
  });

  test("records the pull-zone session on the named zone and restores it", async () => {
    const { fake, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "zone-run");
    const domain = "recorded.example.com";
    fake.state.certificateRefused.add(domain);
    const argv = [
      "pullzone",
      "--pull-zone",
      String(IDS.strayZone),
      "--domain",
      domain,
      "--out",
      out,
      "--yes",
    ];
    expect(await main(argv, io)).toBe(0);
    expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
    // Without --issue, no certificate request is one the fake would grant.
    const granted = fake.log.filter(
      (entry) =>
        entry.path === "/pullzone/loadFreeCertificate" && entry.status === 200,
    );
    expect(granted).toEqual([]);
    // Every write went to the named zone.
    const writes = fake.log.filter((entry) => entry.method !== "GET");
    expect(writes.length).toBeGreaterThan(4);
    expect(
      writes.filter(
        (entry) => !entry.path.startsWith(`/pullzone/${IDS.strayZone}/`),
      ),
    ).toEqual([]);
  });

  test("refuses a domain that is already on the zone, and removes nothing", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const argv = [
      "pullzone",
      "--pull-zone",
      String(IDS.alphaZone),
      "--domain",
      "shop.example.com",
      "--out",
      join(scratch, "present"),
      "--yes",
    ];
    expect(await main(argv, io)).toBe(1);
    expect(printed).toContain(
      "The session stopped early: The domain is already on the pull zone. Remove it first, or name another.",
    );
    expect(fake.log.map((entry) => entry.method)).toEqual(["GET"]);
    expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
  });

  test("a session that stops early says so, and its capture is marked incomplete", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "stopped");
    let count = 0;
    io.transport = (request) => {
      count += 1;
      if (count === 12) return Promise.reject(new Error("socket closed"));
      return fake.handle(request);
    };
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
    const capture = JSON.parse(
      readFileSync(join(out, "script.json"), "utf8"),
    ) as Capture;
    expect(capture.complete).toBe(false);
    expect(capture.exchanges.length).toBe(11);
    expect(
      printed.filter((line) => line.startsWith("The session stopped early")),
    ).toEqual([
      "The session stopped early: publish/nothing-changed: the request could not be sent or its reply could not be read (Error)",
    ]);
    expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
  });
});

describe("the creation session and the pull zone it removes", () => {
  const NAME = /^cli-conformance-\d{8}-[0-9a-f]{8}-pz$/;
  const run = (io: Surroundings, out: string) =>
    main(["creation", "--out", join(scratch, out), "--yes"], io);
  /** The zone the session's script linked, found the way a test may and the tool may not: by looking. */
  const sessionZones = (fake: ReturnType<typeof createFakeApi>) =>
    [...fake.state.pullZones.values()].filter((zone) =>
      zone.Name.startsWith("cli-conformance-"),
    );

  /** Requests that look for a pull zone, as opposed to reading one by its id: there must never be any. */
  const zoneSearches = (fake: ReturnType<typeof createFakeApi>) =>
    fake.log.filter(
      (entry) =>
        entry.path.startsWith("/pullzone") &&
        !/^\/pullzone\/\d+$/.test(entry.path),
    );

  /**
   * Gives a script the fake made under another name the session's name, in the fake's state and in the answer: for
   * a test that needs the second creation to differ from what was asked (a pull zone, a second stray script).
   */
  const acceptedUnder = async (
    fake: ReturnType<typeof createFakeApi>,
    name: string,
    response: Response,
  ): Promise<Response> => {
    const body = (await response.json()) as { Id: number; Name: string };
    const entry = fake.state.scripts.get(body.Id);
    if (entry) entry.script.Name = name;
    return new Response(JSON.stringify({ ...body, Name: name }), {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  };

  test("the plan names the pull zone on a line of its own, and says when it is deleted", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    expect(
      await main(
        ["creation", "--out", join(scratch, "creation-dry"), "--dry-run"],
        io,
      ),
    ).toBe(0);
    expect(fake.log).toEqual([]);
    const start = printed.indexOf("It will create, and remove again:");
    const created = printed
      .slice(start + 1, start + 3)
      .map((line) => line.trim());
    expect(created[0]).toMatch(
      /^the pull zone the API links to "cli-conformance-.*-pz"$/,
    );
    expect(created[1]).toMatch(
      /^Edge Scripts named "cli-conformance-.*-pz", one or two$/,
    );
    expect(printed.join("\n")).toContain(
      "The pull zone is deleted only after it is read and found to be the session's own: it names the session's script as its script",
    );
  });

  test("a clean run leaves no script and no zone of its own, and a zone of a neighbouring name is still there", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // Same prefix, and the shape of a zone a script made: only its id tells it from the session's.
    fake.state.pullZones.set(880001, {
      Id: 880001,
      Name: "cli-conformance-neighbour-pz-zone",
      OriginUrl: "https://neighbour.origin.example.net",
      Enabled: true,
      Hostnames: [
        {
          Id: 880002,
          Value: "cli-conformance-neighbour-pz-zone.b-cdn.test",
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
    });
    const before = snapshot(fake.state);
    expect(await run(io, "creation-clean")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(snapshot(fake.state)).toEqual(before);
    expect(fake.state.pullZones.has(880001)).toBe(true);
    // One pull zone was deleted, the one the session's script linked, and none was listed or searched.
    const deleted = fake.log.filter(
      (entry) =>
        entry.method === "DELETE" && /^\/pullzone\/\d+$/.test(entry.path),
    );
    expect(deleted.length).toBe(1);
    expect(deleted[0]?.path).not.toBe("/pullzone/880001");
    expect(fake.log.filter((entry) => entry.path === "/pullzone")).toEqual([]);
    // Three reads of that zone: the session's two, recorded, and the cleanup's, just before the delete.
    expect(
      fake.log.filter(
        (entry) => entry.method === "GET" && entry.path === deleted[0]?.path,
      ).length,
    ).toBe(3);
    const index = fake.log.indexOf(deleted[0]!);
    expect(fake.log[index - 1]).toMatchObject({
      method: "GET",
      path: deleted[0]?.path,
    });
  });

  const tampered: Array<
    [
      string,
      (zone: {
        Name: string;
        Hostnames: Array<Record<string, unknown>>;
      }) => void,
    ]
  > = [
    [
      "has another name",
      (zone) => {
        zone.Name = `${zone.Name}-renamed`;
      },
    ],
    [
      "holds a second hostname",
      (zone) => {
        zone.Hostnames.push({
          Id: 990001,
          Value: "shop.example.org",
          ForceSSL: false,
          IsSystemHostname: false,
          IsManagedHostname: false,
          HasCertificate: false,
          Certificate: null,
          CertificateKey: null,
          CertificateKeyType: 0,
          CertificateProvisionType: 0,
        });
      },
    ],
    [
      "has another system hostname",
      (zone) => {
        zone.Hostnames[0]!.Value = "elsewhere.b-cdn.test";
      },
    ],
    [
      "has a hostname that is not the system one",
      (zone) => {
        zone.Hostnames[0]!.IsSystemHostname = false;
      },
    ],
  ];
  for (const [what, change] of tampered) {
    test(`a zone that ${what} by the time of the cleanup is left alone and named`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      io.transport = async (request) => {
        const response = await fake.handle(request);
        // Once the script is deleted, the zone changes under the session.
        if (
          request.method === "DELETE" &&
          /\/compute\/script\/\d+$/.test(new URL(request.url).pathname)
        ) {
          for (const zone of sessionZones(fake)) change(zone as never);
        }
        return response;
      };
      expect(
        await run(
          io,
          `creation-tampered-${tampered.findIndex(([name]) => name === what)}`,
        ),
      ).toBe(1);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(printed).toContain("NOT REMOVED. Remove by hand:");
      expect(
        printed.filter((line) => line.includes("was not deleted")),
      ).toEqual([
        expect.stringMatching(
          new RegExp(
            `: pull zone ${zones[0]?.Id} is not what the script reported \\(its name, its script, or its hostnames\\), and was not deleted$`,
          ),
        ),
      ]);
      expect(
        fake.log.filter(
          (entry) =>
            entry.method === "DELETE" && /^\/pullzone\/\d+$/.test(entry.path),
        ),
      ).toEqual([]);
      // The script itself is gone.
      expect(
        [...fake.state.scripts.values()].filter((entry) =>
          NAME.test(entry.script.Name),
        ),
      ).toEqual([]);
    });
  }

  test("a removal the API refuses names the zone by its id", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = (request) =>
      request.method === "DELETE" &&
      /\/pullzone\/\d+$/.test(new URL(request.url).pathname)
        ? Promise.resolve(new Response(null, { status: 500 }))
        : fake.handle(request);
    expect(await run(io, "creation-refused-undo")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(
      printed.filter((line) => line.includes("could not be deleted")),
    ).toEqual([
      expect.stringContaining(
        `pull zone ${zones[0]?.Id} could not be deleted (the API answered 500)`,
      ),
    ]);
  });

  test("a creation the API refuses says a zone may exist that nothing names, and deletes nothing", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    io.transport = (request) =>
      request.method === "POST" &&
      new URL(request.url).pathname === "/compute/script"
        ? Promise.resolve(new Response(null, { status: 500 }))
        : fake.handle(request);
    expect(await run(io, "creation-refused")).toBe(1);
    expect(
      printed.filter((line) => line.includes("could not be identified")),
    ).toEqual([
      expect.stringMatching(
        /it could not be identified, and nothing was deleted\. Look for a pull zone made for the script "cli-conformance-.*-pz"$/,
      ),
    ]);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
    // Nothing is looked for either: the refusal came from the transport, and the fake saw no request at all.
    expect(fake.log).toEqual([]);
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("a creation whose reply is lost still ends with the script and its zone gone", async () => {
    const { fake, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    let first = true;
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        await fake.handle(request);
        throw new Error("the reply was lost");
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-lost-reply")).toBe(1);
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("a second script the API accepts under the same name is removed too, by its own id", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    let creations = 0;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/compute/script"
      ) {
        creations += 1;
        if (creations === 2) {
          const body = (await request.json()) as Record<string, unknown>;
          return acceptedUnder(
            fake,
            String(body.Name),
            await fake.handle(
              new Request(request.url, {
                method: "POST",
                headers: request.headers,
                body: JSON.stringify({
                  ...body,
                  Name: `${String(body.Name)}-accepted`,
                }),
              }),
            ),
          );
        }
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-accepted")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("an interrupted session still removes the script and its zone", async () => {
    const fake = createFakeApi({ validKeys: [KEY] });
    const before = snapshot(fake.state);
    const abort = new AbortController();
    let count = 0;
    const result = await runSession({
      session: "creation",
      params: {
        suffix: "20260305-0a1b2c3d",
        today: "2026-03-05",
        unknownUuid: "none",
        issue: false,
      },
      transport: (request) => {
        count += 1;
        // As the zone is about to be read.
        if (count === 3) abort.abort();
        // The fake does not look at the signal; a real transport refuses an aborted request.
        if (request.signal.aborted) {
          return Promise.reject(new Error("aborted"));
        }
        return fake.handle(request);
      },
      baseUrl: "http://fake-api.test",
      key: KEY,
      dryRun: false,
      signal: abort.signal,
    });
    expect(result.error).toBeDefined();
    expect(result.leftBehind).toEqual([]);
    expect(snapshot(fake.state)).toEqual(before);
  });

  /** Rewrites the JSON body of the answers a test picks, as an API that answers otherwise would. */
  const rewriting =
    (
      fake: ReturnType<typeof createFakeApi>,
      pick: (request: Request) => boolean,
      change: (body: Record<string, unknown>) => void,
    ) =>
    async (request: Request): Promise<Response> => {
      const picked = pick(request);
      const response = await fake.handle(request);
      if (!picked || !response.ok) return response;
      const body = (await response.json()) as Record<string, unknown>;
      change(body);
      return new Response(JSON.stringify(body), {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    };
  const isScript = (request: Request) =>
    /^\/compute\/script(\/\d+)?$/.test(new URL(request.url).pathname) &&
    (request.method === "GET" || request.method === "POST");
  const zoneDeletes = (fake: ReturnType<typeof createFakeApi>) =>
    fake.log.filter(
      (entry) =>
        entry.method === "DELETE" && /^\/pullzone\/\d+$/.test(entry.path),
    );
  const bystander = () => ({
    Id: 880001,
    Name: "someone-elses-zone",
    OriginUrl: "https://bystander.origin.example.net",
    Enabled: true,
    Hostnames: [
      {
        Id: 880002,
        Value: "someone-elses-zone.b-cdn.test",
        ForceSSL: false,
        IsSystemHostname: true,
        IsManagedHostname: false,
        HasCertificate: true,
        Certificate: null,
        CertificateKey: null,
        CertificateKeyType: 0 as const,
        CertificateProvisionType: 4 as const,
      },
    ],
  });

  test("a script whose answers list a second pull zone: no zone is deleted, the bystander included", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    fake.state.pullZones.set(880001, bystander());
    io.transport = rewriting(fake, isScript, (body) => {
      if (Array.isArray(body.LinkedPullZones)) {
        body.LinkedPullZones.push({
          Id: 880001,
          PullZoneName: "someone-elses-zone",
          DefaultHostname: "someone-elses-zone.b-cdn.test",
        });
      }
    });
    expect(await run(io, "creation-two-zones")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(fake.state.pullZones.has(880001)).toBe(true);
    expect(printed).toContain("NOT REMOVED. Remove by hand:");
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  test("a zone whose hostnames hold a second entry of any kind is not deleted", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = rewriting(
      fake,
      (request) =>
        request.method === "GET" &&
        /^\/pullzone\/\d+$/.test(new URL(request.url).pathname),
      (body) => {
        if (Array.isArray(body.Hostnames))
          body.Hostnames.push("shop.example.org");
      },
    );
    expect(await run(io, "creation-string-hostname")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) => line.includes("was not deleted")).length,
    ).toBe(1);
  });

  test("a creation the API accepts whose script lists no pull zone: one may exist, and the run says so", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = rewriting(fake, isScript, (body) => {
      if (Array.isArray(body.LinkedPullZones)) body.LinkedPullZones = [];
    });
    expect(await run(io, "creation-no-zone-listed")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(zoneSearches(fake)).toEqual([]);
    expect(
      printed.filter((line) => line.includes("could not be identified")).length,
    ).toBe(1);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    // The script is gone all the same.
    expect(
      [...fake.state.scripts.values()].filter((entry) =>
        NAME.test(entry.script.Name),
      ),
    ).toEqual([]);
  });

  test("a second creation that makes a pull zone though none was asked for: the zone is named, not deleted, and the run is not clean", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/compute/script"
      ) {
        creations += 1;
        if (creations === 2) {
          const body = (await request.json()) as Record<string, unknown>;
          return acceptedUnder(
            fake,
            String(body.Name),
            await fake.handle(
              new Request(request.url, {
                method: "POST",
                headers: request.headers,
                body: JSON.stringify({
                  ...body,
                  Name: `${String(body.Name)}-accepted`,
                  CreateLinkedPullZone: true,
                }),
              }),
            ),
          );
        }
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-with-zone")).toBe(1);
    const left = sessionZones(fake);
    expect(left.length).toBe(1);
    expect(zoneDeletes(fake).length).toBe(1);
    expect(zoneDeletes(fake)[0]?.path).not.toBe(`/pullzone/${left[0]?.Id}`);
    expect(
      printed.filter((line) =>
        line.includes("did not expect and did not delete"),
      ),
    ).toEqual([expect.stringContaining(`pull zone ${left[0]?.Id},`)]);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  for (const [how, respond, line] of [
    [
      "answers 500",
      () => Promise.resolve(new Response(null, { status: 500 })),
      "(the API answered 500)",
    ],
    [
      "cannot be sent",
      () => Promise.reject(new Error("socket closed")),
      "could not be listed (the request failed), so one may be left",
    ],
  ] as const) {
    test(`a listing that ${how} in cleanup: the script known by its id is removed, and the zone is kept because another may be left`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      let count = 0;
      io.transport = (request) => {
        count += 1;
        const url = new URL(request.url);
        // The session stops after the zone was read; from then on the listing fails.
        if (count === 4) return Promise.reject(new Error("socket closed"));
        if (
          count > 4 &&
          request.method === "GET" &&
          url.pathname === "/compute/script"
        ) {
          return respond();
        }
        return fake.handle(request);
      };
      expect(await run(io, `creation-listing-${how.replace(/ /g, "-")}`)).toBe(
        1,
      );
      expect(
        [...fake.state.scripts.values()].filter((entry) =>
          NAME.test(entry.script.Name),
        ),
      ).toEqual([]);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(zoneDeletes(fake)).toEqual([]);
      expect(printed.filter((entry) => entry.includes(line)).length).toBe(1);
      expect(
        printed.filter((entry) =>
          entry.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
        ).length,
      ).toBe(1);
    });
  }

  /** The session stops after its zone was read, so the cleanup has the whole removal to do. */
  const stoppingEarly =
    (
      fake: ReturnType<typeof createFakeApi>,
      inCleanup: (request: Request) => Promise<Response> | undefined,
    ) =>
    (request: Request): Promise<Response> => {
      stoppingEarly.count += 1;
      if (stoppingEarly.count === 4) {
        return Promise.reject(new Error("socket closed"));
      }
      return (
        (stoppingEarly.count > 4 ? inCleanup(request) : undefined) ??
        fake.handle(request)
      );
    };
  stoppingEarly.count = 0;
  const scriptPath = (request: Request) =>
    /^\/compute\/script\/\d+$/.test(new URL(request.url).pathname);

  for (const [what, method] of [
    ["delete", "DELETE"],
    ["read", "GET"],
  ] as const) {
    test(`a script whose ${what} the cleanup is refused keeps its zone, and both are named`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      stoppingEarly.count = 0;
      io.transport = stoppingEarly(fake, (request) =>
        request.method === method && scriptPath(request)
          ? Promise.resolve(new Response(null, { status: 500 }))
          : undefined,
      );
      expect(await run(io, `creation-cleanup-script-${what}-refused`)).toBe(1);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(zoneDeletes(fake)).toEqual([]);
      expect(
        [...fake.state.scripts.values()].filter((entry) =>
          NAME.test(entry.script.Name),
        ).length,
      ).toBe(1);
      expect(
        printed.filter((line) =>
          /Edge Scripts named "cli-conformance-.*-pz", one or two \(the API answered 500\)/.test(
            line,
          ),
        ).length,
      ).toBe(1);
      expect(
        printed.filter((line) =>
          line.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
        ).length,
      ).toBe(1);
    });
  }

  for (const [what, method] of [
    ["delete", "DELETE"],
    ["read", "GET"],
  ] as const) {
    test(`a script whose ${what} the cleanup cannot send keeps its zone, and the run is not clean`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      stoppingEarly.count = 0;
      io.transport = stoppingEarly(fake, (request) =>
        request.method === method && scriptPath(request)
          ? Promise.reject(new Error("socket closed"))
          : undefined,
      );
      expect(await run(io, `creation-cleanup-script-${what}-unsent`)).toBe(1);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(zoneDeletes(fake)).toEqual([]);
      expect(
        [...fake.state.scripts.values()].filter((entry) =>
          NAME.test(entry.script.Name),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(
        "Everything the session created was removed.",
      );
      expect(
        printed.filter((line) =>
          /Edge Scripts named "cli-conformance-.*-pz", one or two: the request could not be sent or its reply could not be read \(Error\)/.test(
            line,
          ),
        ).length,
      ).toBe(1);
      expect(
        printed.filter((line) =>
          line.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
        ).length,
      ).toBe(1);
    });
  }

  test("a creation refused with a 400 while a script of that very name exists: that script and its zone are not touched", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let first = true;
    let existing: number | undefined;
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        // Someone else's script, under the exact name, with a zone of its own: made on the fake, then the session is refused.
        const made = await fake.handle(request);
        existing = ((await made.json()) as { Id: number }).Id;
        return new Response(JSON.stringify({ Message: "refused" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-refused-name-exists")).toBe(1);
    expect(existing).toBeDefined();
    expect(fake.state.scripts.has(existing ?? 0)).toBe(true);
    expect(sessionZones(fake).length).toBe(1);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
    // Only the creation reached the fake: nothing was looked for afterwards.
    expect(fake.log.length).toBe(1);
    expect(
      printed.filter((line) => line.includes("could not be identified")).length,
    ).toBe(1);
  });

  test("after a whole session, a listing that fails in cleanup keeps the zone: a script of the name may be left", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let deleted = false;
    io.transport = async (request) => {
      const url = new URL(request.url);
      if (
        deleted &&
        request.method === "GET" &&
        url.pathname === "/compute/script"
      ) {
        return new Response(null, { status: 500 });
      }
      const response = await fake.handle(request);
      if (request.method === "DELETE" && scriptPath(request)) deleted = true;
      return response;
    };
    expect(await run(io, "creation-whole-then-listing-fails")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) =>
        line.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
      ).length,
    ).toBe(1);
  });

  test("a listing cut at its fiftieth page is not a listing read: the zone is kept and the run says a script may be left", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (
        request.method !== "GET" ||
        new URL(request.url).pathname !== "/compute/script"
      ) {
        return response;
      }
      const body = (await response.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, HasMoreItems: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    expect(await run(io, "creation-listing-capped")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(sessionZones(fake).length).toBe(1);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) =>
        line.includes(
          "could not be listed to the end (the listing went on past fifty pages), so one may be left",
        ),
      ).length,
    ).toBe(1);
  });

  test("a read of the session's script that answers another script's document: that script's zone is not deleted", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // A bystander's script and zone, whole and consistent with each other.
    fake.state.pullZones.set(880001, { ...bystander(), EdgeScriptId: 880010 });
    io.transport = rewriting(
      fake,
      (request) => request.method === "GET" && scriptPath(request),
      (body) => {
        body.Id = 880010;
        body.Name = "someone-elses-script";
        body.SystemHostname = "https://someone-elses-zone.b-cdn.test";
        body.LinkedPullZones = [
          {
            Id: 880001,
            PullZoneName: "someone-elses-zone",
            DefaultHostname: "https://someone-elses-zone.b-cdn.test",
          },
        ];
      },
    );
    expect(await run(io, "creation-wrong-script-answered")).toBe(1);
    expect(fake.state.pullZones.has(880001)).toBe(true);
    // The session's own script and zone are kept, and named.
    expect(
      [...fake.state.scripts.values()].filter((entry) =>
        NAME.test(entry.script.Name),
      ).length,
    ).toBe(1);
    expect(sessionZones(fake).length).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(printed).toContain("NOT REMOVED. Remove by hand:");
    expect(
      fake.log.filter((entry) => entry.path === "/pullzone/880001"),
    ).toEqual([]);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  test("a second script the API accepts and will not delete keeps the zone, though the first script is gone", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    let secondId: number | undefined;
    io.transport = async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST" && path === "/compute/script") {
        creations += 1;
        if (creations === 2) {
          const body = (await request.json()) as Record<string, unknown>;
          const response = await acceptedUnder(
            fake,
            String(body.Name),
            await fake.handle(
              new Request(request.url, {
                method: "POST",
                headers: request.headers,
                body: JSON.stringify({
                  ...body,
                  Name: `${String(body.Name)}-accepted`,
                }),
              }),
            ),
          );
          secondId = ((await response.clone().json()) as { Id: number }).Id;
          return response;
        }
      }
      if (
        request.method === "DELETE" &&
        path === `/compute/script/${secondId}`
      ) {
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-kept")).toBe(1);
    expect(secondId).toBeDefined();
    expect(fake.state.scripts.has(secondId ?? 0)).toBe(true);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(sessionZones(fake).length).toBe(1);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  test("a creation the API accepts with no Id in its answer is not a refusal: the script is found by its name and removed with its zone", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    let first = true;
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (first && request.method === "POST") {
        first = false;
        const body = (await response.json()) as Record<string, unknown>;
        delete body.Id;
        return new Response(JSON.stringify(body), {
          status: response.status,
          headers: { "content-type": "application/json" },
        });
      }
      return response;
    };
    expect(await run(io, "creation-accepted-without-id")).toBe(1);
    expect(snapshot(fake.state)).toEqual(before);
    expect(printed).not.toContain("NOT REMOVED. Remove by hand:");
  });

  test("a second creation that answers an error after making a script: the script is found by its name and removed", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    let creations = 0;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/compute/script" &&
        ++creations === 2
      ) {
        // The fake refuses a taken name, so the script the API made all the same is put there by hand, under the name.
        const body = (await request.json()) as { Name: string };
        const made = await fake.handle(
          new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body: JSON.stringify({ ...body, Name: `${body.Name}-tmp` }),
          }),
        );
        const { Id } = (await made.json()) as { Id: number };
        const entry = fake.state.scripts.get(Id);
        if (entry) entry.script.Name = body.Name;
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-errors-after-making")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("a cleanup that looks for the scripts by name removes that name only, and never looks for a pull zone", async () => {
    const { fake, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // The reply to the creation is lost, so the cleanup has no id and goes by the name.
    let first = true;
    const neighbours: number[] = [];
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        const response = await fake.handle(request);
        // Scripts of neighbouring names, on the account by the time of the cleanup.
        const made = (await response.json()) as { Id: number; Name: string };
        for (const name of [
          `${made.Name}-2`,
          made.Name.replace(/-pz$/, ""),
          "cli-conformance-other-pz",
        ]) {
          const other = await fake.handle(
            new Request(request.url, {
              method: "POST",
              headers: request.headers,
              body: JSON.stringify({
                Name: name,
                ScriptType: 1,
                CreateLinkedPullZone: true,
              }),
            }),
          );
          neighbours.push(((await other.json()) as { Id: number }).Id);
        }
        throw new Error("the reply was lost");
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-neighbour-scripts")).toBe(1);
    expect(neighbours.length).toBe(3);
    for (const id of neighbours) expect(fake.state.scripts.has(id)).toBe(true);
    // Their three zones are there; the session's is gone.
    expect(sessionZones(fake).length).toBe(3);
    expect(zoneDeletes(fake).length).toBe(1);
    expect(
      fake.log.filter(
        (entry) =>
          entry.path.startsWith("/pullzone") &&
          !/^\/pullzone\/\d+$/.test(entry.path),
      ),
    ).toEqual([]);
  });

  for (const [what, respond] of [
    ["answers 500", () => Promise.resolve(new Response(null, { status: 500 }))],
    ["cannot be reached", () => Promise.reject(new Error("socket closed"))],
  ] as const) {
    test(`a zone whose read in cleanup ${what} is left, and named by its id`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      let zoneReads = 0;
      io.transport = (request) => {
        const zoneRead =
          request.method === "GET" &&
          /^\/pullzone\/\d+$/.test(new URL(request.url).pathname);
        // The session's own two reads pass; the third is the cleanup's.
        if (zoneRead && ++zoneReads === 3) return respond();
        return fake.handle(request);
      };
      expect(
        await run(io, `creation-zone-read-${what.replace(/ /g, "-")}`),
      ).toBe(1);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(zoneDeletes(fake)).toEqual([]);
      expect(
        printed.filter((line) => line.includes("could not be read")),
      ).toEqual([
        expect.stringContaining(
          `pull zone ${zones[0]?.Id} could not be read (`,
        ),
      ]);
    });
  }

  test('a listing that never ends does not count as "no script of the name": a zone may exist, and the run says so', async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let first = true;
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        throw new Error("the request was lost");
      }
      const response = await fake.handle(request);
      if (
        request.method !== "GET" ||
        new URL(request.url).pathname !== "/compute/script"
      ) {
        return response;
      }
      const body = (await response.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, HasMoreItems: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    expect(await run(io, "creation-endless-listing")).toBe(1);
    expect(
      fake.log.filter((entry) => entry.path.startsWith("/pullzone")),
    ).toEqual([]);
    expect(
      fake.log.filter(
        (entry) => entry.path === "/compute/script" && entry.method === "GET",
      ).length,
    ).toBe(50);
    expect(
      printed.filter((line) => line.includes("could not be identified")).length,
    ).toBe(1);
  });

  test("a session that stops early says to look for the script and for a pull zone", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let count = 0;
    io.transport = (request) =>
      ++count === 2
        ? Promise.reject(new Error("socket closed"))
        : fake.handle(request);
    expect(await run(io, "creation-stopped")).toBe(1);
    expect(printed.filter((line) => line.startsWith("Check that"))).toEqual([
      expect.stringMatching(
        /^Check that no Edge Script named "cli-conformance-.*-pz" is left on the account, and no pull zone made for it\.$/,
      ),
    ]);
  });

  test("a script answer whose list of zones is not a list keeps the script, and names both", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = rewriting(fake, isScript, (body) => {
      if ("LinkedPullZones" in body) body.LinkedPullZones = null;
    });
    expect(await run(io, "creation-zones-null")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(zoneSearches(fake)).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(
          "is not a script of the session's name that says which one pull zone it links, and was not deleted",
        ),
      ).length,
    ).toBe(1);
    expect(
      printed.filter((line) => line.includes("could not be identified")).length,
    ).toBe(1);
    expect(
      [...fake.state.scripts.values()].filter((entry) =>
        NAME.test(entry.script.Name),
      ).length,
    ).toBe(1);
  });

  test("a script the API will not delete keeps its zone: both are named, and the run is not clean", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = (request) =>
      request.method === "DELETE" &&
      /^\/compute\/script\/\d+$/.test(new URL(request.url).pathname)
        ? Promise.resolve(new Response(null, { status: 500 }))
        : fake.handle(request);
    expect(await run(io, "creation-script-kept")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      [...fake.state.scripts.values()].filter((entry) =>
        NAME.test(entry.script.Name),
      ).length,
      // Both scripts of the name: the first, and the second the API accepted.
    ).toBe(2);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) =>
        line.includes("because a script of the session could not be removed"),
      ),
    ).toEqual([
      expect.stringContaining(`pull zone ${zones[0]?.Id} was not deleted`),
    ]);
    expect(
      printed.filter((line) =>
        /Edge Scripts named "cli-conformance-.*-pz", one or two \(the API answered 500\)/.test(
          line,
        ),
      ).length,
    ).toBe(1);
  });

  test("a zone whose delete cannot be sent is left, and named by its id", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = (request) =>
      request.method === "DELETE" &&
      /^\/pullzone\/\d+$/.test(new URL(request.url).pathname)
        ? Promise.reject(new Error("socket closed"))
        : fake.handle(request);
    expect(await run(io, "creation-zone-delete-unsent")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) => line.includes("could not be deleted")),
    ).toEqual([
      expect.stringContaining(
        `pull zone ${zones[0]?.Id} could not be deleted (the request failed)`,
      ),
    ]);
  });

  test("a reply lost on the creation, then a script that lists no zone: one may exist, and the run says so", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let first = true;
    const emptied = rewriting(fake, isScript, (body) => {
      if (Array.isArray(body.LinkedPullZones)) body.LinkedPullZones = [];
    });
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        await fake.handle(request);
        throw new Error("the reply was lost");
      }
      return emptied(request);
    };
    expect(await run(io, "creation-lost-then-no-zone")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(zoneSearches(fake)).toEqual([]);
    expect(
      printed.filter((line) => line.includes("could not be identified")).length,
    ).toBe(1);
  });

  test("an API that removes the zone with its script: nothing is left to delete, and the run is clean", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (
        request.method === "DELETE" &&
        /^\/compute\/script\/\d+$/.test(new URL(request.url).pathname)
      ) {
        for (const zone of sessionZones(fake))
          fake.state.pullZones.delete(zone.Id);
      }
      return response;
    };
    expect(await run(io, "creation-zone-goes-with-script")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(zoneDeletes(fake)).toEqual([]);
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("a zone another script links is not the session's, whatever else agrees", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = rewriting(
      fake,
      (request) =>
        request.method === "GET" &&
        /^\/pullzone\/\d+$/.test(new URL(request.url).pathname),
      (body) => {
        if (typeof body.EdgeScriptId === "number") body.EdgeScriptId += 1;
      },
    );
    expect(await run(io, "creation-other-scripts-zone")).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) => line.includes("was not deleted")).length,
    ).toBe(1);
  });

  test("a zone that names no script and was never seen to name the session's is not deleted", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // The reply to the creation is lost, and the cleanup's one look at the zone, while its script exists, fails.
    let first = true;
    let zoneReads = 0;
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        await fake.handle(request);
        throw new Error("the reply was lost");
      }
      if (
        request.method === "GET" &&
        /^\/pullzone\/\d+$/.test(new URL(request.url).pathname) &&
        ++zoneReads === 1
      ) {
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-zone-never-seen-linked")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zones[0]?.EdgeScriptId).toBe(-1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(
          `pull zone ${zones[0]?.Id} is not what the script reported`,
        ),
      ).length,
    ).toBe(1);
  });

  test("a zone that does not name the session's script when first read stops the session, and is not deleted on the word of a later read", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // Every read of the zone while its script exists shows another script's id; once the script is gone the reads are true.
    let scriptGone = false;
    io.transport = async (request) => {
      const response = await fake.handle(request);
      const path = new URL(request.url).pathname;
      if (request.method === "DELETE" && scriptPath(request)) scriptGone = true;
      if (
        scriptGone ||
        request.method !== "GET" ||
        !/^\/pullzone\/\d+$/.test(path) ||
        !response.ok
      ) {
        return response;
      }
      const body = (await response.json()) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          ...body,
          EdgeScriptId: Number(body.EdgeScriptId) + 1,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    expect(await run(io, "creation-zone-not-linked-at-first")).toBe(1);
    expect(
      printed.filter((line) => line.startsWith("The session stopped early")),
    ).toEqual([
      "The session stopped early: The pull zone the script links is not the session's own, as read while the script exists.",
    ]);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zones[0]?.EdgeScriptId).toBe(-1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(
          `pull zone ${zones[0]?.Id} is not what the script reported`,
        ),
      ).length,
    ).toBe(1);
  });

  test("a second script the API accepts under another name is not deleted, and the run says a script was made that it did not name", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    let strayId: number | undefined;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/compute/script" &&
        ++creations === 2
      ) {
        const body = (await request.json()) as Record<string, unknown>;
        const response = await fake.handle(
          new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body: JSON.stringify({ ...body, Name: `${String(body.Name)}-1` }),
          }),
        );
        strayId = ((await response.clone().json()) as { Id: number }).Id;
        return response;
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-under-another-name")).toBe(1);
    expect(strayId).toBeDefined();
    expect(fake.state.scripts.has(strayId ?? 0)).toBe(true);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) =>
        line.includes(
          `the second creation was accepted with an answer that is not a script of the session's name (it carries the id ${strayId}, which the tool has not verified: read that script before deleting it). Nothing was deleted for it`,
        ),
      ).length,
    ).toBe(1);
    // The session's own script and zone are removed all the same.
    expect(sessionZones(fake)).toEqual([]);
  });

  for (const lostReply of [false, true]) {
    test(`a zone that names no script while its script exists is not the session's${lostReply ? ", for the cleanup's look either" : ": the session stops"}`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      let first = true;
      io.transport = async (request) => {
        if (lostReply && first && request.method === "POST") {
          first = false;
          await fake.handle(request);
          throw new Error("the reply was lost");
        }
        const response = await fake.handle(request);
        if (
          request.method !== "GET" ||
          !/^\/pullzone\/\d+$/.test(new URL(request.url).pathname) ||
          !response.ok
        ) {
          return response;
        }
        // Every read of the zone, from the first, says it names no script.
        const body = (await response.json()) as Record<string, unknown>;
        return new Response(JSON.stringify({ ...body, EdgeScriptId: -1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      };
      expect(
        await run(io, `creation-unlinked-from-the-first-${lostReply}`),
      ).toBe(1);
      const zones = sessionZones(fake);
      expect(zones.length).toBe(1);
      expect(zoneDeletes(fake)).toEqual([]);
      expect(printed).not.toContain(
        "Everything the session created was removed.",
      );
      expect(
        printed.filter((line) =>
          line.includes(
            `pull zone ${zones[0]?.Id} is not what the script reported`,
          ),
        ).length,
      ).toBe(1);
      if (!lostReply) {
        expect(printed).toContain(
          "The session stopped early: The pull zone the script links is not the session's own, as read while the script exists.",
        );
      }
    });
  }

  test("a first read of the zone that fails stops the session, and says the read failed", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let zoneReads = 0;
    io.transport = (request) =>
      request.method === "GET" &&
      /^\/pullzone\/\d+$/.test(new URL(request.url).pathname) &&
      ++zoneReads === 1
        ? Promise.resolve(new Response(null, { status: 500 }))
        : fake.handle(request);
    const before = snapshot(fake.state);
    expect(await run(io, "creation-first-zone-read-fails")).toBe(1);
    expect(printed).toContain(
      "The session stopped early: The pull zone the script links could not be read while the script exists.",
    );
    // The cleanup looks again while the script is still there, and then removes both.
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("a second creation accepted with an answer that names nothing, not even an id, is still said", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        new URL(request.url).pathname === "/compute/script" &&
        ++creations === 2
      ) {
        return new Response("{}", {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-second-answers-nothing")).toBe(1);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
    expect(
      printed.filter((line) =>
        line.includes(
          "the second creation was accepted with an answer that is not a script of the session's name. Nothing was deleted for it",
        ),
      ).length,
    ).toBe(1);
  });

  test("a stray second script is said also when the cleanup of the scripts ends another way: here every delete is refused", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    let strayId: number | undefined;
    io.transport = async (request) => {
      const path = new URL(request.url).pathname;
      if (
        request.method === "POST" &&
        path === "/compute/script" &&
        ++creations === 2
      ) {
        const body = (await request.json()) as Record<string, unknown>;
        const response = await fake.handle(
          new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body: JSON.stringify({ ...body, Name: `${String(body.Name)}-1` }),
          }),
        );
        strayId = ((await response.clone().json()) as { Id: number }).Id;
        return response;
      }
      if (request.method === "DELETE" && scriptPath(request)) {
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-stray-and-refused-deletes")).toBe(1);
    expect(strayId).toBeDefined();
    // One line holds both: why the scripts were not removed, and the stray.
    expect(
      printed.filter(
        (line) =>
          line.includes("the API answered 500. Also: the second creation") &&
          line.includes(`it carries the id ${strayId},`),
      ).length,
    ).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
  });

  test("a stray second script is said also when the cleanup of the scripts stops on an error of its own", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    let firstGone = false;
    io.transport = async (request) => {
      const path = new URL(request.url).pathname;
      if (
        request.method === "POST" &&
        path === "/compute/script" &&
        ++creations === 2
      ) {
        const body = (await request.json()) as Record<string, unknown>;
        return fake.handle(
          new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body: JSON.stringify({ ...body, Name: `${String(body.Name)}-1` }),
          }),
        );
      }
      // Once the session's script is deleted, the listing in cleanup cannot be sent: the cleanup throws.
      if (firstGone && request.method === "GET" && path === "/compute/script") {
        throw new Error("socket closed");
      }
      const response = await fake.handle(request);
      if (request.method === "DELETE" && scriptPath(request)) firstGone = true;
      return response;
    };
    expect(await run(io, "creation-stray-and-thrown")).toBe(1);
    expect(
      printed.filter(
        (line) =>
          line.includes("could not be listed (the request failed)") &&
          line.includes("Also: the second creation was accepted"),
      ).length,
    ).toBe(1);
  });

  for (const [ending, listing] of [
    ["found nothing", undefined],
    ["stopped on an error of its own", "thrown"],
  ] as const) {
    test(`a first creation accepted with another script's answer, and nothing under the session's name: the stray is said when the cleanup ${ending}`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      const before = snapshot(fake.state);
      let first = true;
      io.transport = async (request) => {
        const path = new URL(request.url).pathname;
        if (first && request.method === "POST") {
          first = false;
          // Nothing is made under the session's name: the answer is all there is.
          return new Response(
            JSON.stringify({ Id: 4242, Name: "someone-elses-script" }),
            { status: 201, headers: { "content-type": "application/json" } },
          );
        }
        if (
          listing === "thrown" &&
          request.method === "GET" &&
          path === "/compute/script"
        ) {
          throw new Error("socket closed");
        }
        return fake.handle(request);
      };
      expect(await run(io, `creation-stray-first-${listing}`)).toBe(1);
      expect(
        printed.filter((line) =>
          line.includes(
            "the first creation was accepted with an answer that is not a script of the session's name (it carries the id 4242, which the tool has not verified",
          ),
        ).length,
      ).toBe(1);
      expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
      expect(snapshot(fake.state)).toEqual(before);
    });
  }

  test("with no id known, a listing that fails after a whole session keeps the zone", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let creations = 0;
    let deleted = false;
    io.transport = async (request) => {
      const url = new URL(request.url);
      // The second creation is refused, so once the first script is deleted the session holds no id at all.
      if (
        request.method === "POST" &&
        url.pathname === "/compute/script" &&
        ++creations === 2
      ) {
        return new Response(null, { status: 400 });
      }
      if (
        deleted &&
        request.method === "GET" &&
        url.pathname === "/compute/script"
      ) {
        return new Response(null, { status: 500 });
      }
      const response = await fake.handle(request);
      if (request.method === "DELETE" && scriptPath(request)) deleted = true;
      return response;
    };
    expect(await run(io, "creation-no-id-listing-fails")).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
      ).length,
    ).toBe(1);
  });

  test("a second script whose answer in cleanup cannot be read is kept, and so is the zone", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let firstGone = false;
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (request.method === "DELETE" && scriptPath(request)) firstGone = true;
      // Once the first script is deleted, a read of a script answers a list of zones that is no list.
      if (
        !firstGone ||
        request.method !== "GET" ||
        !scriptPath(request) ||
        !response.ok
      ) {
        return response;
      }
      const body = (await response.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, LinkedPullZones: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    expect(await run(io, "creation-second-unreadable")).toBe(1);
    expect(
      [...fake.state.scripts.values()].filter((entry) =>
        NAME.test(entry.script.Name),
      ).length,
    ).toBe(1);
    const zones = sessionZones(fake);
    expect(zones.length).toBe(1);
    expect(zoneDeletes(fake)).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(`pull zone ${zones[0]?.Id} was not deleted, because`),
      ).length,
    ).toBe(1);
  });

  test("a creation answered with another script's document gives no id: that script and its zone are not touched, and the session's are found by name", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    fake.state.pullZones.set(880001, { ...bystander(), EdgeScriptId: 880010 });
    let first = true;
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (first && request.method === "POST") {
        first = false;
        return new Response(
          JSON.stringify({
            Id: 880010,
            Name: "someone-elses-script",
            SystemHostname: "https://someone-elses-zone.b-cdn.test",
            LinkedPullZones: [
              {
                Id: 880001,
                PullZoneName: "someone-elses-zone",
                DefaultHostname: "https://someone-elses-zone.b-cdn.test",
              },
            ],
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return response;
    };
    const before = snapshot(fake.state);
    expect(await run(io, "creation-answered-with-another")).toBe(1);
    expect(
      fake.log.filter(
        (entry) =>
          entry.path === "/pullzone/880001" ||
          entry.path === "/compute/script/880010",
      ),
    ).toEqual([]);
    // The session's own script and zone, made by the fake before the answer was replaced, are gone.
    expect(snapshot(fake.state)).toEqual(before);
    // What the API made for an answer of another name is not known to the tool, and it says so.
    expect(
      printed.filter((line) =>
        line.includes(
          "the first creation was accepted with an answer that is not a script of the session's name (it carries the id 880010, which the tool has not verified: read that script before deleting it). Nothing was deleted for it",
        ),
      ).length,
    ).toBe(1);
  });

  test("a listing that pairs the session's name with another script's id: that script is read, found to be another, and not deleted", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    // A bystander's script on the fake, with its own zone.
    const other = await fake.handle(
      new Request("http://fake-api.test/compute/script", {
        method: "POST",
        headers: { AccessKey: KEY, "content-type": "application/json" },
        body: JSON.stringify({
          Name: "someone-elses-script",
          ScriptType: 1,
          CreateLinkedPullZone: true,
        }),
      }),
    );
    const bystanderId = ((await other.json()) as { Id: number }).Id;
    fake.log.length = 0;
    let first = true;
    io.transport = async (request) => {
      if (first && request.method === "POST") {
        first = false;
        throw new Error("the request was lost");
      }
      return fake.handle(request);
    };
    // The listing gives the bystander's id under the session's name, which is the run's own: it is read from what the tool printed.
    const run2 = io.transport;
    io.transport = async (request) => {
      const response = await run2(request);
      const url = new URL(request.url);
      if (request.method !== "GET" || url.pathname !== "/compute/script") {
        return response;
      }
      const body = (await response.json()) as {
        Items: Array<Record<string, unknown>>;
      };
      const name = printed
        .find((line) => line.trim().startsWith('Edge Scripts named "'))
        ?.trim()
        .split('"')[1];
      for (const item of body.Items) {
        if (item.Id === bystanderId) item.Name = name;
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    expect(await run(io, "creation-listing-wrong-id")).toBe(1);
    expect(fake.state.scripts.has(bystanderId)).toBe(true);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
    expect(
      printed.filter((line) =>
        line.includes(
          `script ${bystanderId} is not a script of the session's name`,
        ),
      ).length,
    ).toBe(1);
  });

  test("the listing is read to its end though a script of the name was found on its first page", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const before = snapshot(fake.state);
    // Two scripts are made under the name while their creations answer an error; the listing gives one per page.
    let creations = 0;
    io.transport = async (request) => {
      const url = new URL(request.url);
      if (request.method === "POST" && url.pathname === "/compute/script") {
        creations += 1;
        if (creations === 2) {
          const body = (await request.json()) as Record<string, unknown>;
          for (const suffix of ["-a", "-b"]) {
            await acceptedUnder(
              fake,
              String(body.Name),
              await fake.handle(
                new Request(request.url, {
                  method: "POST",
                  headers: request.headers,
                  body: JSON.stringify({
                    ...body,
                    Name: `${String(body.Name)}${suffix}`,
                  }),
                }),
              ),
            );
          }
          return new Response(null, { status: 500 });
        }
      }
      if (request.method === "GET" && url.pathname === "/compute/script") {
        const page = Number(url.searchParams.get("page"));
        const whole = new URL(request.url);
        whole.searchParams.set("page", "1");
        const response = await fake.handle(
          new Request(whole.toString(), { headers: request.headers }),
        );
        const body = (await response.json()) as {
          Items: Array<Record<string, unknown>>;
        };
        // The first page ends with the first script of the name; the second holds the other.
        const half =
          body.Items.findIndex((item) => NAME.test(String(item.Name))) + 1;
        expect(half).toBeGreaterThan(0);
        const items =
          page === 1 ? body.Items.slice(0, half) : body.Items.slice(half);
        if (page === 2) {
          expect(
            items.filter((item) => NAME.test(String(item.Name))).length,
          ).toBe(1);
        }
        return new Response(
          JSON.stringify({ ...body, Items: items, HasMoreItems: page === 1 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return fake.handle(request);
    };
    expect(await run(io, "creation-two-pages")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(snapshot(fake.state)).toEqual(before);
  });

  test("the one zone a script answer links, with every hostname the script reports", () => {
    const zone = {
      Id: 7,
      PullZoneName: "made-zone",
      DefaultHostname: "https://Made.bunny.test/",
    };
    const script = {
      Id: 3,
      Name: "made",
      DefaultHostname: "https://made.bunny.test",
      SystemHostname: "https://made-zone.b-cdn.test",
      LinkedPullZones: [zone],
    };
    expect(linkedZone(script, 3, "made")).toEqual({
      id: 7,
      name: "made-zone",
      scriptId: 3,
      hostnames: ["made.bunny.test", "made-zone.b-cdn.test"],
    });
    // A script that reports no hostname of its own still has its zone's.
    expect(
      linkedZone(
        { Id: 3, Name: "made", SystemHostname: null, LinkedPullZones: [zone] },
        3,
        "made",
      ),
    ).toEqual({
      id: 7,
      name: "made-zone",
      scriptId: 3,
      hostnames: ["made.bunny.test"],
    });
    expect(linkedZone({ ...script, LinkedPullZones: [] }, 3, "made")).toBe(
      "none",
    );
    // The answer of another script, whole and well formed, is not an answer about this one.
    expect(linkedZone(script, 4, "made")).toBe("unreadable");
    // Nor is a script of another name, whatever id it carries: an id that is wrong at its source leads nowhere.
    expect(linkedZone(script, 3, "made-2")).toBe("unreadable");
    expect(linkedZone({ ...script, Name: "made-2" }, 3, "made")).toBe(
      "unreadable",
    );
    expect(linkedZone({ ...script, Name: undefined }, 3, "made")).toBe(
      "unreadable",
    );
    const unreadable: unknown[] = [
      {},
      { ...script, LinkedPullZones: null },
      { ...script, LinkedPullZones: [zone, zone] },
      { ...script, LinkedPullZones: [zone, "x"] },
      { ...script, LinkedPullZones: ["x"] },
      { ...script, LinkedPullZones: [{ ...zone, Id: 0 }] },
      { ...script, LinkedPullZones: [{ ...zone, Id: -7 }] },
      { ...script, LinkedPullZones: [{ ...zone, Id: 7.5 }] },
      // Whole numbers that do not print as digits, or cannot be told from their neighbours.
      { ...script, LinkedPullZones: [{ ...zone, Id: 1e21 }] },
      { ...script, LinkedPullZones: [{ ...zone, Id: 2 ** 53 }] },
      { ...script, LinkedPullZones: [{ ...zone, Id: "7" }] },
      { ...script, LinkedPullZones: [{ ...zone, PullZoneName: "" }] },
      { ...script, LinkedPullZones: [{ ...zone, DefaultHostname: null }] },
      {
        ...script,
        LinkedPullZones: [{ ...zone, DefaultHostname: "https://" }],
      },
      // The script must say which script it is: the zone is held to that id.
      { ...script, Id: undefined },
      { ...script, Id: 0 },
      { ...script, Id: "3" },
      null,
    ];
    for (const answer of unreadable) {
      expect([answer, linkedZone(answer, 3, "made")]).toEqual([
        answer,
        "unreadable",
      ]);
    }
  });

  test("what counts as the session's zone", () => {
    const linked = {
      id: 7,
      name: "made-zone",
      scriptId: 3,
      hostnames: ["made.bunny.test", "made-zone.b-cdn.test"],
    };
    const system = {
      Value: "made-zone.b-cdn.test",
      IsSystemHostname: true,
      IsManagedHostname: true,
    };
    const managed = {
      Value: "Made.bunny.test",
      IsSystemHostname: false,
      IsManagedHostname: true,
    };
    const zone = {
      Id: 7,
      Name: "made-zone",
      EdgeScriptId: 3,
      Hostnames: [system, managed],
    };
    // Once its script is deleted the zone names none: the session's only if it was seen to name the script before.
    const unlinked = { ...zone, EdgeScriptId: -1 };
    expect(zoneIsTheSessions(unlinked, linked, true)).toBe(true);
    expect(zoneIsTheSessions(unlinked, linked, false)).toBe(false);
    expect(zoneIsTheSessions(unlinked, linked)).toBe(false);
    for (const other of [0, -2, 4, null, undefined, "-1"]) {
      expect([
        other,
        zoneIsTheSessions({ ...zone, EdgeScriptId: other }, linked, true),
      ]).toEqual([other, false]);
    }
    // Staging's form, and a zone with its system hostname alone.
    expect(zoneIsTheSessions(zone, linked)).toBe(true);
    expect(zoneIsTheSessions(zone, linked, true)).toBe(true);
    expect(zoneIsTheSessions({ ...zone, Hostnames: [system] }, linked)).toBe(
      true,
    );
    const others: Array<[string, unknown]> = [
      ["another id", { ...zone, Id: 8 }],
      ["another name", { ...zone, Name: "made-zone-2" }],
      ["the name in another case", { ...zone, Name: "Made-Zone" }],
      ["another script's zone", { ...zone, EdgeScriptId: 4 }],
      ["no script named", { Id: 7, Name: "made-zone", Hostnames: [system] }],
      ["a script named as text", { ...zone, EdgeScriptId: "3" }],
      ["no hostnames", { ...zone, Hostnames: [] }],
      ["hostnames that are not a list", { ...zone, Hostnames: null }],
      ["no system hostname", { ...zone, Hostnames: [managed] }],
      [
        "two system hostnames",
        {
          ...zone,
          Hostnames: [system, { ...managed, IsSystemHostname: true }],
        },
      ],
      [
        "a hostname the script does not report",
        {
          ...zone,
          Hostnames: [
            system,
            managed,
            { ...managed, Value: "shop.example.org" },
          ],
        },
      ],
      [
        "a reported hostname that is not managed",
        {
          ...zone,
          Hostnames: [system, { ...managed, IsManagedHostname: false }],
        },
      ],
      [
        "the same hostname twice",
        { ...zone, Hostnames: [system, managed, managed] },
      ],
      [
        "an entry that is not an object",
        { ...zone, Hostnames: [system, "made.bunny.test"] },
      ],
      [
        "an entry with no value",
        { ...zone, Hostnames: [system, { ...managed, Value: null }] },
      ],
      [
        "a hostname that is the tail of a reported one",
        { ...zone, Hostnames: [system, { ...managed, Value: "bunny.test" }] },
      ],
      [
        "a hostname a reported one is the tail of",
        {
          ...zone,
          Hostnames: [system, { ...managed, Value: "x.made.bunny.test" }],
        },
      ],
      [
        "a hostname that only starts like a reported one",
        {
          ...zone,
          Hostnames: [
            system,
            { ...managed, Value: "made.bunny.test.example.org" },
          ],
        },
      ],
      [
        "a system hostname the script does not report",
        { ...zone, Hostnames: [{ ...system, Value: "elsewhere.b-cdn.test" }] },
      ],
      ["nothing", null],
      ["a string", "made-zone"],
    ];
    for (const [what, other] of others) {
      expect([what, zoneIsTheSessions(other, linked)]).toEqual([what, false]);
      // Having been seen linked excuses a zone that names no script (-1) and nothing else: not even a zone with no such key.
      expect([what, zoneIsTheSessions(other, linked, true)]).toEqual([
        what,
        false,
      ]);
    }
  });
});

describe("the tool's own tree, with or without git", () => {
  // A source export: the layout, and no `.git` anywhere above the tool.
  const exported = join(scratch, "export");
  const tool = join(
    exported,
    "packages",
    "cli",
    "test",
    "snapshots",
    "conformance",
  );
  mkdirSync(tool, { recursive: true });

  test("is found by its layout", () => {
    expect(insideGitWorkTree(tool)).toBe(false);
    expect(ownTree(tool)).toBe(exported);
    expect(ownTree()).toBe(
      realpathSync(join(import.meta.dir, "../../../../..")),
    );
  });

  test("an --out anywhere inside it is refused, though no .git is above it", () => {
    for (const out of [
      join(tool, "fixtures", "raw"),
      join(exported, "captures"),
      exported,
    ]) {
      expect(insideOwnTree(out, tool)).toBe(true);
      expect(() => resolveOutsideRepo(out, tool)).toThrow(
        "--out is inside this repository. Captures stay outside.",
      );
    }
    const beside = join(scratch, "export-captures");
    expect(resolveOutsideRepo(beside, tool)).toBe(beside);
  });

  test("a tool that cannot find its tree writes nowhere", () => {
    const stray = join(scratch, "stray", "conformance");
    mkdirSync(stray, { recursive: true });
    expect(() => resolveOutsideRepo(join(scratch, "anywhere"), stray)).toThrow(
      "The tool cannot find the tree it lives in",
    );
  });
});

describe("the key never reaches the terminal or a file", () => {
  // Keys a paste produces: typographic quotes around it, a line break after it.
  const malformed: Array<[string, string]> = [
    ["typographic quotes", `\u201c${KEY}\u201d`],
    ["a line break inside", `${KEY.slice(0, 12)}\n${KEY.slice(12)}`],
    ["a carriage return at the end", `${KEY}\r`],
    ["a space inside", `${KEY.slice(0, 12)} ${KEY.slice(12)}`],
    ["a NUL", `${KEY}\u0000`],
  ];

  for (const [name, key] of malformed) {
    test(`a key with ${name} is refused before any request is built`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: key });
      const out = join(
        scratch,
        `bad-key-${malformed.findIndex(([n]) => n === name)}`,
      );
      expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
      expect(fake.log).toEqual([]);
      const text = printed.join("\n");
      expect(countLiteral(text, key)).toBe(0);
      expect(countLiteral(text, KEY)).toBe(0);
      expect(text.includes(KEY.slice(0, 12))).toBe(false);
      expect(printed[printed.length - 1]).toBe(
        "BUNNY_RECORD_API_KEY cannot be used: it holds a character that is not printable ASCII, or a space (look for quotes, a line break or a tab picked up by a paste). Nothing was sent.",
      );
      expect(() => readdirSync(out)).toThrow();
    });
  }

  test("the session itself refuses such a key, whoever calls it", async () => {
    const key = `\u201c${KEY}\u201d`;
    const fake = createFakeApi({ validKeys: [key] });
    const result = await runSession({
      session: "script",
      params: {
        suffix: "x",
        today: "2026-03-05",
        unknownUuid: "none",
        issue: false,
      },
      transport: fake.handle,
      baseUrl: "http://fake-api.test",
      key,
      dryRun: false,
    });
    expect(fake.log).toEqual([]);
    expect(result.error?.message).toBe(
      "The API key cannot be used: it holds a character that is not printable ASCII, or a space (look for quotes, a line break or a tab picked up by a paste).",
    );
  });

  test("the reasons name the problem and never the key", () => {
    expect(keyProblem(KEY)).toBeNull();
    expect(keyProblem("short")).toBe(
      "it is 5 characters long, too short to be an API key",
    );
    for (const [, key] of malformed) {
      expect(countLiteral(keyProblem(key) ?? "", KEY.slice(0, 8))).toBe(0);
    }
  });

  test("an error from the runtime is never printed, whatever it says", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    let count = 0;
    io.transport = (request) => {
      count += 1;
      if (count !== 3) return fake.handle(request);
      // What the runtime does for a header it cannot carry: quote the value.
      const leaky = new TypeError(
        `Header 'AccessKey' has invalid value: '${request.headers.get("AccessKey")}'`,
      );
      leaky.cause = new Error(`cause holding ${KEY}`);
      return Promise.reject(leaky);
    };
    const out = join(scratch, "leaky-error");
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
    expect(
      printed.filter((line) => line.startsWith("The session stopped early")),
    ).toEqual([
      "The session stopped early: scripts/list/rejected-key: the request could not be sent or its reply could not be read (TypeError)",
    ]);
    expect(countLiteral(printed.join("\n"), KEY)).toBe(0);
    expect(
      countLiteral(readFileSync(join(out, "script.json"), "utf8"), KEY),
    ).toBe(0);
  });

  const unsafe: Array<[string, Record<string, string>]> = [
    ["BUN_CONFIG_VERBOSE_FETCH", { BUN_CONFIG_VERBOSE_FETCH: "curl" }],
    ["BUN_CONFIG_VERBOSE_ANYTHING", { BUN_CONFIG_VERBOSE_ANYTHING: "1" }],
    ["HTTPS_PROXY", { HTTPS_PROXY: "http://proxy.example.com:8080" }],
    ["https_proxy", { https_proxy: "http://proxy.example.com:8080" }],
    ["NODE_TLS_REJECT_UNAUTHORIZED", { NODE_TLS_REJECT_UNAUTHORIZED: "0" }],
  ];
  for (const [name, extra] of unsafe) {
    test(`refuses to run with ${name} set`, async () => {
      const { fake, printed, io } = surroundings({
        BUNNY_RECORD_API_KEY: KEY,
        ...extra,
      });
      const out = join(scratch, `unsafe-${name}`);
      expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
      expect(fake.log).toEqual([]);
      expect(printed[printed.length - 1]).toBe(
        `Unset ${name} first: with it, the runtime prints request headers, or the request passes through another party. Nothing was sent.`,
      );
    });
  }

  test("an added certificate authority is refused like a proxy", () => {
    for (const name of [
      "NODE_EXTRA_CA_CERTS",
      "SSL_CERT_FILE",
      "SSL_CERT_DIR",
    ]) {
      expect(
        unsafeEnvironment({ [name]: "/somewhere/ca.pem", PATH: "/usr/bin" }),
      ).toEqual([name]);
    }
  });

  test("an ordinary environment is not refused", () => {
    expect(
      unsafeEnvironment({
        PATH: "/usr/bin",
        BUN_CONFIG_VERBOSE_FETCH: "",
        NODE_TLS_REJECT_UNAUTHORIZED: "1",
        BUNNY_RECORD_API_KEY: KEY,
      }),
    ).toEqual([]);
  });

  test("the backstop: a key the API echoes back is removed from the capture and the terminal", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.transport = async (request) => {
      const response = await fake.handle(request);
      if (response.status !== 404) return response;
      // An API that repeats the header it was sent, and a secret it was given.
      return new Response(
        JSON.stringify({
          Message: `No script for key ${request.headers.get("AccessKey")}`,
          Echo: SESSION_FAKES.secretValues[0],
        }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    };
    const out = join(scratch, "echo");
    await main(["script", "--out", out, "--yes"], io);
    const written = readFileSync(join(out, "script.json"), "utf8");
    expect(written).toContain("No script for key [removed]");
    expect(countLiteral(written, KEY)).toBe(0);
    for (const secret of SESSION_FAKES.secretValues) {
      expect(countLiteral(written, secret)).toBe(0);
      expect(countLiteral(printed.join("\n"), secret)).toBe(0);
    }
    expect(countLiteral(printed.join("\n"), KEY)).toBe(0);
    // The secrets still reached the API: only the copies kept here are removed.
    const sent = fake.log
      .filter(
        (entry) => entry.path.endsWith("/secrets") && entry.method === "PUT",
      )
      .map((entry) => (entry.body as { Secret: string }).Secret);
    expect(sent).toEqual([...SESSION_FAKES.secretValues]);
    expect(JSON.parse(written).exchanges.length).toBeGreaterThan(40);
  });

  test("the scrubber removes a secret plain, JSON-escaped and URL-encoded", () => {
    const secret = 'fake "secret" with/slash & more';
    const scrub = scrubber([secret, ""]);
    expect(scrub(`a ${secret} b`)).toBe("a [removed] b");
    expect(scrub(JSON.stringify({ value: secret }))).toBe(
      '{"value":"[removed]"}',
    );
    expect(scrub(`?q=${encodeURIComponent(secret)}`)).toBe("?q=[removed]");
    expect(scrub("nothing here")).toBe("nothing here");
  });

  test("the scrubber removes the key's base64, at each alignment and in both alphabets", () => {
    const key = "fake>>>key???with~~~odd>>>bytes???for-base64";
    const scrub = scrubber([key]);
    for (const prefix of ["", "a", "ab"]) {
      const encoded = Buffer.from(`${prefix}${key} and more`).toString(
        "base64",
      );
      expect(/[+/]/.test(encoded)).toBe(true);
      const urlSafe = encoded.replaceAll("+", "-").replaceAll("/", "_");
      for (const text of [encoded, urlSafe]) {
        const clean = scrub(`Authorization: ${text}`);
        expect(clean).toContain("[removed]");
        expect(countLiteral(clean, key)).toBe(0);
      }
    }
  });

  test("a signal aborts the session even when the terminal can no longer be written to", async () => {
    const { fake, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    io.error = (line) => {
      // A closed terminal: the write throws.
      if (line.startsWith("Interrupted")) throw new Error("EIO");
    };
    let count = 0;
    const aborted: boolean[] = [];
    io.transport = async (request) => {
      count += 1;
      const response = await fake.handle(request);
      if (count === 5) {
        process.emit("SIGHUP");
        aborted.push(request.signal.aborted);
      }
      if (request.signal.aborted) throw new Error("aborted");
      return response;
    };
    const out = join(scratch, "closed-terminal");
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
    expect(aborted).toEqual([true]);
    const capture = JSON.parse(
      readFileSync(join(out, "script.json"), "utf8"),
    ) as Capture;
    expect(capture.exchanges.length).toBe(4);
    expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
  });
});

describe("the recorder, before and around the session", () => {
  test("an --out that cannot be written is found before the first request", async () => {
    const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const file = join(scratch, "a-file");
    writeFileSync(file, "");
    // A directory cannot be made under a file.
    const out = join(file, "captures");
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
    expect(fake.log).toEqual([]);
    expect(printed[printed.length - 1]).toBe(
      "--out cannot be created or written to. Nothing was sent.",
    );
  });

  test("the output directory exists, private, when the first request goes out", async () => {
    const { fake, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    const out = join(scratch, "early-dir");
    const modes: number[] = [];
    io.transport = (request) => {
      if (modes.length === 0) modes.push(statSync(out).mode & 0o777);
      return fake.handle(request);
    };
    expect(await main(["script", "--out", out, "--yes"], io)).toBe(0);
    expect(modes).toEqual([0o700]);
    expect(readdirSync(out)).toEqual(["script.json"]);
  });

  // Named here, not read from the recorder: a signal dropped there must fail here.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    test(`${signal} stops the session and removes what it created`, async () => {
      const { fake, printed, io } = surroundings({ BUNNY_RECORD_API_KEY: KEY });
      let count = 0;
      io.transport = async (request) => {
        count += 1;
        const response = await fake.handle(request);
        // After the script exists: the terminal closes, or the process is told to stop.
        if (count === 5) process.emit(signal);
        if (request.signal.aborted) throw new Error("aborted");
        return response;
      };
      const out = join(scratch, `signal-${signal}`);
      expect(await main(["script", "--out", out, "--yes"], io)).toBe(1);
      expect(printed).toContain(
        "Interrupted. Removing what the session created...",
      );
      expect(snapshot(fake.state)).toEqual(snapshot(seedState()));
      const capture = JSON.parse(
        readFileSync(join(out, "script.json"), "utf8"),
      ) as Capture;
      expect(capture.complete).toBe(false);
      expect(capture.exchanges.length).toBe(4);
      expect(process.listenerCount(signal)).toBe(listenersBefore[signal] ?? -1);
    });
  }

  test("the plan warns about a wildcard for the hostname it never adds, with and without --issue", async () => {
    for (const issue of [[], ["--issue"]]) {
      const { printed, io } = surroundings();
      const argv = [
        "pullzone",
        "--pull-zone",
        "2004",
        "--domain",
        "shop.example.com",
        ...issue,
        "--out",
        join(scratch, "plan"),
        "--dry-run",
      ];
      expect(await main(argv, io)).toBe(0);
      const warnings = printed.filter((line) =>
        line.includes("never adds to a zone"),
      );
      expect(warnings.length).toBe(1);
      expect(warnings[0]).toContain(
        "If a wildcard hostname on any of your pull zones covers that name, a certificate is issued for it.",
      );
      // The request the warning is about is in the plan.
      expect(printed.join("\n")).toContain("certificate/issue/not-on-a-zone");
    }
  });
});
