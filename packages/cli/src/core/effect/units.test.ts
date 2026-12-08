import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileNotFound } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import { profileNotFound } from "@/config/index.ts";
import { ApiError, UserError } from "@/core/errors.ts";
import { sharedErrors } from "./api-failures.ts";
import { browserCommand, browserLaunch } from "./browser.ts";
import { toThrown } from "./define-effect-command.ts";
import { traceLine } from "./http.ts";
import { liveBrowser, liveInteractivity } from "./live.ts";

describe("browserCommand", () => {
  test("is an argument array per platform, the URL passed whole", () => {
    const url = "https://example.test/a?b=c&d=$(id)";
    expect(browserCommand("darwin", url)).toEqual(["open", url]);
    expect(browserCommand("linux", url)).toEqual(["xdg-open", url]);
    expect(browserCommand("win32", url)).toEqual([
      "rundll32",
      "url.dll,FileProtocolHandler",
      url,
    ]);
  });

  test("is nothing on a platform with no opener", () => {
    expect(browserCommand("freebsd", "https://example.test")).toBeUndefined();
  });

  test.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ms-settings:",
    "example.test",
    " https://example.test",
  ])("is nothing for %s, which is not an http or https URL", (url) => {
    expect(browserCommand("darwin", url)).toBeUndefined();
    expect(browserCommand("win32", url)).toBeUndefined();
  });

  test("takes http and https in any case", () => {
    expect(browserCommand("linux", "HTTP://example.test")).toEqual([
      "xdg-open",
      "HTTP://example.test",
    ]);
  });
});

describe("browserLaunch", () => {
  test("gives the opener the caller's environment without the CLI's credentials", () => {
    expect(
      browserLaunch("darwin", "https://example.test", {
        BUNNYNET_API_KEY: "k",
        BUNNYNET_API_URL: "u",
        BUNNY_API_KEY: "k2",
        DISPLAY: ":0",
      }),
    ).toEqual({
      command: ["open", "https://example.test"],
      env: { DISPLAY: ":0" },
    });
  });

  test("is nothing when there is nothing to start", () => {
    expect(browserLaunch("darwin", "file:///etc/passwd", {})).toBeUndefined();
  });
});

describe("liveBrowser", () => {
  // Not on Windows, where the opener is not found on the path and the real one would start.
  test.skipIf(process.platform === "win32")(
    "starts the opener without the CLI's credentials in its environment",
    async () => {
      const directory = realpathSync(
        mkdtempSync(join(tmpdir(), "bunny-opener-")),
      );
      const seen = join(directory, "seen");
      // A stand-in for the system's opener, first on the path: it records the names in its environment and the URL.
      for (const opener of ["open", "xdg-open"]) {
        const path = join(directory, opener);
        writeFileSync(
          path,
          `#!/bin/sh\n{ echo "url $1"; /usr/bin/env | /usr/bin/sed 's/=.*//'; } > "${seen}.tmp" && /bin/mv "${seen}.tmp" "${seen}"\n`,
        );
        chmodSync(path, 0o755);
      }
      const names = ["PATH", "BUNNYNET_API_KEY", "BUNNY_API_KEY"] as const;
      const saved = names.map((name) => process.env[name]);
      process.env.PATH = `${directory}:${process.env.PATH ?? ""}`;
      process.env.BUNNYNET_API_KEY = "canary-api-key";
      process.env.BUNNY_API_KEY = "canary-api-key";
      try {
        // A loopback address nothing listens on: if this test ever fails by starting the real opener, it opens nothing.
        await Effect.runPromise(liveBrowser.open("http://127.0.0.1:9/page"));
        for (let waited = 0; !existsSync(seen) && waited < 5000; waited += 10) {
          await Bun.sleep(10);
        }
      } finally {
        names.forEach((name, index) => {
          const value = saved[index];
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        });
      }
      const lines = existsSync(seen)
        ? readFileSync(seen, "utf8").split("\n")
        : [];
      rmSync(directory, { recursive: true, force: true });
      expect(lines[0]).toBe("url http://127.0.0.1:9/page");
      expect(lines.includes("PATH")).toBe(true);
      expect(lines.filter((name) => /BUNNY/i.test(name))).toEqual([]);
    },
  );
});

