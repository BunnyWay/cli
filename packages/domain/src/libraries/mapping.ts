/**
 * The library (core's `VideoLibraryModel`, from its generated client) to the
 * object: only its id and name are read here; the regions are normalised in
 * `model.ts`.
 */
import type { VideoLibraryId } from "../kernel/ids.ts";
import type { LibraryRef } from "./model.ts";

export const libraryRef = (id: VideoLibraryId, library: { readonly Name?: string | null }): LibraryRef => ({
  id,
  name: library.Name ?? "",
});
