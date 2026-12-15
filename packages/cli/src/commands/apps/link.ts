import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { fromLegacy, LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { type Application, getApp, listApps } from "./api.ts";
import { APP_MANIFEST, type AppManifest } from "./constants.ts";
import { apps, confirmed } from "./shared.ts";

interface LinkArgs {
  appId?: string;
  force?: boolean;
}

const fetchApp = (appId: string) =>
  Progress.step("Fetching app...")(getApp(appId)).pipe(
    Effect.catchTag("AppNotFound", (failure) =>
      Effect.fail(
        new LegacyFailure({
          message: `App ${failure.appId} not found.`,
          hint: "Check the ID is correct and you're authenticated to the right account.",
        }),
      ),
    ),
  );

/** Every app on the account to pick from, for a fresh clone whose app is known by name. */
const pickApp = Effect.gen(function* () {
  const listed = yield* Progress.step("Fetching apps...")(listApps());
  const choices = listed
    .flatMap((app) =>
      typeof app.id === "string" && typeof app.name === "string"
        ? [{ id: app.id, name: app.name }]
        : [],
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  if (choices.length === 0) {
    return yield* new LegacyFailure({
      message: "No apps found on this account.",
      hint: "Run `bunny apps deploy` to create one, or pass an explicit app ID.",
    });
  }
  const prompt = yield* Prompt;
  const selected = yield* prompt
    .select({
      message: "Select an app to link:",
      choices: choices.map((app) => ({
        title: `${app.name} (${app.id})`,
        value: app.id,
      })),
    })
    .pipe(
      Effect.catchTag("PromptUnanswered", () =>
        Effect.fail(new LegacyFailure({ message: "Link cancelled." })),
      ),
    );
  // The list is a slim shape; the manifest needs the app's container templates.
  return yield* fetchApp(selected);
});

const manifestFor = (
  app: Application,
  profile: string | undefined,
  previous: AppManifest["containers"],
): AppManifest => {
  // Registry pointers from the previous link survive a re-link; template IDs always come fresh from the API.
  const containers: AppManifest["containers"] = {};
  for (const ct of app.containerTemplates) {
    containers[ct.name] = {
      id: ct.id,
      registry:
        ct.imageRegistryId && ct.imageRegistryId !== "0"
          ? ct.imageRegistryId
          : previous[ct.name]?.registry,
    };
  }
  return { id: app.id, profile: profile ?? "default", containers };
};

export const appsLinkLeaf = toLeaf(
  apps.native<LinkArgs>()({
    command: "link [app-id]",
    describe: `Link this directory to an existing MC app (writes .bunny/${APP_MANIFEST}).`,
    examples: [
      ["$0 apps link", "Interactive selection from all apps on your account"],
      ["$0 apps link app_abc123", "Link directly by ID"],
      [
        "$0 apps link app_abc123 --force",
        "Replace an existing link without prompting",
      ],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const existing = yield* fromLegacy(() =>
          loadManifest<AppManifest>(APP_MANIFEST),
        );
        if (existing.id) {
          const yes = yield* confirmed(
            args,
            `Already linked to ${existing.id}. Replace?`,
          );
          if (!yes) return Declined;
        }
        const app = args.appId ? yield* fetchApp(args.appId) : yield* pickApp;
        return manifestFor(app, args.profile, existing.containers ?? {});
      }),
    program: (manifest) =>
      Effect.as(
        fromLegacy(() => saveManifest<AppManifest>(APP_MANIFEST, manifest)),
        manifest,
      ),
    render: (manifest) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* output.success(
          `Linked to ${manifest.id} → .bunny/${APP_MANIFEST}`,
        );
        const names = Object.keys(manifest.containers);
        if (names.length > 0)
          yield* output.dim(`Containers: ${names.join(", ")}`);
        yield* output.dim(
          "Tip: add `.bunny/` to .gitignore - manifest is per-user.",
        );
      }),
    json: (manifest) => manifest,
    errors: {},
  }),
  {
    positionals: {
      appId: positional.string(
        "app-id",
        "App ID to link this directory to (omit for interactive selection)",
      ),
    },
    flags: {
      force: flag.boolean(
        "force",
        `Overwrite an existing .bunny/${APP_MANIFEST} without prompting`,
        { alias: "f" },
      ),
    },
  },
);
