import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type { DeployRecord } from "./constants.ts";
import {
  deployWords,
  looksLikeSpa,
  resolveDeployDir,
  resolveDeployTarget,
  resolveNotFoundMode,
} from "./deploy.ts";
import type { DeployIdentity } from "./deploy-id.ts";

const ROOT = "/project/root";

test("a CLI dir is cwd-relative; config and detected dirs resolve against the project root", () => {
  expect(resolveDeployDir("out", "dist", undefined, ROOT)).toBe(resolve("out"));
  expect(resolveDeployDir(undefined, "dist", "public", ROOT)).toBe(
    `${ROOT}/dist`,
  );
  expect(resolveDeployDir(undefined, undefined, "public", ROOT)).toBe(
    `${ROOT}/public`,
  );
  expect(resolveDeployDir(undefined, undefined, undefined, ROOT)).toBe(ROOT);
});

const deploy = (
  id: string,
  contentHash: string,
  source: DeployRecord["source"] = "content",
): DeployRecord => ({
  id,
  createdAt: "2026-08-27T00:00:00.000Z",
  source,
  contentHash,
  files: 1,
  bytes: 10,
});

const identity = (
  id: string,
  contentHash: string,
  source: DeployIdentity["source"] = "content",
): DeployIdentity => ({ id, source, contentHash });

test("matching content skips the upload, aliasing onto the existing deploy's id", () => {
  const deploys = [deploy("aaaa1111", "hash1")];

  expect(
    resolveDeployTarget({
      deploys,
      identity: identity("aaaa1111", "hash1"),
      force: false,
    }),
  ).toEqual({ deployId: "aaaa1111", skipUpload: true });

  // A different git sha over identical bytes reuses the earlier deploy rather than duplicating it.
  expect(
    resolveDeployTarget({
      deploys,
      identity: identity("bbbb2222", "hash1", "git"),
      force: false,
    }),
  ).toEqual({ deployId: "aaaa1111", skipUpload: true });
});

// A catalog release must keep its own ID even when the bytes match another deploy.
test("a custom id is used exactly as given and never aliases onto another deploy", () => {
  expect(
    resolveDeployTarget({
      deploys: [deploy("r41", "hash1")],
      identity: identity("r42", "hash1", "custom"),
      customId: "r42",
      force: false,
    }),
  ).toEqual({ deployId: "r42", skipUpload: false });

  // Same id, same content: a no-op redeploy.
  expect(
    resolveDeployTarget({
      deploys: [deploy("Release-42", "hash1", "custom")],
      identity: identity("Release-42", "hash1", "custom"),
      customId: "Release-42",
      force: false,
    }),
  ).toEqual({ deployId: "Release-42", skipUpload: true });
});

// The handler resolves a content conflict by asking (--force answers yes), so it is reported regardless of force.
test("reusing a custom id for different content conflicts instead of overwriting", () => {
  const existing = deploy("r42", "hash1", "custom");
  for (const force of [false, true]) {
    const target = resolveDeployTarget({
      deploys: [existing],
      identity: identity("r42", "hash2", "custom"),
      customId: "r42",
      force,
    });
    expect(target.conflict).toEqual({ record: existing, reason: "content" });
  }
});

// Two deploys whose storage paths differ only by case are indistinguishable to anything that folds case,
// so this one conflict stands even under --force.
test("an id differing only in case is refused, with or without --force", () => {
  const existing = deploy("Release-42", "hash1", "custom");
  const args = {
    deploys: [existing],
    identity: identity("release-42", "hash2", "custom"),
    customId: "release-42",
  };
  const conflict = { record: existing, reason: "case" } as const;

  expect(resolveDeployTarget({ ...args, force: false }).conflict).toEqual(
    conflict,
  );
  expect(resolveDeployTarget({ ...args, force: true }).conflict).toEqual(
    conflict,
  );
});

// Replacing the deploy production serves (or the rollback target) rewrites the prefix being served, so it is never forceable, custom ID or not.
test("replacing the live or rollback deploy's content is refused, even with --force", () => {
  const live = deploy("r42", "hash1", "custom");
  const args = {
    deploys: [live],
    identity: identity("r42", "hash2", "custom"),
    customId: "r42",
    force: true,
  };
  expect(resolveDeployTarget({ ...args, current: "r42" }).conflict).toEqual({
    record: live,
    reason: "live",
  });
  expect(resolveDeployTarget({ ...args, previous: "r42" }).conflict).toEqual({
    record: live,
    reason: "rollback",
  });

  // Same git sha over different bytes lands on the same ID without --deploy-id.
  const gitLive = deploy("aaaa1111", "hash1", "git");
  expect(
    resolveDeployTarget({
      deploys: [gitLive],
      identity: identity("aaaa1111", "hash2", "git"),
      force: false,
      current: "aaaa1111",
    }).conflict,
  ).toEqual({ record: gitLive, reason: "live" });
});

// --force's "redeploy unchanged content" path: every write is byte-identical, so in-place is safe.
test("a forced same-content redeploy of the live deploy is allowed", () => {
  expect(
    resolveDeployTarget({
      deploys: [deploy("r42", "hash1", "custom")],
      identity: identity("r42", "hash1", "custom"),
      customId: "r42",
      force: true,
      current: "r42",
    }),
  ).toEqual({ deployId: "r42", skipUpload: false });
});

test("not-found mode: sites.spa wins, detection needs a root index.html, 404.html is the fallback", () => {
  expect(resolveNotFoundMode(["index.html"], { configured: true })).toBe("spa");
  expect(() =>
    resolveNotFoundMode(["docs/index.html"], { configured: true }),
  ).toThrow(/no index.html/);
  expect(resolveNotFoundMode(["index.html"], { detected: true })).toBe("spa");
  expect(
    resolveNotFoundMode(["index.html", "404.html"], { detected: true }),
  ).toBe("404");
  expect(resolveNotFoundMode(["index.html", "404.html"], {})).toBe("404");
  expect(looksLikeSpa(["index.html", "assets/app.js"])).toBe(true);
  expect(looksLikeSpa(["index.html", "about/index.html", "app.js"])).toBe(
    false,
  );
});

test("deployWords gives a bare --build an empty value and keeps --env values whole", () => {
  expect(deployWords(["--build"])).toEqual({ words: ["--build="], env: [] });
  expect(deployWords(["--build", "--env", "A=1,2", "./dist"])).toEqual({
    words: ["--build=", "./dist"],
    env: ["A=1,2"],
  });
  expect(deployWords(["--build", "npm run build", "--env=B=x"])).toEqual({
    words: ["--build", "npm run build"],
    env: ["B=x"],
  });
});
