import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { registriesCreate } from "@/tools/apps/index.ts";
import { apps, invoke } from "../shared.ts";
import { valueOr } from "./ask.ts";

const REGISTRY_TYPES = ["dockerHub", "gitHub", "oci"] as const;
type RegistryType = (typeof REGISTRY_TYPES)[number];

interface AddArgs {
  name?: string;
  server?: string;
  type?: string;
  username?: string;
  password?: string;
}

export const registriesAddLeaf = toLeaf(
  apps.native<AddArgs>()({
    command: "add",
    describe: "Add a container registry.",
    examples: [
      [
        "$0 registries add --name 'ghcr.io (notrab)' --server ghcr.io --username notrab --password $TOKEN",
        "Add a GitHub container registry; the type is derived from the server",
      ],
      [
        "$0 registries add --name scaleway --server rg.fr-par.scw.cloud --username nologin --password $TOKEN",
        "Add any other OCI registry",
      ],
      ["$0 registries add", "Prompt for each value"],
    ],
    // Flag first, prompt second, error last.
    prepare: (args) =>
      Effect.gen(function* () {
        const type = args.type as RegistryType | undefined;
        const server =
          type && type !== "oci"
            ? args.server
            : yield* valueOr(
                args.server,
                "Registry server (e.g. ghcr.io, docker.io, registry.example.com):",
                "Server",
              );
        const name = yield* valueOr(args.name, "Display name:", "Display name");
        const username = yield* valueOr(args.username, "Username:", "Username");
        const password = yield* valueOr(
          args.password,
          "Password/Token:",
          "Password",
          { secret: true },
        );
        return { args, input: { name, username, password, type, server } };
      }),
    program: ({ args, input }) =>
      invoke(args, registriesCreate, input, "Adding registry..."),
    render: (registry) =>
      Effect.flatMap(Output, (output) =>
        output.success(
          `Registry "${registry.name}" added (ID: ${registry.id}).`,
        ),
      ),
    json: (registry) => registry,
    errors: {},
  }),
  {
    flags: {
      name: flag.string("name", "Display name"),
      server: flag.string(
        "server",
        "Registry server (e.g. ghcr.io, registry.example.com:5000); used to derive --type",
      ),
      type: {
        ...flag.string(
          "type",
          "Registry type; derived from --server (any host other than ghcr.io and docker.io is oci)",
        ),
        choices: REGISTRY_TYPES,
      },
      username: flag.string("username", "Registry username"),
      password: flag.string("password", "Registry password or token"),
    },
  },
);
