import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { listApps } from "./api.ts";
import { STATUS_LABELS } from "./constants.ts";
import { apps } from "./shared.ts";

export const appsListLeaf = toLeaf(
  apps.native()({
    command: "list",
    aliases: ["ls"],
    describe: "List all apps.",
    prepare: () => Effect.succeed({}),
    program: () => Progress.step("Fetching apps...")(listApps()),
    render: (list, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (list.length === 0) return yield* output.info("No apps found.");
        const rows = list.map((app) => [
          app.id ?? "",
          app.name ?? "",
          (app.status && STATUS_LABELS[app.status]) ?? app.status ?? "",
          app.displayEndpoint?.address ?? "",
        ]);
        yield* output.log(
          formatTable(["ID", "Name", "Status", "Endpoint"], rows, args.output),
        );
      }),
    json: (list) => list,
    errors: {},
  }),
);
