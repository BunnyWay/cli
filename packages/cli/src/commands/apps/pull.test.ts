import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { useTempDir } from "@/test-utils/temp-dir.ts";
import type { BunnyAppConfig } from "./config.ts";
import { keepLocalIntent } from "./pull.ts";

const tempDir = useTempDir("bunny-pull-");

const remote = (): BunnyAppConfig => ({
  version: "2026-05-11",
  app: { name: "demo", containers: { api: { image: "nginx:1.27" } } },
});

test("a pull carries the local scripts section across, as it carries sites", () => {
  const path = join(tempDir(), "bunny.jsonc");
  const scripts = { main: "dist/index.js", id: 1001, notAKey: [1, 2] };
  writeFileSync(
    path,
    JSON.stringify({
      version: "2026-05-11",
      app: { name: "demo", containers: { api: { image: "nginx:1.27" } } },
      sites: { dir: "dist" },
      scripts,
    }),
  );

  const kept = keepLocalIntent(remote(), path);

  expect(kept.scripts).toEqual(scripts);
  expect(kept.sites).toEqual({ dir: "dist" });
});

test("a pull adds no scripts section where the local file has none", () => {
  const path = join(tempDir(), "bunny.jsonc");
  writeFileSync(path, JSON.stringify({ version: "2026-05-11" }));

  expect("scripts" in keepLocalIntent(remote(), path)).toBe(false);
});
