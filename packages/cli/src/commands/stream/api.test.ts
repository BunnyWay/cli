import { expect, test } from "bun:test";
import {
  fetchLibraries,
  resolveLibrary,
  toSafeVideoLibrary,
  type VideoLibraryModel,
} from "./api.ts";
import { type FakeCore, terminal } from "./test-layer.ts";

interface Call {
  method: string;
  path: string;
  params?: Record<string, unknown>;
}

/**
 * Path-branching fake core client (same shape as sites/api.test.ts): only the
 * /videolibrary endpoints the stream commands touch are implemented.
 *
 * GET /videolibrary is modelled on the spec: the { Items, ... } envelope only
 * appears when `page` is greater than 0; without it the endpoint answers with
 * a plain array, which is what made an omitted `page` silently match nothing.
 */
function fakeCoreClient(opts: {
  calls: Call[];
  libraries?: VideoLibraryModel[];
  /** Split the listing across pages so HasMoreItems paging is exercised. */
  pageSize?: number;
}): FakeCore {
  const libraries = opts.libraries ?? [];
  return {
    GET: async (
      path: string,
      options?: {
        params?: {
          path?: { id?: number };
          query?: { page?: number; perPage?: number; search?: string };
        };
      },
    ) => {
      opts.calls.push({ method: "GET", path, params: options?.params });
      if (path === "/videolibrary/{id}") {
        return {
          data: libraries.find((lib) => lib.Id === options?.params?.path?.id),
        };
      }
      if (path === "/videolibrary") {
        const search = options?.params?.query?.search;
        const matched = search
          ? libraries.filter((lib) =>
              (lib.Name ?? "").toLowerCase().includes(search.toLowerCase()),
            )
          : libraries;
        const page = options?.params?.query?.page ?? 0;
        // page 0 (or omitted) → plain array, no pagination envelope.
        if (page < 1) return { data: matched };
        const pageSize = opts.pageSize ?? Math.max(matched.length, 1);
        const start = (page - 1) * pageSize;
        return {
          data: {
            Items: matched.slice(start, start + pageSize),
            CurrentPage: page,
            TotalItems: matched.length,
            HasMoreItems: start + pageSize < matched.length,
          },
        };
      }
      throw new Error(`unexpected GET ${path}`);
    },
  } as unknown as FakeCore;
}

const LIBRARIES: VideoLibraryModel[] = [
  { Id: 2, Name: "zebra", VideoCount: 1 },
  { Id: 1, Name: "Alpha", VideoCount: 3 },
  { Id: 3, Name: "marketing", VideoCount: 0 },
];

test("fetchLibraries pages through the listing and sorts by name", async () => {
  const calls: Call[] = [];
  const client = fakeCoreClient({
    calls,
    libraries: LIBRARIES,
    pageSize: 2, // force a second page
  });

  const libraries = await terminal({ core: client }).run(fetchLibraries);

  expect(libraries.map((lib) => lib.Name)).toEqual([
    "Alpha",
    "marketing",
    "zebra",
  ]);
  const pages = calls
    .filter((c) => c.path === "/videolibrary")
    .map((c) => (c.params as { query: { page: number } }).query.page);
  expect(pages).toEqual([1, 2]);
});

test("resolveLibrary takes numeric input as an ID and matches names case-insensitively", async () => {
  const calls: Call[] = [];
  const client = fakeCoreClient({ calls, libraries: LIBRARIES });

  expect((await terminal({ core: client }).run(resolveLibrary("3"))).Name).toBe(
    "marketing",
  );
  expect(calls.map((c) => c.path)).toEqual(["/videolibrary/{id}"]);
  calls.length = 0;

  const lib = await terminal({ core: client }).run(resolveLibrary("ALPHA"));

  expect(lib.Id).toBe(1);
  expect(calls.map((c) => c.path)).toEqual([
    "/videolibrary",
    "/videolibrary/{id}",
  ]);
  const search = calls[0]?.params as {
    query: { search: string; page: number };
  };
  expect(search.query.search).toBe("ALPHA");
  // Without page >= 1 the endpoint answers with a plain array and every name lookup misses.
  expect(search.query.page).toBeGreaterThanOrEqual(1);
});

// The server-side search is a substring match, so a partial hit is not the requested library.
test("resolveLibrary rejects a partial name match", async () => {
  const client = fakeCoreClient({ calls: [], libraries: LIBRARIES });
  await expect(
    terminal({ core: client }).run(resolveLibrary("market")),
  ).rejects.toThrow('No video library found for "market".');
});

// The deprecated ApiAccessKey carries the same value as ApiKey.
test("toSafeVideoLibrary drops every API key, including the deprecated ApiAccessKey", () => {
  const safe = toSafeVideoLibrary({
    Id: 1,
    Name: "my-library",
    ApiKey: "rw-secret",
    ReadOnlyApiKey: "ro-secret",
    ApiAccessKey: "rw-secret",
  } as VideoLibraryModel);
  expect(safe).toEqual({ Id: 1, Name: "my-library" } as VideoLibraryModel);
});
