import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real CLI, run in a temporary project against a fake API on 127.0.0.1.
// A command that must stop before the API leaves `requests` empty.

const CLI = join(import.meta.dir, "../../index.ts");
const TIMEOUT = 20_000;

interface Request {
  method: string;
  path: string;
  body: unknown;
}

let server: ReturnType<typeof Bun.serve>;
let requests: Request[] = [];
/** Answers by `METHOD /path`; any other request gets `{}`. */
let answers: Record<string, unknown> = {};
let home: string;
let dir: string;

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const text = await req.text();
      const path = new URL(req.url).pathname;
      requests.push({
        method: req.method,
        path,
        body: text ? JSON.parse(text) : undefined,
      });
      return Response.json(answers[`${req.method} ${path}`] ?? {});
    },
  });
  home = mkdtempSync(join(tmpdir(), "bunny-scripts-home-"));
});

afterAll(() => {
  server.stop(true);
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  requests = [];
  answers = {};
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bunny-scripts-e2e-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string): void {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
}

function writeConfig(scripts: unknown, path = "bunny.jsonc"): void {
  write(path, JSON.stringify({ version: "2026-05-11", scripts }, null, 2));
}

function writeLink(id: number): void {
  write(".bunny/script.json", JSON.stringify({ id }));
}

async function run(args: string[], cwd = dir) {
  const proc = Bun.spawn(["bun", CLI, ...args], {
    cwd,
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: home,
      BUNNYNET_API_KEY: "test-key",
      BUNNYNET_API_URL: server.url.origin,
      BUNNY_API_KEY: "",
      NO_COLOR: "1",
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("bunny scripts deploy", () => {
  test(
    "uploads scripts.main to scripts.id of the nearest bunny.jsonc",
    async () => {
      writeConfig({ id: 12345, main: "dist/index.js" });
      write("dist/index.js", "export default {};\n");
      mkdirSync(join(dir, "src"));

      const { code, stdout } = await run(
        ["scripts", "deploy", "--skip-publish", "-o", "json"],
        join(dir, "src"),
      );

      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toEqual({
        id: 12345,
        file: "../dist/index.js",
        published: false,
      });
      expect(requests).toEqual([
        {
          method: "POST",
          path: "/compute/script/12345/code",
          body: { Code: "export default {};\n" },
        },
      ]);
    },
    TIMEOUT,
  );

  test(
    "--config reads that file, and not the link",
    async () => {
      writeConfig({ id: 222, main: "out.js" }, "deploy/staging.jsonc");
      write("deploy/out.js", "// staging\n");
      writeLink(777);

      const { code, stdout } = await run([
        "scripts",
        "deploy",
        "-c",
        "deploy/staging.jsonc",
        "--skip-publish",
        "-o",
        "json",
      ]);

      expect(code).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        id: 222,
        file: "deploy/out.js",
      });
      expect(requests.map((r) => r.path)).toEqual(["/compute/script/222/code"]);
    },
    TIMEOUT,
  );

  test(
    "a missing scripts.main stops before the API",
    async () => {
      writeConfig({ id: 12345, main: "dist/index.js" });

      const { code, stderr } = await run(["scripts", "deploy"]);

      expect(code).toBe(1);
      expect(stderr).toContain(
        "scripts.main in bunny.jsonc names dist/index.js, which does not exist.",
      );
      expect(requests).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "the help names the optional file and --config",
    async () => {
      const { code, stdout } = await run(["scripts", "deploy", "--help"]);

      expect(code).toBe(0);
      expect(stdout).toContain("deploy [file] [id]");
      expect(stdout).toContain("-c, --config");
    },
    TIMEOUT,
  );
});

describe("bunny scripts env pull", () => {
  test(
    "a typed id reads no bunny.jsonc, even a broken one",
    async () => {
      write("bunny.jsonc", "{ not json");
      answers["GET /compute/script/12345"] = {
        Id: 12345,
        Name: "my-script",
        EdgeScriptVariables: [{ Name: "GREETING", DefaultValue: "hello" }],
      };

      const { code, stderr } = await run([
        "scripts",
        "env",
        "pull",
        "12345",
        "--no-link",
      ]);

      expect(stderr).not.toContain("not valid JSONC");
      expect(code).toBe(0);
      expect(readFileSync(join(dir, ".bunny/.env"), "utf-8")).toBe(
        "GREETING=hello\n",
      );
    },
    TIMEOUT,
  );
});

describe("refusals", () => {
  test(
    "scripts.id beside a link stops the command before the API",
    async () => {
      writeConfig({ id: 12345 });
      writeLink(777);

      const { code, stderr } = await run(["scripts", "show"]);

      expect(code).toBe(1);
      expect(stderr).toContain(
        "bunny.jsonc names script 12345 (scripts.id) and .bunny/script.json links script 777; using both is not supported yet.",
      );
      expect(stderr).toContain(
        "Remove one: delete .bunny/script.json, or remove scripts.id from bunny.jsonc.",
      );
      expect(requests).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "link refuses beside a bunny.jsonc that names a script",
    async () => {
      writeConfig({ id: 12345 });

      const { code, stderr } = await run(["scripts", "link"]);

      expect(code).toBe(1);
      expect(stderr).toContain(
        "bunny.jsonc names script 12345 (scripts.id); linking this directory as well is not supported yet.",
      );
      expect(requests).toEqual([]);
    },
    TIMEOUT,
  );

  test(
    "an invalid scripts block names each issue",
    async () => {
      writeConfig({ id: "12345" });

      const { code, stderr } = await run(["scripts", "show"]);

      expect(code).toBe(1);
      expect(stderr).toContain("Invalid `scripts` block in bunny.jsonc.");
      expect(stderr).toContain("scripts.id: ");
      expect(requests).toEqual([]);
    },
    TIMEOUT,
  );
});
