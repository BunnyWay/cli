import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectConfig } from "@bunny.net/effect-kit";
import { runEffect } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { edgeLayer, hostLayer } from "@/core/effect/layer.ts";

// `ProjectConfig` knows no section of the file. A reader that has never heard of scripts takes it from the edge's own layer and reads another section: the service is the kit's, not a family's.
const previous = process.cwd();
const made: string[] = [];
afterEach(() => {
  process.chdir(previous);
  for (const directory of made.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const siteName = Effect.gen(function* () {
  const config = yield* ProjectConfig;
  const found = yield* config.read();
  return Option.map(found, ({ text }) => {
    const parsed: { sites?: { name?: string } } = JSON.parse(text);
    return parsed.sites?.name;
  });
});

test("a second reader, of another section, uses the service as the edge provides it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bunny-reuse-")));
  made.push(root);
  mkdirSync(join(root, "web"));
  writeFileSync(
    join(root, "bunny.jsonc"),
    '{ "sites": { "name": "docs" }, "scripts": 5 }',
  );
  process.chdir(join(root, "web"));

  // A `scripts` section that no scripts command would accept is nothing to this reader.
  expect(await runEffect(siteName.pipe(Effect.provide(hostLayer)))).toEqual(
    Option.some("docs"),
  );
});

test("a reader of another section, through edgeLayer with projectConfig, reads a file of another name below a bunny.jsonc; the unbound control reads the bunny.jsonc", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bunny-reuse-")));
  made.push(root);
  mkdirSync(join(root, "web"));
  writeFileSync(join(root, "bunny.jsonc"), '{ "sites": { "name": "docs" } }');
  writeFileSync(
    join(root, "web", "sites.jsonc"),
    '{ "sites": { "name": "staging" } }',
  );
  process.chdir(join(root, "web"));
  const args = {
    profile: "default",
    verbose: false,
    output: "text" as const,
  };
  expect(
    await runEffect(
      siteName.pipe(
        Effect.provide(
          edgeLayer(args, {
            projectConfig: Option.some(join(root, "web", "sites.jsonc")),
          }),
        ),
      ),
    ),
  ).toEqual(Option.some("staging"));
  expect(
    await runEffect(siteName.pipe(Effect.provide(edgeLayer(args)))),
  ).toEqual(Option.some("docs"));
});
