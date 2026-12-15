import { Progress } from "@bunny.net/effect-kit";
import { BUNNY_API_URL } from "@/core/effect/credential.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { UserError } from "@/core/errors.ts";
import type { StorageRegionRow } from "./constants.ts";

// The Effect client's operation is named off its operationId, so the catalogue cannot call it; the endpoint is public.
export const fetchStorageRegions = Progress.step("Fetching storage regions...")(
  fromLegacy(async (): Promise<ReadonlyArray<StorageRegionRow>> => {
    const response = await fetch(`${BUNNY_API_URL}/storagezone/regions`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new UserError(
        `Could not load the storage regions (HTTP ${response.status}).`,
      );
    }
    return (await response.json()) as StorageRegionRow[];
  }),
);
