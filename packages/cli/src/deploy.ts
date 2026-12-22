/**
 * `bunny deploy`: make an account match `bunny.jsonc`.
 *
 *   bunny deploy                    plan, confirm, apply
 *   bunny deploy --env staging      the same, for one environment
 *   bunny deploy --dry-run          print the plan and the requests it would send
 *   bunny deploy --force            apply without asking (CI, agents)
 */

import { describePlan, makePlan } from "@bunny.net/catalogue";
import {
  CONFIG_FILE,
  ConfigError,
  declarations,
  idPath,
  insideProject,
  loadConfig,
  resolveEnvironment,
  writeId,
} from "@bunny.net/config";
import { apply, plan, type Step } from "@bunny.net/domain";
import { Console, Effect, Option, Path } from "effect";
import { Command, Flag } from "effect/cli";
import { withApi, withPlan } from "./api.ts";
import { gate } from "./confirm.ts";
import { resolveCredential } from "./credentials.ts";
import { readEnvFile } from "./env-file.ts";
import { printPlan as printRequests } from "./objects.ts";
import { handled, human, outputMode, printResult, say } from "./output.ts";

const SYMBOL = { create: "+", update: "~", unchanged: " " } as const;

const printPlan = (title: string, steps: ReadonlyArray<Step>) =>
  Console.error(
    [
      title,
      "",
      ...steps.map((step) => {
        const resource = step.id.padEnd(22);
        const detail = step.action === "unchanged" ? "no changes" : step.changes.join("; ");

        return `  ${SYMBOL[step.action]} ${resource} ${step.name.padEnd(26)} ${detail}`;
      }),
      "",
    ].join("\n"),
  );

const planJson = (steps: ReadonlyArray<Step>) =>
  steps.map(({ id, name, action, changes }) => ({ resource: id, name, action, changes }));

