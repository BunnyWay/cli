import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { registriesGet, registriesUpdate } from "@/tools/apps/index.ts";
import { apps, canPrompt, invoke } from "../shared.ts";
import { valueOr } from "./ask.ts";

const REGISTRY_TYPES = ["dockerHub", "gitHub"] as const;
type RegistryType = (typeof REGISTRY_TYPES)[number];

interface UpdateArgs {
  registryId?: number;
  name?: string;
  type?: string;
  username?: string;
  password?: string;
}

export const registriesUpdateLeaf = toLeaf(
  apps.native<UpdateArgs>()({
    command: "update <registry-id>",
    describe: "Update a container registry.",
    examples: [
      [
        "$0 registries update 123 --username notrab --password $TOKEN",
        "Rotate the credentials on registry 123",
      ],
      ["$0 registries update 123 --name 'ghcr.io (notrab)'", "Rename only"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const registry = args.registryId ?? 0;
        const flagsProvided = Boolean(
          args.name ||
            args.type ||
            args.username !== undefined ||
            args.password !== undefined,
        );
        // Without flags this command is an interactive editor; unattended it would keep every value and report a no-op update as success.
        if (!flagsProvided && !(yield* canPrompt(args.output))) {
          return yield* new LegacyFailure({
            message: "No changes requested.",
            hint: "Pass --name, or --username and --password, or run in a terminal to edit interactively.",
          });
        }

        let name = args.name;
        let username = args.username;
        let password = args.password;

        if (username !== undefined || password !== undefined) {
          username = yield* valueOr(username, "Username:", "Username").pipe(
            Effect.mapError(
              () =>
                new LegacyFailure({
                  message: "Username is required when rotating credentials.",
                }),
            ),
          );
          password = yield* valueOr(password, "Password/Token:", "Password", {
            secret: true,
          }).pipe(
            Effect.mapError(
              () =>
                new LegacyFailure({
                  message: "Password is required when rotating credentials.",
                }),
            ),
          );
        }

        if (!flagsProvided) {
          const existing = yield* invoke(
            args,
            registriesGet,
            { registry },
            "Fetching registry...",
          );
          name = yield* valueOr(undefined, "Display name:", "Display name", {
            initial: existing.name,
          });
          const prompt = yield* Prompt;
          const rotate = yield* prompt
            .confirm({ message: "Rotate credentials?", initial: false })
            .pipe(Effect.orElseSucceed(() => false));
          if (rotate) {
            username = yield* valueOr(undefined, "Username:", "Username", {
              initial: existing.username ?? undefined,
            });
            password = yield* valueOr(
              undefined,
              "Password/Token:",
              "Password",
              {
                secret: true,
              },
            );
          }
        }

        return {
          args,
          input: {
            registry,
            name,
            username,
            password,
            type: args.type as RegistryType | undefined,
          },
        };
      }),
    program: ({ args, input }) =>
      invoke(args, registriesUpdate, input, "Updating registry..."),
    render: (registry) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Registry "${registry.name}" updated.`),
      ),
    json: (registry) => registry,
    errors: {},
  }),
  {
    positionals: {
      registryId: {
        ...positional.number("registry-id", "Registry ID"),
        required: true,
      },
    },
    flags: {
      name: flag.string("name", "New display name (omit to keep current)"),
      type: {
        ...flag.string(
          "type",
          "Registry type (required for ghcr.io and docker.io)",
        ),
        choices: REGISTRY_TYPES,
      },
      username: flag.string(
        "username",
        "New registry username. Requires --password (or you'll be prompted).",
      ),
      password: flag.string(
        "password",
        "New registry password/token. Requires --username (or you'll be prompted).",
      ),
    },
  },
);
