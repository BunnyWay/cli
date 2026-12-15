import { Progress } from "@bunny.net/effect-kit";
import { createCoreClient } from "@bunny.net/openapi-client";
import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import { clientOptions } from "@/core/client-options.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";

const commands = effectCommands({ layer: edgeLayer, errors: sharedErrors });

interface Account {
  readonly name: string | null;
  readonly email: string | null;
  readonly accountId: string | null;
  readonly roles: ReadonlyArray<string>;
  readonly profile: string;
  readonly maskedKey: string;
}

/** `bunny whoami`: the account the configured key belongs to. `/user` has no Effect client, so it goes through the openapi client. */
export const whoamiLeaf = toLeaf(
  commands.native()({
    command: "whoami",
    describe: "Show the currently authenticated account.",
    examples: [
      ["$0 whoami", "Show current user"],
      ["$0 whoami --output json", "JSON output"],
      ["$0 whoami --profile staging", "Check a specific profile"],
    ],
    prepare: ({ profile, apiKey, verbose }) =>
      fromLegacy(async () => {
        const config = resolveConfig(profile, apiKey, verbose);
        if (!config.apiKey)
          throw new UserError(
            "Not logged in.",
            'Run "bunny login" to authenticate.',
          );
        return { config, verbose };
      }),
    program: ({ config, verbose }) =>
      Progress.step("Verifying credentials...")(
        fromLegacy(async (): Promise<Account> => {
          const { data, error } = await createCoreClient(
            clientOptions(config, verbose),
          ).GET("/user");
          if (error || !data) {
            throw new UserError(
              "Authentication failed.",
              'Your API key may be invalid or expired. Run "bunny login" to re-authenticate.',
            );
          }
          const key = config.apiKey ?? "";
          return {
            name:
              [data.FirstName, data.LastName].filter(Boolean).join(" ") || null,
            email: data.Email ?? null,
            accountId: data.AccountId ?? null,
            roles: data.Roles ?? [],
            profile: config.profile,
            maskedKey: `${key.slice(0, 8)}...${key.slice(-4)}`,
          };
        }),
      ),
    render: (account) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const greeting = [
          account.name,
          account.email ? `(${account.email})` : null,
        ]
          .filter(Boolean)
          .join(" ");
        yield* output.log(
          `\nLogged in as ${greeting || account.maskedKey} 🐇\n`,
        );
        if (account.accountId)
          yield* output.dim(`Account ID: ${account.accountId}`);
        if (account.profile) yield* output.dim(`Profile: ${account.profile}`);
        yield* output.dim(
          "You can use `bunny config profile` to manage multiple accounts.",
        );
      }),
    json: (account) => ({
      name: account.name,
      email: account.email,
      accountId: account.accountId,
      profile: account.profile || null,
      source: account.profile ? "config" : "env",
      roles: account.roles,
    }),
    errors: {},
  }),
);
