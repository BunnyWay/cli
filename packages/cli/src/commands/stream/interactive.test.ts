import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoLibraryModel } from "./api.ts";
import {
  resolveLibraryInteractive,
  writeStreamManifest,
} from "./interactive.ts";
import { type FakeCore, terminal } from "./test-layer.ts";

const LIBRARIES: VideoLibraryModel[] = [
  { Id: 1, Name: "Alpha", VideoCount: 3 },
  { Id: 2, Name: "marketing", VideoCount: 0 },
];

function fakeCoreClient(calls: string[]): FakeCore {
  return {
    GET: async (path: string, options?: any) => {
      calls.push(path);
      if (path === "/videolibrary/{id}") {
        return {
          data: LIBRARIES.find((lib) => lib.Id === options?.params?.path?.id),
        };
      }
      const search = (options?.params?.query?.search ?? "") as string;
      return {
        data: {
          Items: LIBRARIES.filter((lib) =>
            (lib.Name ?? "").toLowerCase().includes(search.toLowerCase()),
          ),
          HasMoreItems: false,
        },
      };
    },
  } as unknown as FakeCore;
}

let dir = "";
let cwd = "";

beforeEach(async () => {
  cwd = process.cwd();
  dir = await mkdtemp(join(tmpdir(), "bunny-stream-link-"));
  process.chdir(dir);
});

afterEach(async () => {
  process.chdir(cwd);
  await rm(dir, { recursive: true, force: true });
});

// Unattended, only the manifest can stand in for an explicit reference.
test("a linked library resolves without a reference, even unattended", async () => {
  writeStreamManifest(LIBRARIES[0] as VideoLibraryModel);
  const lib = await terminal({ core: fakeCoreClient([]) }).run(
    resolveLibraryInteractive(undefined),
  );
  expect(lib.Id).toBe(1);
});

test("an explicit reference wins over the linked library", async () => {
  writeStreamManifest(LIBRARIES[0] as VideoLibraryModel);
  const lib = await terminal({ core: fakeCoreClient([]) }).run(
    resolveLibraryInteractive("marketing"),
  );
  expect(lib.Id).toBe(2);
});

test("ignoreManifest skips the linked library so linking can re-pick", async () => {
  writeStreamManifest(LIBRARIES[0] as VideoLibraryModel);
  const calls: string[] = [];

  await expect(
    terminal({ core: fakeCoreClient(calls) }).run(
      resolveLibraryInteractive(undefined, {
        ignoreManifest: true,
      }),
    ),
  ).rejects.toThrow("A library is required.");
  expect(calls).toEqual([]);
});

// --force must not let a destructive command delete a library nobody named.
test("force refuses to pick a library even in a terminal", async () => {
  const calls: string[] = [];
  const client = {
    GET: async (path: string) => {
      calls.push(path);
      return { data: { Items: [], HasMoreItems: false } };
    },
  } as unknown as FakeCore;

  await expect(
    terminal({ interactive: true, core: client }).run(
      resolveLibraryInteractive(undefined, { force: true }),
    ),
  ).rejects.toThrow("A library is required.");
  expect(calls).toEqual([]);
});

test("a picked library is offered as the directory's link", async () => {
  const term = terminal({
    interactive: true,
    answers: [2, true],
    core: fakeCoreClient([]),
  });
  const lib = await term.run(
    resolveLibraryInteractive(undefined, {
      offerLink: true,
    }),
  );
  expect(lib.Id).toBe(2);
  expect(term.prompt.asked().map((asked) => asked.operation)).toEqual([
    "select",
    "offer",
  ]);
  expect(term.output.stderr()).toEqual([
    "success: Linked this directory to video library marketing.",
  ]);
});
