import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy, LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt, type PromptUnanswered } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { addEndpoint, getApp } from "../api.ts";
import { resolveContainerId } from "../config.ts";
import { apps, ID_DESCRIBE, linkedApp } from "../shared.ts";

interface AddArgs {
  id?: string;
  container?: string;
  type?: string;
  ssl?: boolean;
  containerPort?: number;
  publicPort?: number;
  name?: string;
}

type EndpointType = "cdn" | "anycast";

// Unanswered (cancelled, or nobody at a terminal) reads as the value being required, as it always has.
const required =
  (message: string) =>
  <A, R>(effect: Effect.Effect<A, PromptUnanswered, R>) =>
    Effect.catchTag(effect, "PromptUnanswered", () =>
      Effect.fail(new LegacyFailure({ message })),
    );

const askPort = (message: string, initial: number, missing: string) =>
  Effect.flatMap(Prompt, (prompt) =>
    prompt.text({
      message,
      initial: String(initial),
      validate: (value) =>
        value.trim() !== "" && Number.isFinite(Number(value))
          ? true
          : "Enter a number.",
    }),
  ).pipe(Effect.map(Number), required(missing));

export const appsEndpointsAddLeaf = toLeaf(
  apps.native<AddArgs>()({
    command: "add",
    describe: "Add an endpoint to a container.",
    prepare: (args) =>
      Effect.gen(function* () {
        const appId = yield* linkedApp(args.id);
        const app = yield* getApp(appId);
        const containerId = yield* fromLegacy(() =>
          resolveContainerId(app, args.container),
        );
        const prompt = yield* Prompt;
        const type: EndpointType =
          (args.type as EndpointType | undefined) ??
          (yield* prompt
            .select<EndpointType>({
              message: "Endpoint type:",
              choices: [
                { title: "CDN", value: "cdn" },
                { title: "Anycast", value: "anycast" },
              ],
            })
            .pipe(required("Endpoint type is required.")));
        const containerPort =
          args.containerPort ??
          (yield* askPort(
            "Container port:",
            3000,
            "Container port is required.",
          ));
        const publicPort =
          args.publicPort ??
          (yield* askPort("Public port:", 443, "Public port is required."));

        const taken = new Set(
          app.containerTemplates.flatMap((ct) =>
            ct.endpoints.map((ep) => ep.displayName),
          ),
        );
        let displayName = args.name ?? type;
        for (let n = 2; !args.name && taken.has(displayName); n++) {
          displayName = `${type}-${n}`;
        }
        const portMappings = [{ containerPort, exposedPort: publicPort }];
        const body =
          type === "cdn"
            ? {
                displayName,
                cdn: { isSslEnabled: args.ssl ?? true, portMappings },
              }
            : { displayName, anycast: { type: "iPv4", portMappings } };
        return { appId, containerId, body, type, containerPort, publicPort };
      }),
    program: (input) =>
      Effect.as(
        Progress.step("Adding endpoint...")(
          addEndpoint(input.appId, input.containerId, input.body),
        ),
        input,
      ),
    render: ({ type }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`${type.toUpperCase()} endpoint added.`),
      ),
    json: ({ type, containerPort, publicPort }) => ({
      type,
      containerPort,
      publicPort,
    }),
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      id: flag.string("id", ID_DESCRIBE),
      container: flag.string(
        "container",
        "Container name (defaults to primary)",
      ),
      type: {
        ...flag.string("type", "Endpoint type"),
        choices: ["cdn", "anycast"],
      },
      ssl: flag.boolean("ssl", "Enable SSL"),
      containerPort: flag.number("container-port", "Container port"),
      publicPort: flag.number("public-port", "Public port"),
      name: flag.string(
        "name",
        "Endpoint name, unique per app (defaults to the type)",
      ),
    },
  },
);