export const deployCommand = Command.make(
  "deploy",
  {
    env: Flag.String("env").pipe(Flag.withDescription("Environment from bunny.jsonc's environments"), Flag.optional),
    config: Flag.String("config").pipe(Flag.withDescription("Config file"), Flag.withDefault(CONFIG_FILE)),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the plan and the requests it would send, and change nothing"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Apply without asking. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ),
    updateSecrets: Flag.Boolean("update-secrets").pipe(
      Flag.withDescription("Resend every secret. By default only secrets the script doesn't have yet are sent."),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const configPath = path.resolve(flags.config);
      const root = path.dirname(configPath);
      const { config } = yield* loadConfig(configPath);
      const resolved = yield* resolveEnvironment(config, Option.getOrUndefined(flags.env));

      // The env file holds secrets and, per environment, the API key for that account.
      // --api-key and real env vars win (CI); a profile is the last resort.
      const envPath = yield* insideProject(root, resolved.envFile).pipe(
        Effect.mapError((message) => new ConfigError({ message: `env: ${message}` })),
      );
      const fromFile = yield* readEnvFile(envPath);
      const fileKey = fromFile.BUNNYNET_API_KEY ?? fromFile.BUNNY_API_KEY;
      const fallback = fileKey ? { apiKey: fileKey, source: resolved.envFile } : undefined;
      const json = (yield* outputMode) === "json";

      // A key from the env file brings its variables with it: only that file is read then.
      const keyFrom = (yield* Effect.option(resolveCredential(fallback))).pipe(
        Option.map((credential) => credential.source),
        Option.getOrUndefined,
      );
      const fileOnly = fallback !== undefined && keyFrom === fallback.source;
      const env = fileOnly ? fromFile : { ...fromFile, ...process.env };
      const used = new Set<string>();
      const fromEnvironment = () =>
        fileOnly ? [] : [...used].filter((name) => process.env[name] !== undefined).sort();

      const title = `${resolved.name}${resolved.environment ? ` (${resolved.environment})` : ""}, secrets from ${resolved.envFile}`;
      const planned = Effect.gen(function* () {
        const declared = yield* declarations(resolved, {
          root,
          env,
          used,
          ...(fileOnly ? { envFrom: `${resolved.envFile}, where the API key comes from` } : {}),
        });
        const planned = yield* plan(declared, { updateSecrets: flags.updateSecrets });
        if (yield* human) {
          yield* printPlan(title, planned.steps);
          const names = fromEnvironment();
          yield* say(`API key: ${keyFrom}`);
          if (names.length > 0) yield* say(`From your environment: ${names.join(", ")}`);
        }
        return planned;
      });

      if (flags.dryRun) {
        // Reads reach the API as usual; every write is recorded and answered with a stand-in.
        const requests = makePlan();
        return yield* withPlan(
          Effect.gen(function* () {
            const { steps, ...rest } = yield* planned;
            const local: string[] = [];
            let current: Step | undefined;
            const preview = yield* apply(
              { steps, ...rest },
              {
                preview: true,
                onStep: (step) => Effect.sync(() => (current = step)),
                onCreated: ({ step }) =>
                  Effect.sync(() => {
                    const line = `would write the id of ${step.id} to ${path.basename(configPath)}`;
                    if (!local.includes(line)) local.push(line);
                  }),
              },
            ).pipe(
              Effect.as(undefined),
              // The preview is best-effort: a stand-in can't always be made, and the plan above stands either way.
              Effect.catch((error) =>
                Effect.succeed(
                  current?.action === "create" &&
                    rest.entries.find((entry) => entry.step.id === current?.id)?.declaration.object.object.id.type ===
                      "string"
                    ? `${current.id}'s id is only known once it's made, so a dry run can't show the requests after its create`
                    : `${current?.id ?? "the deploy"}: ${error.message}`,
                ),
              ),
            );
            yield* printRequests(describePlan(requests), local, [], {
              plan: planJson(steps),
              apiKey: keyFrom,
              ...(fromEnvironment().length > 0 ? { fromEnvironment: fromEnvironment() } : {}),
              ...(preview ? { stopped: preview } : {}),
            });
            if (preview && !json) yield* Console.log(`The preview stops there. ${preview}.`);
          }),
          requests,
          undefined,
          undefined,
          fallback,
        );
      }

      return yield* Effect.gen(function* () {
        const { steps, ...rest } = yield* planned;
        const changing = steps.filter((step) => step.action !== "unchanged");

        if (changing.length === 0) {
          if (json) yield* printResult({ plan: planJson(steps) });
          else yield* say("Nothing to deploy.");
          return;
        }

        yield* gate(
          "bunny deploy",
          `Deploy ${changing.length} change${changing.length === 1 ? "" : "s"}?`,
          flags.force,
        );

        const applied = yield* apply(
          { steps, ...rest },
          {
            onStep: (step) => (step.action === "unchanged" ? Effect.void : say(`${SYMBOL[step.action]} ${step.id}…`)),
            // Save each new id the moment it exists, so a deploy that fails halfway can be rerun.
            onCreated: ({ step, outputs }) =>
              outputs.id !== undefined
                ? writeId(configPath, idPath(step.section, step.key, resolved.environment), outputs.id).pipe(
                    Effect.mapError(
                      () =>
                        new ConfigError({
                          message: `${step.id} was created with id ${outputs.id}, but couldn't be saved to ${CONFIG_FILE}. Add it by hand.`,
                        }),
                    ),
                  )
                : Effect.void,
          },
        );
        const created = applied.filter((entry) => entry.step.action === "create");
        // Never echo outputs that might be secret (storage passwords); ids, names and URLs only.
        const summary = applied.map(({ step, outputs }) => ({
          resource: step.id,
          action: step.action,
          id: outputs.id,
          name: outputs.name,
          url: outputs.url,
        }));
        if (!json) {
          yield* Console.error(
            [
              "",
              "Deployed.",
              ...summary.filter((entry) => entry.url).map((entry) => `  ${entry.resource.padEnd(22)} ${entry.url}`),
              ...(created.length
                ? [
                    "",
                    `Saved ${created.length} new id${created.length === 1 ? "" : "s"} to ${path.basename(configPath)}. Commit it.`,
                  ]
                : []),
            ].join("\n"),
          );
        } else {
          yield* printResult({ deployed: summary });
        }
      }).pipe((effect) => withApi(effect, fallback));
    }).pipe(handled),
).pipe(Command.withDescription("Create or update everything in bunny.jsonc"));
