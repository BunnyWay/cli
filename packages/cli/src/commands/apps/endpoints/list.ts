import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { type Application, getApp } from "../api.ts";
import { apps, ID_DESCRIBE, linkedApp } from "../shared.ts";

interface EndpointRow {
  id: string;
  container: string;
  name: string;
  type: string;
  host: string;
  ssl: boolean;
  ports: string;
}

const rowsOf = (app: Application, container: string | undefined) =>
  app.containerTemplates
    .filter(
      (ct) => !container || ct.name.toLowerCase() === container.toLowerCase(),
    )
    .flatMap((ct) =>
      ct.endpoints.map(
        (ep): EndpointRow => ({
          id: ep.id,
          container: ct.name,
          name: ep.displayName,
          type: ep.type,
          host: ep.publicHost,
          ssl: ep.isSslEnabled,
          ports: ep.portMappings
            .map((pm) =>
              pm.exposedPort == null
                ? String(pm.containerPort)
                : `${pm.exposedPort}→${pm.containerPort}`,
            )
            .join(", "),
        }),
      ),
    );

export const appsEndpointsListLeaf = toLeaf(
  apps.native<{ id?: string; container?: string }>()({
    command: "list",
    aliases: ["ls"],
    describe: "List endpoints.",
    prepare: (args) =>
      Effect.map(linkedApp(args.id), (appId) => ({
        appId,
        container: args.container,
      })),
    program: ({ appId, container }) =>
      Effect.map(Progress.step("Fetching endpoints...")(getApp(appId)), (app) =>
        rowsOf(app, container),
      ),
    render: (rows, args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        if (rows.length === 0)
          return yield* output.info("No endpoints configured.");
        yield* output.log(
          formatTable(
            ["ID", "Container", "Type", "Host", "SSL", "Ports"],
            rows.map((ep) => [
              ep.id,
              ep.container,
              ep.type,
              ep.host,
              ep.ssl ? "Yes" : "No",
              ep.ports,
            ]),
            args.output,
          ),
        );
      }),
    json: (rows) => rows,
    errors: {},
  }),
  {
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      container: flag.string("container", "Filter by container name"),
    },
  },
);
