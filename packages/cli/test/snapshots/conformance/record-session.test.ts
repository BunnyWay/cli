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
import { keyProblem, runSession, SESSION_FAKES } from "./sessions.ts";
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
    ["no session", ["--out", "/x"], "Name one session: script or pullzone."],
    [
      "an unknown session",
      ["dns", "--out", "/x"],
      "Name one session: script or pullzone.",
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
