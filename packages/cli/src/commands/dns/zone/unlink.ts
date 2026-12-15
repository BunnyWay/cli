import { Effect } from "effect";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { DNS_MANIFEST } from "../constants.ts";
import { dns } from "../effect.ts";
import { linkedZone } from "../select.ts";
import { FORCE_FLAG } from "../specs.ts";

interface UnlinkArgs {
  readonly force?: boolean;
}

type Unlinked =
  | { readonly unlinked: false; readonly reason: "no-manifest" | "cancelled" }
  | { readonly unlinked: true; readonly id: number };

/** `bunny dns zones unlink`: forget this directory's zone. Writes a local file only. */
export const zoneUnlinkLeaf = toLeaf(
  dns.nativeFlow<UnlinkArgs>()({
    command: "unlink",
    describe: `Remove .bunny/${DNS_MANIFEST}, unlinking this directory from its zone.`,
    examples: [
      ["$0 dns zones unlink", "Unlink after confirmation"],
      ["$0 dns zones unlink --force", "Skip the confirmation prompt"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const text = args.output !== "json";
        const existing = yield* linkedZone;
        if (!existing.id) {
          if (text)
            yield* output.log(
              `Nothing to unlink: no .bunny/${DNS_MANIFEST} in this tree.`,
            );
          return { unlinked: false, reason: "no-manifest" } as Unlinked;
        }
        const confirmed = yield* gateUnlessForced(
          args.force,
          `Unlink from ${existing.domain ?? existing.id}?`,
        );
        if (!confirmed) {
          if (text) yield* output.log("Unlink cancelled.");
          return { unlinked: false, reason: "cancelled" } as Unlinked;
        }
        yield* Effect.sync(() => removeManifest(DNS_MANIFEST));
        if (text) yield* output.success("Unlinked.");
        return { unlinked: true, id: existing.id } as Unlinked;
      }),
    json: (result) => result,
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      force: { ...FORCE_FLAG, describe: "Skip the confirmation prompt" },
    },
  },
);