describe("traceLine", () => {
  test.each([
    [
      { kind: "request", method: "GET", url: "https://api.test/x" },
      "→ GET https://api.test/x",
    ],
    [{ kind: "request-body", body: { a: 1 } }, '→ Body: {\n  "a": 1\n}'],
    [
      {
        kind: "request-body-skipped",
        contentType: "application/octet-stream",
        bytes: 12,
      },
      "→ Body (application/octet-stream): 12 bytes, not logged",
    ],
    [
      { kind: "request-body-skipped", contentType: "", bytes: undefined },
      "→ Body (no content-type): not logged",
    ],
    [
      { kind: "response", status: 204, statusText: "No Content" },
      "← 204 No Content",
    ],
    [{ kind: "response-body", body: [1] }, "← Body: [\n  1\n]"],
    [
      { kind: "response-text", contentType: "", preview: "" },
      "← Body (no content-type): ",
    ],
    [
      { kind: "response-text", contentType: "text/html", preview: "<html>" },
      "← Body (text/html): <html>",
    ],
    [
      { kind: "response-body-skipped", contentType: "image/png" },
      "← Body (image/png): not logged",
    ],
    [{ kind: "body-not-shown", side: "request" }, "→ Body: not shown"],
    [{ kind: "body-not-shown", side: "response" }, "← Body: not shown"],
  ] as const)("%j", (event, line) => {
    expect(traceLine(event)).toBe(line);
  });
});

describe("toThrown", () => {
  test("without a status it is a UserError with its hint", () => {
    const thrown = toThrown({ message: "No.", hint: "Try this." });
    expect(thrown).toBeInstanceOf(UserError);
    expect(thrown).not.toBeInstanceOf(ApiError);
    expect([thrown.message, (thrown as UserError).hint]).toEqual([
      "No.",
      "Try this.",
    ]);
  });

  test("with a status it is an ApiError carrying status, field, validation errors and hint", () => {
    const thrown = toThrown({
      message: "Refused.",
      hint: "Rename it.",
      status: 400,
      field: "Name",
      validationErrors: [{ field: "name", message: "taken" }],
    });
    expect(thrown).toBeInstanceOf(ApiError);
    const api = thrown as ApiError;
    expect([
      api.message,
      api.status,
      api.field,
      api.validationErrors,
      api.hint,
    ]).toEqual([
      "Refused.",
      400,
      "Name",
      [{ field: "name", message: "taken" }],
      "Rename it.",
    ]);
  });

  test("marked unexpected it is a plain error, which the CLI prints as an unexpected one and exits 2 on", () => {
    const thrown = toThrown({ message: "Unreachable.", unexpected: true });
    expect(thrown).not.toBeInstanceOf(UserError);
    expect(thrown.message).toBe("Unreachable.");
  });
});

describe("sharedErrors", () => {
  test("has an entry for each shared failure and for nothing else", () => {
    expect(Object.keys(sharedErrors).sort()).toEqual([
      "ApiDrift",
      "ApiGarbled",
      "ApiInputRejected",
      "ApiRejected",
      "ApiUnreachable",
      "LegacyFailure",
      "NotLoggedIn",
      "ProfileNotFound",
    ]);
  });

  test("an unknown profile reads as it does on the old stack, word for word", () => {
    const thrown = profileNotFound("staging");
    expect(sharedErrors.ProfileNotFound).toBeFunction();
    const entry = sharedErrors.ProfileNotFound;
    if (typeof entry !== "function") return;
    expect(entry(new ProfileNotFound({ profile: "staging" }))).toEqual({
      message: thrown.message,
      hint: thrown.hint,
    });
  });
});

describe("liveInteractivity", () => {
  const withTerminals = async <A>(
    stdin: boolean,
    stdout: boolean,
    body: () => Promise<A>,
  ): Promise<A> => {
    const saved = [
      Object.getOwnPropertyDescriptor(process.stdin, "isTTY"),
      Object.getOwnPropertyDescriptor(process.stdout, "isTTY"),
    ] as const;
    Object.defineProperty(process.stdin, "isTTY", {
      value: stdin,
      configurable: true,
    });
    Object.defineProperty(process.stdout, "isTTY", {
      value: stdout,
      configurable: true,
    });
    try {
      return await body();
    } finally {
      for (const [stream, descriptor] of [
        [process.stdin, saved[0]],
        [process.stdout, saved[1]],
      ] as const) {
        if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
        else Reflect.deleteProperty(stream, "isTTY");
      }
    }
  };

  const answers = (output: "text" | "json") =>
    Effect.runPromise(
      Effect.all([
        liveInteractivity.canPrompt(output),
        liveInteractivity.stdoutIsTerminal(output),
        liveInteractivity.stdinIsTerminal(),
      ]),
    );

  // stdin, stdout, output, then: can prompt, stdout is a terminal, stdin is a terminal.
  test.each([
    [true, true, "text", [true, true, true]],
    [true, true, "json", [false, false, true]],
    [false, true, "text", [false, true, false]],
    [true, false, "text", [false, false, true]],
    [false, false, "text", [false, false, false]],
  ] as const)("stdin %p, stdout %p, %s", async (stdin, stdout, output, expected) => {
    expect(await withTerminals(stdin, stdout, () => answers(output))).toEqual([
      ...expected,
    ]);
  });
});
