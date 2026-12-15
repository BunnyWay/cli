import type { components } from "@bunny.net/openapi-client/generated/core.d.ts";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import { refuse } from "./effect.ts";

export type VideoLibraryModel = components["schemas"]["VideoLibraryModel"];
export type VideoLibraryCreateModel =
  components["schemas"]["VideoLibraryCreateModel"];
export type VideoLibraryUpdateModel =
  components["schemas"]["VideoLibraryUpdateModel"];

export type SafeVideoLibrary = Omit<
  VideoLibraryModel,
  "ApiKey" | "ReadOnlyApiKey" | "ApiAccessKey"
>;

// Strip the read-write/read-only library keys so list/show/create JSON never
// leaks credentials; use `stream library credentials` to retrieve those on purpose.
// ApiAccessKey is deprecated but carries the same value as ApiKey, so leaving it
// in would leak the write-capable key right back out.
export function toSafeVideoLibrary(
  library: VideoLibraryModel,
): SafeVideoLibrary {
  const { ApiKey: _k, ReadOnlyApiKey: _r, ApiAccessKey: _a, ...safe } = library;
  return safe;
}

/** A library as the Effect client decodes it, with its dates read back as the API's ISO strings. */
export const toLibraryModel = (value: unknown): VideoLibraryModel => {
  const library = { ...(value as Record<string, unknown>) };
  for (const key of ["DateCreated", "DateModified"]) {
    if (library[key] instanceof Date)
      library[key] = (library[key] as Date).toISOString();
  }
  return library as VideoLibraryModel;
};

interface LibraryPage {
  readonly Items?: ReadonlyArray<unknown> | null;
  readonly HasMoreItems?: boolean;
}

/** Every Stream video library on the account, paginated and sorted by name. */
export const fetchLibraries = Effect.gen(function* () {
  const libraries: VideoLibraryModel[] = [];
  for (let page = 1; ; page++) {
    const data = (yield* call("stream.libraries", {
      query: { page, perPage: 1000 },
    })) as LibraryPage;
    libraries.push(...(data?.Items ?? []).map(toLibraryModel));
    if (!data?.HasMoreItems) break;
  }
  return libraries.sort((a, b) => (a.Name ?? "").localeCompare(b.Name ?? ""));
});

/** One video library by ID, its keys included. */
export const fetchLibrary = (id: number) =>
  Effect.map(call("stream.libraries.get", { path: { id } }), toLibraryModel);

/** A numeric reference is a library ID; anything else is matched against the account's libraries by name. */
export const resolveLibrary = (nameOrId: string) =>
  Effect.gen(function* () {
    const ref = nameOrId.trim();
    if (!ref) return yield* refuse("A library name or ID is required.");
    if (/^\d+$/.test(ref)) return yield* fetchLibrary(Number(ref));

    // page must be >= 1: at page 0 the endpoint answers a plain array instead of the { Items, ... } envelope.
    const data = (yield* call("stream.libraries", {
      query: { page: 1, search: ref, perPage: 1000 },
    })) as LibraryPage;
    const match = (data?.Items ?? [])
      .map(toLibraryModel)
      .find((lib) => (lib.Name ?? "").toLowerCase() === ref.toLowerCase());
    if (!match?.Id) {
      return yield* refuse(
        `No video library found for "${nameOrId}".`,
        'Run "bunny stream libraries list" to see your libraries.',
      );
    }
    return yield* fetchLibrary(match.Id);
  });
