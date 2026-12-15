import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { getApp, getOverview } from "./api.ts";
import { STATUS_LABELS } from "./constants.ts";
import { apps, ID_DESCRIBE, linkedApp } from "./shared.ts";

export const appsShowLeaf = toLeaf(
  apps.native<{ id?: string }>()({
    command: "show",
    describe: "Show app details.",
    prepare: (args) => linkedApp(args.id),
    program: (appId) =>
      Progress.step("Fetching app...")(
        Effect.all(
          {
            app: getApp(appId),
            // The overview is extra: an app without one still shows.
            overview: Effect.orElseSucceed(getOverview(appId), () => undefined),
          },
          { concurrency: 2 },
        ),
      ),
    render: ({ app, overview }, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const entries = [
          { key: "ID", value: app.id },
          { key: "Name", value: app.name },
          { key: "Status", value: STATUS_LABELS[app.status] ?? app.status },
          {
            key: "Regions",
            value: app.regionSettings.requiredRegionIds.join(", ") || "None",
          },
        ];
        if (app.autoScaling) {
          entries.push({
            key: "Scaling",
            value: `${app.autoScaling.min}–${app.autoScaling.max} instances`,
          });
        }
        if (overview?.monthlyCost !== undefined) {
          entries.push({
            key: "Monthly Cost",
            value: `$${overview.monthlyCost.toFixed(2)}`,
          });
        }
        if (overview?.activeInstances) {
          entries.push({
            key: "Active Instances",
            value: String(overview.activeInstances.indicator ?? 0),
          });
        }
        yield* output.log(formatKeyValue(entries, args.output));

        if (app.containerTemplates.length > 0) {
          yield* output.log();
          yield* output.info("Containers:");
          const rows = app.containerTemplates.map((c) => [
            c.name,
            c.image,
            c.endpoints?.[0]?.publicHost ?? "",
          ]);
          yield* output.log(
            formatTable(["Name", "Image", "Endpoint"], rows, args.output),
          );
        }
      }),
    json: ({ app, overview }) => ({ ...app, overview }),
    errors: {},
  }),
  { flags: { id: flag.string("id", ID_DESCRIBE) } },
);
