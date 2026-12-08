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
import { KEPT_ERROR_MESSAGES } from "./sanitise.ts";
import {
  keyProblem,
  linkedZone,
  RECORDED_FAILURE_SENTENCE,
  runSession,
  SESSION_FAKES,
  SETTLE_MS,
  zoneHostnames,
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
    settleMs: 0,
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

describe("the pull-zone session and what it may leave on the zone", () => {
  // A zone with hostnames of its own: a custom one, a managed one and the system one. None is the session's.
  const ZONE = IDS.alphaZone;
  const DOMAIN = "recorded.example.com";
  const run = (io: Surroundings, out: string, extra: string[] = []) =>
    main(
      [
        "pullzone",
        "--pull-zone",
        String(ZONE),
        "--domain",
        DOMAIN,
        ...extra,
        "--out",
        join(scratch, out),
        "--yes",
      ],
      io,
    );
  const world = () => {
    const made = surroundings({ BUNNY_RECORD_API_KEY: KEY });
    made.fake.state.certificateRefused.add(DOMAIN);
    return made;
  };
  type Fake = ReturnType<typeof createFakeApi>;
  const names = (fake: Fake) =>
    (fake.state.pullZones.get(ZONE)?.Hostnames ?? []).map(
      (hostname) => hostname.Value,
    );
  const pathOf = (request: Request) => new URL(request.url).pathname;
  const isZoneRead = (request: Request) =>
    request.method === "GET" && pathOf(request) === `/pullzone/${ZONE}`;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  /** A second copy of a request, so one can be sent and the other read afterwards. */
  const again = (request: Request): Request =>
    new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.clone().body,
      duplex: "half",
    } as RequestInit);
  /** The `Hostname` of every write the fake was sent, in order. */
  const written = async (requests: Request[]) =>
    Promise.all(
      requests
        .filter((request) => request.method !== "GET")
        .map(async (request) => [
          request.method,
          pathOf(request).replace(`/pullzone/${ZONE}/`, ""),
          ((await request.clone().json()) as { Hostname?: string }).Hostname,
        ]),
    );
  /** Keeps every request, with its body readable afterwards. */
  const recording = (fake: Fake, requests: Request[]) => (request: Request) => {
    requests.push(again(request));
    return fake.handle(request);
  };

  test("a clean run on a zone with hostnames of its own: every write names a hostname the session sent, and the zone ends as it began", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    expect(before.length).toBe(3);
    const requests: Request[] = [];
    io.transport = recording(fake, requests);
    expect(await run(io, "pz-clean")).toBe(0);
    expect(printed).toContain("Everything the session created was removed.");
    expect(names(fake)).toEqual(before);
    const unregistered = expect.stringMatching(
      /^cli-conformance-unregistered-\d{8}-[0-9a-f]{8}\.recorded\.example\.com$/,
    );
    expect(await written(requests)).toEqual([
      ["POST", "addHostname", SESSION_FAKES.invalidHostname],
      ["POST", "addHostname", DOMAIN],
      ["POST", "addHostname", DOMAIN],
      ["POST", "setForceSSL", DOMAIN],
      ["POST", "setForceSSL", DOMAIN],
      ["POST", "setForceSSL", unregistered],
      ["DELETE", "removeHostname", DOMAIN],
      ["DELETE", "removeHostname", DOMAIN],
    ]);
    // No write went anywhere but the named zone.
    expect(
      requests.filter(
        (request) =>
          request.method !== "GET" &&
          !pathOf(request).startsWith(`/pullzone/${ZONE}/`),
      ),
    ).toEqual([]);
  });

  for (const [what, answer] of [
    ["an empty object", () => json({})],
    ["no list of hostnames", () => json({ Id: ZONE, Hostnames: null })],
    ["another zone's id", () => json({ Id: ZONE + 1, Hostnames: [] })],
    ["an empty list", () => json({ Id: ZONE, Hostnames: [] })],
    ["an entry without a name", () => json({ Id: ZONE, Hostnames: [{}] })],
    [
      "a page that is not JSON",
      () =>
        new Response("<html></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    ],
  ] as const) {
    test(`a first read answered 200 with ${what} stops the session before any write`, async () => {
      const { fake, printed, io } = world();
      const before = names(fake);
      const requests: Request[] = [];
      io.transport = (request) => {
        requests.push(again(request));
        return requests.length === 1
          ? Promise.resolve(answer())
          : fake.handle(request);
      };
      expect(await run(io, `pz-first-read-${what.replace(/\W+/g, "-")}`)).toBe(
        1,
      );
      expect(requests.length).toBe(1);
      expect(names(fake)).toEqual(before);
      expect(
        printed.filter((line) => line.startsWith("The session stopped early")),
      ).toEqual([
        `The session stopped early: Pull zone ${ZONE} was answered, but not as a pull zone of that id with a list of hostnames. Nothing was written.`,
      ]);
    });
  }

  test("an add the API refuses, for a name someone else put on the zone meanwhile: that hostname is not removed, and is said", async () => {
    const { fake, printed, io } = world();
    let adds = 0;
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        pathOf(request).endsWith("/addHostname")
      ) {
        adds += 1;
        if (adds === 2) {
          // Someone else adds the domain between the session's first read and its add; the session's own is refused.
          await fake.handle(again(request));
          return json({ Message: "The hostname is already registered." }, 400);
        }
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-refused-add")).toBe(1);
    expect(names(fake)).toContain(DOMAIN);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
    expect(
      printed.filter((line) => line.includes("though the API refused")),
    ).toEqual([
      expect.stringContaining(
        `"${DOMAIN}" is on the zone though the API refused the session's add; someone else may have added it, and it was not removed`,
      ),
    ]);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  test("the invalid hostname accepted and stored under another spelling is not the session's to remove, and is said", async () => {
    const { fake, printed, io } = world();
    const stored = "cli-conformance-invalid.example.net";
    io.transport = async (request) => {
      if (
        request.method === "POST" &&
        pathOf(request).endsWith("/addHostname")
      ) {
        const body = (await request.clone().json()) as { Hostname: string };
        if (body.Hostname === SESSION_FAKES.invalidHostname) {
          return fake.handle(
            new Request(request.url, {
              method: "POST",
              headers: request.headers,
              body: JSON.stringify({ Hostname: stored }),
            }),
          );
        }
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-invalid-accepted")).toBe(1);
    expect(names(fake)).toContain(stored);
    expect(names(fake)).not.toContain(DOMAIN);
    expect(
      printed.filter((line) => line.includes("did not send that name")),
    ).toEqual([
      expect.stringContaining(
        `"${stored}" is on the zone and was not there before; the session did not send that name, and did not remove it`,
      ),
    ]);
    expect(printed).not.toContain(
      "Everything the session created was removed.",
    );
  });

  for (const status of [204, 404, 400]) {
    test(`a remove that answers ${status} and removes nothing: the hostname is left, and the run says so`, async () => {
      const { fake, printed, io } = world();
      io.transport = (request) =>
        request.method === "DELETE"
          ? Promise.resolve(new Response(null, { status }))
          : fake.handle(request);
      expect(await run(io, `pz-remove-${status}`)).toBe(1);
      expect(names(fake)).toContain(DOMAIN);
      // Something was left without the session stopping early: the capture is not one to sanitise.
      const capture = JSON.parse(
        readFileSync(
          join(scratch, `pz-remove-${status}`, "pullzone.json"),
          "utf8",
        ),
      ) as Capture;
      expect(capture.complete).toBe(false);
      expect(printed).toContain("NOT REMOVED. Remove by hand:");
      expect(
        printed.filter((line) =>
          line.includes(`"${DOMAIN}" could not be removed`),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(
        "Everything the session created was removed.",
      );
    });
  }

  for (const [what, answer] of [
    ["404", () => new Response(null, { status: 404 })],
    ["500", () => new Response(null, { status: 500 })],
    ["200 with an empty object", () => json({})],
    [
      "200 with no list of hostnames",
      () => json({ Id: ZONE, Hostnames: null }),
    ],
    ["200 with an empty body", () => new Response(null, { status: 200 })],
    ["a failed request", () => Promise.reject(new Error("socket closed"))],
  ] as const) {
    test(`a cleanup read answered ${what} is not "nothing left": the run says the zone could not be read, and what to look for`, async () => {
      const { fake, printed, io } = world();
      let removed = false;
      io.transport = async (request) => {
        // The session's own removes do nothing, and every read of the zone after them is unusable.
        if (request.method === "DELETE") {
          removed = true;
          return new Response(null, { status: 500 });
        }
        if (removed && isZoneRead(request)) return answer();
        return fake.handle(request);
      };
      expect(
        await run(io, `pz-cleanup-read-${what.replace(/\W+/g, "-")}`),
      ).toBe(1);
      expect(names(fake)).toContain(DOMAIN);
      expect(
        printed.filter(
          (line) =>
            line.includes(`pull zone ${ZONE} could not be read`) &&
            line.includes("Check it for:") &&
            line.includes(DOMAIN),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(
        "Everything the session created was removed.",
      );
    });
  }

  test("a write that should add nothing and adds the name it carries: the session removes it", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = async (request) => {
      const response = await fake.handle(again(request));
      if (
        request.method === "POST" &&
        pathOf(request).endsWith("/setForceSSL")
      ) {
        const body = (await request.clone().json()) as { Hostname: string };
        if (body.Hostname.startsWith("cli-conformance-unregistered-")) {
          // The API creates the hostname it was asked to force SSL on.
          fake.state.pullZones.get(ZONE)?.Hostnames.push({
            Id: 990003,
            Value: body.Hostname,
            ForceSSL: true,
            IsSystemHostname: false,
            IsManagedHostname: false,
            HasCertificate: false,
            Certificate: null,
            CertificateKey: null,
            CertificateKeyType: 0,
            CertificateProvisionType: 0,
          });
        }
      }
      return response;
    };
    expect(await run(io, "pz-force-ssl-creates")).toBe(0);
    expect(names(fake)).toEqual(before);
    expect(printed).toContain("Everything the session created was removed.");
  });

  for (const [which, label] of [
    ["the name it never adds to a zone", "cli-conformance-unregistered-"],
    ["the domain", DOMAIN],
  ] as const) {
    test(`a certificate granted for ${which}, where a refusal was expected, stops the run and is said; the zone ends as it began`, async () => {
      const { fake, printed, io } = world();
      const before = names(fake);
      io.transport = (request) => {
        const url = new URL(request.url);
        return url.pathname === "/pullzone/loadFreeCertificate" &&
          (url.searchParams.get("hostname") ?? "").startsWith(label)
          ? Promise.resolve(new Response(null, { status: 200 }))
          : fake.handle(request);
      };
      expect(await run(io, `pz-certificate-granted-${label.length}`)).toBe(1);
      expect(
        printed.filter(
          (line) =>
            line.startsWith(
              "The session stopped early: A certificate was granted for ",
            ) &&
            line.includes("where a refusal was expected") &&
            line.includes("delete it, do not sanitise it"),
        ).length,
      ).toBe(1);
      expect(names(fake)).toEqual(before);
      expect(printed).not.toContain(
        "Everything the session created was removed.",
      );
    });
  }

  for (const starts of [false, true]) {
    test(`Force SSL is set both ways and ends ${starts ? "on, as the hostname started" : "off, as the hostname started"}`, async () => {
      const { fake, io } = world();
      const requests: Request[] = [];
      io.transport = async (request) => {
        requests.push(again(request));
        const response = await fake.handle(request);
        if (
          starts &&
          request.method === "POST" &&
          pathOf(request).endsWith("/addHostname")
        ) {
          // The API adds a hostname with Force SSL already on.
          for (const hostname of fake.state.pullZones.get(ZONE)?.Hostnames ??
            []) {
            if (hostname.Value === DOMAIN) hostname.ForceSSL = true;
          }
        }
        return response;
      };
      expect(await run(io, `pz-force-ssl-${starts}`)).toBe(0);
      const forced = await Promise.all(
        requests
          .filter(
            (request) =>
              request.method === "POST" &&
              pathOf(request).endsWith("/setForceSSL"),
          )
          .map(
            async (request) =>
              (await request.json()) as { Hostname: string; ForceSSL: boolean },
          ),
      );
      expect(
        forced
          .filter((body) => body.Hostname === DOMAIN)
          .map((body) => body.ForceSSL),
      ).toEqual(starts ? [false, true] : [true, false]);
    });
  }

  test("a capture that cannot be written does not keep what is left from being said", async () => {
    const { fake, printed, io } = world();
    const out = join(scratch, "pz-unwritable");
    io.transport = (request) => {
      if (request.method === "DELETE") {
        // By the time the session ends, the output directory is a file's parent that refuses writes.
        rmSync(out, { recursive: true, force: true });
        writeFileSync(out, "in the way");
        return Promise.resolve(new Response(null, { status: 500 }));
      }
      return fake.handle(request);
    };
    expect(
      await main(
        [
          "pullzone",
          "--pull-zone",
          String(ZONE),
          "--domain",
          DOMAIN,
          "--out",
          out,
          "--yes",
        ],
        io,
      ),
    ).toBe(1);
    expect(printed).toContain("The capture could not be written.");
    // What is left is said before the capture is attempted.
    expect(printed.indexOf("NOT REMOVED. Remove by hand:")).toBeGreaterThan(-1);
    expect(printed.indexOf("NOT REMOVED. Remove by hand:")).toBeLessThan(
      printed.indexOf("The capture could not be written."),
    );
    expect(
      printed.filter((line) =>
        line.includes(`"${DOMAIN}" could not be removed`),
      ).length,
    ).toBe(1);
    rmSync(out, { force: true });
  });

  /** Puts a hostname on the fake's zone, as an accepted add would. */
  const put = (fake: Fake, name: string) => {
    fake.state.pullZones.get(ZONE)?.Hostnames.push({
      Id: 990100 + names(fake).length,
      Value: name,
      ForceSSL: false,
      IsSystemHostname: false,
      IsManagedHostname: false,
      HasCertificate: false,
      Certificate: null,
      CertificateKey: null,
      CertificateKeyType: 0,
      CertificateProvisionType: 0,
    });
  };
  /** A request as it was sent: enough to say what a write named. */
  interface Seen {
    method: string;
    path: string;
    body: { Hostname?: string; ForceSSL?: boolean } | undefined;
  }
  /** Reads a request's body from a clone, so the request itself can still be sent. */
  const seen = async (request: Request): Promise<Seen> => {
    const text = await request.clone().text();
    return {
      method: request.method,
      path: pathOf(request),
      body: text === "" ? undefined : (JSON.parse(text) as Seen["body"]),
    };
  };
  const isAddOf = async (request: Request, name: string) =>
    request.method === "POST" &&
    pathOf(request).endsWith("/addHostname") &&
    (await seen(request)).body?.Hostname === name;
  const ALL_CLEAR = "Everything the session created was removed.";
  /** What the API was recorded answering to the invalid hostname's add. */
  const recordedFailure = () =>
    json({ Message: RECORDED_FAILURE_SENTENCE }, 500);

  for (const [what, answer, said] of [
    ["404", () => new Response(null, { status: 404 }), "the API answered 404"],
    ["an empty object", () => json({}), "not a readable pull zone"],
    [
      "an empty list",
      () => json({ Id: ZONE, Hostnames: [] }),
      "its answer no longer lists",
    ],
  ] as const) {
    test(`the read after the cleanup's remove answered ${what} is not "gone"`, async () => {
      const { fake, printed, io } = world();
      let reads = 0;
      let removing = false;
      io.transport = async (request) => {
        // No remove does anything. After the first, the zone is read by the session, by the cleanup, and by the cleanup again.
        if (request.method === "DELETE") {
          removing = true;
          return new Response(null, { status: 500 });
        }
        if (removing && isZoneRead(request) && ++reads === 3) return answer();
        return fake.handle(request);
      };
      expect(await run(io, `pz-verify-${what.replace(/\W+/g, "-")}`)).toBe(1);
      expect(reads).toBe(3);
      expect(names(fake)).toContain(DOMAIN);
      expect(
        printed.filter(
          (line) =>
            line.includes(`pull zone ${ZONE} could not be read`) &&
            line.includes(said) &&
            line.includes(DOMAIN),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(ALL_CLEAR);
    });
  }

  test("a cleanup read that lists nothing, on a zone that had hostnames, is not a clean zone", async () => {
    const { fake, printed, io } = world();
    let removing = false;
    io.transport = async (request) => {
      if (request.method === "DELETE") {
        removing = true;
        return new Response(null, { status: 500 });
      }
      if (removing && isZoneRead(request)) {
        return json({ Id: ZONE, Hostnames: [] });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-empty-list")).toBe(1);
    expect(names(fake)).toContain(DOMAIN);
    expect(
      printed.filter(
        (line) =>
          line.includes("its answer no longer lists") &&
          line.includes("shop.example.com") &&
          line.includes("which the zone had at the start"),
      ).length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a list that is behind: the hostname is not listed, but every remove was answered with an error", async () => {
    const { fake, printed, io } = world();
    const start = structuredClone(fake.state.pullZones.get(ZONE));
    let removing = false;
    io.transport = async (request) => {
      if (request.method === "DELETE") {
        removing = true;
        return new Response(null, { status: 500 });
      }
      // The zone as it was before the session wrote: readable, complete, and out of date.
      if (removing && isZoneRead(request)) return json(start);
      return fake.handle(request);
    };
    expect(await run(io, "pz-stale-list")).toBe(1);
    expect(names(fake)).toContain(DOMAIN);
    expect(
      printed.filter((line) =>
        line.includes(
          `"${DOMAIN}" is not listed on the zone, but the only answer to removing it was 500: read the zone again`,
        ),
      ).length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  /** The fake's zone as it answers now, without the names given: a list that is behind, or partial. */
  const without = (fake: Fake, ...gone: string[]) => {
    const zone = structuredClone(fake.state.pullZones.get(ZONE));
    if (zone) {
      zone.Hostnames = zone.Hostnames.filter(
        (hostname) => !gone.includes(hostname.Value),
      );
    }
    return json(zone);
  };
  const stale = (line: string, name: string, status: number) =>
    line.includes(
      `"${name.toLowerCase()}" is not listed on the zone, but the only answer to removing it was ${status}: read the zone again`,
    );

  test("a list that is behind after the cleanup's own remove was answered with an error", async () => {
    const { fake, printed, io } = world();
    let cleanupRemoves = 0;
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, SESSION_FAKES.invalidHostname);
        return new Response(null, { status: 204 });
      }
      const sent = await seen(request);
      if (
        sent.method === "DELETE" &&
        sent.body?.Hostname === SESSION_FAKES.invalidHostname
      ) {
        // Only the cleanup removes this name. Its remove fails, and the list read after it is behind.
        cleanupRemoves += 1;
        return new Response(null, { status: 500 });
      }
      if (cleanupRemoves > 0 && isZoneRead(request)) {
        return without(fake, SESSION_FAKES.invalidHostname);
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-stale-after-cleanup-remove")).toBe(1);
    expect(cleanupRemoves).toBe(1);
    expect(names(fake)).toContain(SESSION_FAKES.invalidHostname);
    expect(
      printed.filter((line) => stale(line, SESSION_FAKES.invalidHostname, 500))
        .length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a remove answered 404 is not an accepted remove: a list that is behind after it is said", async () => {
    const { fake, printed, io } = world();
    let removing = false;
    io.transport = async (request) => {
      if (request.method === "DELETE") {
        removing = true;
        return new Response(null, { status: 404 });
      }
      if (removing && isZoneRead(request)) return without(fake, DOMAIN);
      return fake.handle(request);
    };
    expect(await run(io, "pz-stale-404")).toBe(1);
    expect(names(fake)).toContain(DOMAIN);
    expect(printed.filter((line) => stale(line, DOMAIN, 404)).length).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a remove whose reply is lost is not an accepted remove either, when another was answered with an error", async () => {
    const { fake, printed, io } = world();
    let removes = 0;
    io.transport = async (request) => {
      if (request.method === "DELETE") {
        // The session's two removes fail; the cleanup's reply is lost; none removes anything.
        removes += 1;
        if (removes === 3) throw new Error("socket closed");
        return new Response(null, { status: 500 });
      }
      if (removes === 3 && isZoneRead(request)) return without(fake, DOMAIN);
      return fake.handle(request);
    };
    expect(await run(io, "pz-stale-lost-reply")).toBe(1);
    expect(removes).toBe(3);
    expect(names(fake)).toContain(DOMAIN);
    expect(printed.filter((line) => stale(line, DOMAIN, 500)).length).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("with --issue, the remove of the hostname nothing points at counts too", async () => {
    const { fake, printed, io } = world();
    let unpointed = "";
    let removes = 0;
    io.transport = async (request) => {
      const sent = await seen(request);
      const name = sent.body?.Hostname ?? "";
      if (name.startsWith("cli-conformance-unpointed-")) {
        // Its certificate is refused, as for a name nothing points at, so the session reaches its own remove.
        fake.state.certificateRefused.add(name.toLowerCase());
        if (sent.method === "DELETE") {
          removes += 1;
          unpointed = name;
          return new Response(null, { status: 500 });
        }
      }
      if (unpointed !== "" && isZoneRead(request)) {
        return without(fake, unpointed);
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-stale-unpointed", ["--issue"])).toBe(1);
    // The session's own remove, and no other: the cleanup does not see the name, so it sends none.
    expect(removes).toBe(1);
    expect(
      printed.filter((line) => line.startsWith("The session stopped early")),
    ).toEqual([]);
    expect(names(fake)).toContain(unpointed);
    expect(printed.filter((line) => stale(line, unpointed, 500)).length).toBe(
      1,
    );
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a cleanup read that lists all but one of the zone's own hostnames is not a readable zone", async () => {
    const { fake, printed, io } = world();
    let removing = false;
    io.transport = async (request) => {
      if (request.method === "DELETE") {
        removing = true;
        return new Response(null, { status: 204 });
      }
      // Every remove is answered as done and does nothing; the list then lacks the domain and one hostname of the owner's.
      if (removing && isZoneRead(request)) {
        return without(fake, DOMAIN, "shop.example.com");
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-partial-list")).toBe(1);
    expect(names(fake)).toContain(DOMAIN);
    expect(
      printed.filter(
        (line) =>
          line.includes("its answer no longer lists shop.example.com,") &&
          line.includes("which the zone had at the start"),
      ).length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a name another write created, which will not go, is said", async () => {
    const { fake, printed, io } = world();
    let created = "";
    io.transport = async (request) => {
      const sent = await seen(request);
      const name = sent.body?.Hostname ?? "";
      if (name.startsWith("cli-conformance-unregistered-")) {
        if (sent.method === "POST") {
          // The Force SSL write creates the hostname it names.
          created = name;
          put(fake, name);
          return new Response(null, { status: 204 });
        }
        // Its remove is answered as done and does nothing.
        return new Response(null, { status: 204 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-named-stays")).toBe(1);
    expect(names(fake)).toContain(created);
    expect(
      printed.filter((line) =>
        line.includes(`"${created}" could not be removed`),
      ).length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("the early stop and what the session cannot vouch for are said before the capture is attempted", async () => {
    const { fake, printed, io } = world();
    const out = join(scratch, "pz-order");
    io.transport = async (request) => {
      if (await isAddOf(request, DOMAIN)) {
        // Applied, its reply lost; and by the end the output directory is a file.
        await fake.handle(request);
        rmSync(out, { recursive: true, force: true });
        writeFileSync(out, "in the way");
        throw new Error("socket closed");
      }
      return fake.handle(request);
    };
    expect(
      await main(
        [
          "pullzone",
          "--pull-zone",
          String(ZONE),
          "--domain",
          DOMAIN,
          "--out",
          out,
          "--yes",
        ],
        io,
      ),
    ).toBe(1);
    const at = (start: string) =>
      printed.findIndex((line) => line.startsWith(start));
    const write = at("The capture could not be written.");
    expect(write).toBeGreaterThan(-1);
    for (const start of [
      "The session stopped early",
      "The session cannot vouch for everything:",
    ]) {
      expect([start, at(start) > -1 && at(start) < write]).toEqual([
        start,
        true,
      ]);
    }
    rmSync(out, { force: true });
  });

  test("with no pause given, the cleanup waits its two seconds: an add landing after one is still removed", async () => {
    const { fake, io } = world();
    const before = names(fake);
    delete io.settleMs;
    io.transport = async (request) => {
      if (await isAddOf(request, DOMAIN)) {
        const late = again(request);
        setTimeout(() => void fake.handle(late), 1000);
        throw new Error("socket closed");
      }
      return fake.handle(request);
    };
    const began = Date.now();
    expect(await run(io, "pz-default-pause")).toBe(1);
    expect(Date.now() - began).toBeGreaterThanOrEqual(1900);
    expect(names(fake)).toEqual(before);
  });

  test("an add answered 500 that was applied all the same: the hostname is removed, and the run says a remove was sent on a guess", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = async (request) => {
      if (await isAddOf(request, DOMAIN)) {
        await fake.handle(request);
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-add-500-applied")).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(
      printed.filter(
        (line) =>
          line.includes(`The add of "${DOMAIN}" was not answered`) &&
          line.includes("a remove was sent for it") &&
          line.includes("it was theirs"),
      ).length,
    ).toBe(1);
    expect(printed).toContain("The session cannot vouch for everything:");
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("an add answered 500 that was not applied, as staging answers the invalid hostname: nothing is removed, nothing is said, and the run is clean", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    const statuses: number[] = [];
    io.transport = async (request) => {
      const invalid = await isAddOf(request, SESSION_FAKES.invalidHostname);
      const response = await fake.handle(request);
      if (invalid) statuses.push(response.status);
      return response;
    };
    expect(await run(io, "pz-invalid-500-clean")).toBe(0);
    expect(statuses).toEqual([500]);
    expect(names(fake)).toEqual(before);
    expect(printed).not.toContain("The session cannot vouch for everything:");
    expect(printed).toContain(ALL_CLEAR);
  });

  test("a clean run does not pause: the invalid hostname's 500 is not an add on its way", async () => {
    const { printed, io } = world();
    io.settleMs = 1500;
    const began = Date.now();
    expect(await run(io, "pz-no-pause")).toBe(0);
    expect(Date.now() - began).toBeLessThan(1000);
    expect(printed).toContain(ALL_CLEAR);
  });

  for (const [what, name, status] of [
    ["the invalid hostname answered 501", SESSION_FAKES.invalidHostname, 501],
    ["the invalid hostname answered 502", SESSION_FAKES.invalidHostname, 502],
    ["the invalid hostname answered 503", SESSION_FAKES.invalidHostname, 503],
    ["the invalid hostname answered 504", SESSION_FAKES.invalidHostname, 504],
    ["the invalid hostname answered 599", SESSION_FAKES.invalidHostname, 599],
    ["the invalid hostname answered 304", SESSION_FAKES.invalidHostname, 304],
    ["the domain answered 500", DOMAIN, 500],
    ["the domain answered 502", DOMAIN, 502],
    ["the domain answered 503", DOMAIN, 503],
    ["the domain answered 504", DOMAIN, 504],
    // The recorded body does not make a refusal of another status, or of another name's 500.
    [
      "the invalid hostname answered 503 with the recorded body",
      SESSION_FAKES.invalidHostname,
      503,
    ],
    ["the domain answered 500 with the recorded body", DOMAIN, 500],
  ] as const) {
    test(`only the invalid hostname's 500 is taken for a refusal: ${what} and applied a moment later is waited for, removed, and said`, async () => {
      const { fake, printed, io } = world();
      const before = names(fake);
      io.settleMs = 250;
      let landed = false;
      let removes = 0;
      io.transport = async (request) => {
        if (await isAddOf(request, name)) {
          setTimeout(() => {
            put(fake, name);
            landed = true;
          }, 60);
          return what.endsWith("with the recorded body")
            ? json({ Message: "An error has occurred." }, status)
            : new Response(null, { status });
        }
        const sent = await seen(request);
        if (sent.method === "DELETE" && sent.body?.Hostname === name) {
          // Counted only once the add has landed: the session's own remove of the domain never runs here, the add having failed.
          if (landed) removes += 1;
        }
        return fake.handle(request);
      };
      expect(await run(io, `pz-late-${what.replace(/\W+/g, "-")}`)).toBe(1);
      // The add landed before the run ended, so the cleanup waited for it; and it was removed by one request.
      expect(landed).toBe(true);
      expect(removes).toBe(1);
      expect(names(fake)).toEqual(before);
      expect(
        printed.filter(
          (line) =>
            line.includes(`The add of "${name}"`) &&
            line.includes("a remove was sent for it"),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(ALL_CLEAR);
    });
  }

  for (const [what, answer] of [
    [
      "a page that is not JSON",
      () =>
        new Response("<html>Bad gateway</html>", {
          status: 500,
          headers: { "content-type": "text/html" },
        }),
    ],
    ["an empty body", () => new Response(null, { status: 500 })],
    [
      "a JSON body with a code beside the sentence",
      () =>
        json(
          { ErrorKey: "server.error", Message: "An error has occurred." },
          500,
        ),
    ],
    ["a JSON body without a sentence", () => json({ Message: 3 }, 500)],
    ["a JSON list", () => json(["An error has occurred."], 500)],
    [
      "a gateway's own JSON, its key in lower case",
      () => json({ message: "Internal server error" }, 500),
    ],
    [
      "the recorded sentence under a key in lower case",
      () => json({ message: RECORDED_FAILURE_SENTENCE }, 500),
    ],
    [
      "another sentence under Message",
      () => json({ Message: "Bad Gateway" }, 500),
    ],
    ["an empty sentence", () => json({ Message: "" }, 500)],
    // Near misses: the comparison is with the whole sentence, as written.
    [
      "the recorded sentence in capitals",
      () => json({ Message: RECORDED_FAILURE_SENTENCE.toUpperCase() }, 500),
    ],
    [
      "the recorded sentence with more after it",
      () => json({ Message: `${RECORDED_FAILURE_SENTENCE} Try again.` }, 500),
    ],
    [
      "the recorded sentence with more before it",
      () => json({ Message: `Gateway: ${RECORDED_FAILURE_SENTENCE}` }, 500),
    ],
    [
      "the recorded sentence without its full stop",
      () => json({ Message: RECORDED_FAILURE_SENTENCE.slice(0, -1) }, 500),
    ],
    [
      "the recorded sentence with a space after it",
      () => json({ Message: `${RECORDED_FAILURE_SENTENCE} ` }, 500),
    ],
    [
      "another sentence of the same length",
      () =>
        json({ Message: "x".repeat(RECORDED_FAILURE_SENTENCE.length) }, 500),
    ],
    [
      "the recorded body under a status below 500",
      () => json({ Message: RECORDED_FAILURE_SENTENCE }, 300),
    ],
    [
      "the recorded body under 502",
      () => json({ Message: RECORDED_FAILURE_SENTENCE }, 502),
    ],
  ] as const) {
    test(`an answer to the invalid hostname's add that is not the recorded one (${what}) is not taken for a refusal: applied a moment later, it is waited for, removed, and said`, async () => {
      const { fake, printed, io } = world();
      const before = names(fake);
      io.settleMs = 250;
      let landed = false;
      let removes = 0;
      io.transport = async (request) => {
        if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
          setTimeout(() => {
            put(fake, SESSION_FAKES.invalidHostname);
            landed = true;
          }, 60);
          return answer();
        }
        const sent = await seen(request);
        if (
          landed &&
          sent.method === "DELETE" &&
          sent.body?.Hostname === SESSION_FAKES.invalidHostname
        ) {
          removes += 1;
        }
        return fake.handle(request);
      };
      expect(
        await run(io, `pz-not-recorded-${what.replace(/\W+/g, "-")}`),
      ).toBe(1);
      expect(landed).toBe(true);
      expect(removes).toBe(1);
      expect(names(fake)).toEqual(before);
      expect(
        printed.filter(
          (line) =>
            line.includes(`The add of "${SESSION_FAKES.invalidHostname}"`) &&
            line.includes("a remove was sent for it"),
        ).length,
      ).toBe(1);
      expect(printed).not.toContain(ALL_CLEAR);
    });
  }

  test("the invalid hostname applied with its 500, whose remove does nothing: left, and said", async () => {
    const { fake, printed, io } = world();
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, SESSION_FAKES.invalidHostname);
        return recordedFailure();
      }
      const sent = await seen(request);
      if (
        sent.method === "DELETE" &&
        sent.body?.Hostname === SESSION_FAKES.invalidHostname
      ) {
        return new Response(null, { status: 204 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-errored-stays")).toBe(1);
    expect(names(fake)).toContain(SESSION_FAKES.invalidHostname);
    expect(printed).toContain("NOT REMOVED. Remove by hand:");
    expect(
      printed.filter((line) =>
        line.includes(
          `"${SESSION_FAKES.invalidHostname}" could not be removed`,
        ),
      ).length,
    ).toBe(1);
    const capture = JSON.parse(
      readFileSync(join(scratch, "pz-errored-stays", "pullzone.json"), "utf8"),
    ) as Capture;
    expect(capture.complete).toBe(false);
  });

  test("the invalid hostname applied with its 500, its remove refused, and a list that is behind: said", async () => {
    const { fake, printed, io } = world();
    let refused = false;
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, SESSION_FAKES.invalidHostname);
        return recordedFailure();
      }
      const sent = await seen(request);
      if (
        sent.method === "DELETE" &&
        sent.body?.Hostname === SESSION_FAKES.invalidHostname
      ) {
        refused = true;
        return new Response(null, { status: 500 });
      }
      if (refused && isZoneRead(request)) {
        return without(fake, SESSION_FAKES.invalidHostname);
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-errored-stale")).toBe(1);
    expect(names(fake)).toContain(SESSION_FAKES.invalidHostname);
    expect(printed).toContain("NOT REMOVED. Remove by hand:");
    expect(
      printed.filter((line) => stale(line, SESSION_FAKES.invalidHostname, 500))
        .length,
    ).toBe(1);
  });

  test("an add that was never answered and was not applied: nothing is removed, and the run says a later add would not be seen", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = async (request) => {
      if (await isAddOf(request, DOMAIN)) throw new Error("socket closed");
      return fake.handle(request);
    };
    expect(await run(io, "pz-add-lost-not-applied")).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toEqual([]);
    expect(
      printed.filter(
        (line) =>
          line.includes(`The add of "${DOMAIN}" was not answered`) &&
          line.includes("was not on the zone when it was read afterwards") &&
          line.includes(`read pull zone ${ZONE} again`),
      ).length,
    ).toBe(1);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("an add whose reply is lost and that lands a moment later is waited for, and removed", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.settleMs = 250;
    io.transport = async (request) => {
      if (await isAddOf(request, DOMAIN)) {
        const late = again(request);
        setTimeout(() => void fake.handle(late), 60);
        throw new Error("socket closed");
      }
      return fake.handle(request);
    };
    const began = Date.now();
    expect(await run(io, "pz-late-add")).toBe(1);
    // The pause is the one the surroundings give, not the two seconds of a real run.
    expect(Date.now() - began).toBeLessThan(1500);
    expect(names(fake)).toEqual(before);
    expect(fake.log.filter((entry) => entry.method === "DELETE").length).toBe(
      1,
    );
    expect(
      printed.filter((line) => line.includes("a remove was sent for it"))
        .length,
    ).toBe(1);
  });

  test("a remove sent on a guess in a run that is otherwise clean: no all-clear, and the run fails", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        // Answered with an error, and applied all the same.
        put(fake, SESSION_FAKES.invalidHostname);
        return recordedFailure();
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-invalid-500-applied")).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(
      printed.filter((line) => line.startsWith("The session stopped early")),
    ).toEqual([]);
    expect(printed).not.toContain("NOT REMOVED. Remove by hand:");
    expect(printed).toContain("The session cannot vouch for everything:");
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("the sentence the session takes for the API's refusal is the one the recordings hold", () => {
    expect(KEPT_ERROR_MESSAGES).toContain(RECORDED_FAILURE_SENTENCE);
    const fixture = JSON.parse(
      readFileSync(join(import.meta.dir, "fixtures", "pullzone.json"), "utf8"),
    ) as {
      exchanges: Array<{
        label: string;
        response: { status: number; body: unknown };
      }>;
    };
    expect(
      fixture.exchanges.find(
        (exchange) => exchange.label === "hostname/add/invalid",
      )?.response,
    ).toMatchObject({
      status: 500,
      body: { Message: RECORDED_FAILURE_SENTENCE },
    });
  });

  test("the pause is two seconds unless a test says otherwise", () => {
    expect(SETTLE_MS).toBe(2000);
  });

  test("the invalid hostname accepted as it was sent is the session's, and is removed", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    const requests: Seen[] = [];
    io.transport = async (request) => {
      requests.push(await seen(request));
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, SESSION_FAKES.invalidHostname);
        return new Response(null, { status: 204 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-invalid-as-sent")).toBe(0);
    expect(names(fake)).toEqual(before);
    expect(
      requests.filter(
        (request) =>
          request.method === "DELETE" &&
          request.body?.Hostname === SESSION_FAKES.invalidHostname,
      ).length,
    ).toBe(1);
    expect(printed).toContain(ALL_CLEAR);
  });

  test("the invalid hostname accepted with its reply lost is removed all the same", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, SESSION_FAKES.invalidHostname);
        throw new Error("socket closed");
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-invalid-lost-reply")).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a name the cleanup decided to leave is still said when its last read fails", async () => {
    const { fake, printed, io } = world();
    const stored = "cli-conformance-invalid.example.net";
    let reads = 0;
    let removing = false;
    io.transport = async (request) => {
      if (await isAddOf(request, SESSION_FAKES.invalidHostname)) {
        put(fake, stored);
        return new Response(null, { status: 204 });
      }
      if (request.method === "DELETE") {
        removing = true;
        return new Response(null, { status: 500 });
      }
      if (removing && isZoneRead(request) && ++reads === 3) {
        return new Response(null, { status: 500 });
      }
      return fake.handle(request);
    };
    expect(await run(io, "pz-left-and-unreadable")).toBe(1);
    expect(
      printed.filter(
        (line) =>
          line.includes(
            `"${stored}" is on the zone and was not there before`,
          ) && line.includes(`pull zone ${ZONE} could not be read`),
      ).length,
    ).toBe(1);
  });

  test("a certificate granted with 204 is a grant too", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = (request) =>
      pathOf(request) === "/pullzone/loadFreeCertificate"
        ? Promise.resolve(new Response(null, { status: 204 }))
        : fake.handle(request);
    expect(await run(io, "pz-certificate-204")).toBe(1);
    expect(
      printed.filter((line) =>
        line.startsWith(
          "The session stopped early: A certificate was granted for ",
        ),
      ).length,
    ).toBe(1);
    expect(names(fake)).toEqual(before);
  });

  test("with --issue, a certificate granted for the hostname nothing points at stops the run, and the zone ends as it began", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    io.transport = (request) => {
      const url = new URL(request.url);
      return url.pathname === "/pullzone/loadFreeCertificate" &&
        (url.searchParams.get("hostname") ?? "").startsWith(
          "cli-conformance-unpointed-",
        )
        ? Promise.resolve(new Response(null, { status: 200 }))
        : fake.handle(request);
    };
    expect(await run(io, "pz-issue-unpointed-granted", ["--issue"])).toBe(1);
    expect(
      printed.filter(
        (line) =>
          line.startsWith(
            "The session stopped early: A certificate was granted for cli-conformance-unpointed-",
          ) && line.includes("where a refusal was expected"),
      ).length,
    ).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(printed).not.toContain(ALL_CLEAR);
  });

  test("a clean run whose capture cannot be written fails, and does not claim the capture", async () => {
    const { fake, printed, io } = world();
    const before = names(fake);
    const out = join(scratch, "pz-clean-unwritable");
    io.transport = (request) => {
      if (pathOf(request) === "/dnszone") {
        // The directory was writable when the run began; by its end a file is in its place.
        rmSync(out, { recursive: true, force: true });
        writeFileSync(out, "in the way");
      }
      return fake.handle(request);
    };
    expect(
      await main(
        [
          "pullzone",
          "--pull-zone",
          String(ZONE),
          "--domain",
          DOMAIN,
          "--out",
          out,
          "--yes",
        ],
        io,
      ),
    ).toBe(1);
    expect(names(fake)).toEqual(before);
    expect(printed).toContain("The capture could not be written.");
    expect(
      printed.filter((line) => line.includes("exchanges written")),
    ).toEqual([]);
    rmSync(out, { force: true });
  });

  test("a pull zone id past the numbers that are exact is refused", () => {
    expect(() =>
      parseArguments([
        "pullzone",
        "--pull-zone",
        "9007199254740993",
        "--domain",
        DOMAIN,
        "--out",
        join(scratch, "pz-big"),
      ]),
    ).toThrow("--pull-zone needs a pull zone id.");
  });

  test("what counts as a readable zone", () => {
    const response = (body: unknown, status = 200) => ({
      status,
      contentType: "application/json",
      bodyKind: "json" as const,
      body,
    });
    expect(
      zoneHostnames(
        response({
          Id: 7,
          Hostnames: [{ Value: "a.test", ForceSSL: true }, { Value: "B.test" }],
        }),
        7,
      ),
    ).toEqual([
      { name: "a.test", forceSsl: true },
      { name: "B.test", forceSsl: false },
    ]);
    expect(zoneHostnames(response({ Id: 7, Hostnames: [] }), "7")).toEqual([]);
    const unreadable: unknown[] = [
      {},
      null,
      "text",
      { Id: 7 },
      { Id: 7, Hostnames: null },
      { Id: 8, Hostnames: [] },
      { Hostnames: [] },
      { Id: 7, Hostnames: ["a.test"] },
      { Id: 7, Hostnames: [{ Value: "" }] },
      { Id: 7, Hostnames: [{ Value: 3 }] },
      { Id: 7, Hostnames: [{ Value: "a.test" }, {}] },
    ];
    for (const body of unreadable) {
      expect([body, zoneHostnames(response(body), 7)]).toEqual([
        body,
        undefined,
      ]);
    }
    for (const status of [404, 500, 301, 199]) {
      expect(
        zoneHostnames(response({ Id: 7, Hostnames: [] }, status), 7),
      ).toBeUndefined();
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
