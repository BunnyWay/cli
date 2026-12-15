import { existsSync, mkdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { Progress } from "@bunny.net/effect-kit";
import { Effect, Either } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { saveManifestAt } from "@/core/manifest.ts";
import { pickPackageManager } from "@/core/package-manager.ts";
import { toLeaf } from "@/root/native.ts";
import { dns, failureMessage, refuse } from "../effect.ts";
import { createDnsScript } from "./api.ts";
import {
  DEFAULT_ENTRY,
  DNS_SCRIPT_MANIFEST,
  type DnsScriptExample,
  type DnsScriptManifest,
  EXAMPLES,
  SCRIPT_TYPE_DNS,
  TSCONFIG,
  TYPES_PACKAGE,
  TYPES_PACKAGE_VERSION,
} from "./constants.ts";

interface InitArgs {
  readonly name?: string;
  readonly example?: string;
  readonly deploy?: boolean;
  readonly skipInstall?: boolean;
}

function packageJson(name: string): string {
  return `${JSON.stringify(
    {
      name,
      private: true,
      type: "module",
      scripts: { typecheck: "tsc --noEmit" },
      devDependencies: {
        [TYPES_PACKAGE]: TYPES_PACKAGE_VERSION,
        typescript: "^5",
      },
    },
    null,
    2,
  )}\n`;
}

/** Install the editor type dependencies with the package manager found on PATH; a failure is a warning. */
const installTypes = (dirPath: string) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const pm = yield* Effect.promise(() => pickPackageManager(dirPath));
    if (!pm) {
      yield* output.warn(
        "No package manager found on PATH. Install bun, npm, pnpm, or yarn, then install dependencies in the new project.",
      );
      return;
    }
    const code = yield* Progress.step(`Installing dependencies (${pm})...`)(
      Effect.promise(async () => {
        try {
          const proc = Bun.spawn([pm, "install"], {
            cwd: dirPath,
            stdout: "ignore",
            stderr: "ignore",
          });
          return await proc.exited;
        } catch {
          // Binary vanished between detection and spawn; warned below.
          return 1;
        }
      }),
    );
    if (code === 0) yield* output.success("Dependencies installed.");
    else
      yield* output.warn(
        `Could not install dependencies. Run \`${pm} install\` later.`,
      );
  });

/**
 * `bunny dns scripts init`: a `handleQuery` entry from an example, a tsconfig
 * and package.json wired to the runtime types, and `.bunny/dns-script.json`;
 * optionally the script on bunny.net, ready for `deploy`.
 */
export const scriptsInitLeaf = toLeaf(
  dns.nativeFlow<InitArgs>()({
    command: "init [name]",
    describe: "Scaffold a new Scriptable DNS script project.",
    examples: [
      ["$0 dns scripts init", "Interactive wizard"],
      [
        "$0 dns scripts init geo-router --example geo --deploy",
        "Scaffold the geo example and create the script",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const interactivity = yield* Interactivity;
        const interactive = yield* interactivity.canPrompt(args.output);
        const prompt = yield* Prompt;
        const output = yield* Output;
        const text = args.output !== "json";

        let dirName = args.name;
        if (!dirName && interactive) {
          dirName = yield* prompt.text({
            message: "Project directory name:",
            initial: "my-dns-script",
          });
        }
        if (!dirName) return yield* refuse("Directory name is required.");
        const directory = dirName;
        const dirPath = resolve(directory);
        if (existsSync(dirPath))
          return yield* refuse(`Directory "${directory}" already exists.`);

        let example: DnsScriptExample | undefined = args.example
          ? EXAMPLES.find((entry) => entry.key === args.example)
          : undefined;
        if (!example && interactive) {
          example = yield* prompt.select({
            message: "What should this script do?",
            choices: EXAMPLES.map((entry) => ({
              title: entry.title,
              value: entry,
            })),
          });
        }
        example ??= EXAMPLES[0];
        if (!example) return yield* refuse("An example is required.");
        const chosen = example;

        yield* Effect.promise(async () => {
          mkdirSync(dirPath, { recursive: true });
          await Bun.write(`${dirPath}/${DEFAULT_ENTRY}`, chosen.code);
          await Bun.write(`${dirPath}/tsconfig.json`, TSCONFIG);
          await Bun.write(
            `${dirPath}/package.json`,
            packageJson(basename(dirPath)),
          );
          await Bun.write(`${dirPath}/.gitignore`, ".bunny/\nnode_modules/\n");
          saveManifestAt<DnsScriptManifest>(dirPath, DNS_SCRIPT_MANIFEST, {
            scriptType: SCRIPT_TYPE_DNS,
            entry: DEFAULT_ENTRY,
          });
        });
        if (text)
          yield* output.success(
            `Scaffolded "${chosen.title}" in ${directory}.`,
          );

        if (args.skipInstall !== true && interactive) {
          const install = yield* prompt.offer({
            message: "Install editor type dependencies?",
          });
          if (install) yield* installTypes(dirPath);
        }

        const shouldDeploy =
          args.deploy !== undefined
            ? args.deploy
            : interactive
              ? yield* prompt.offer({
                  message: "Create the DNS script on bunny.net?",
                })
              : false;

        let created: { id: number; name: string } | undefined;
        if (shouldDeploy) {
          const attempted = yield* Effect.either(
            Progress.step("Creating DNS script...")(
              createDnsScript(basename(dirPath)),
            ),
          );
          if (Either.isRight(attempted)) {
            created = attempted.right;
            const script = created;
            yield* Effect.sync(() =>
              saveManifestAt<DnsScriptManifest>(dirPath, DNS_SCRIPT_MANIFEST, {
                id: script.id,
                name: script.name,
                scriptType: SCRIPT_TYPE_DNS,
                entry: DEFAULT_ENTRY,
              }),
            );
            if (text)
              yield* output.success(
                `Created DNS script "${script.name}" (${script.id}).`,
              );
          } else if (args.deploy === true) {
            // An explicit --deploy is a hard requirement; only the interactive opt-in degrades to a warning.
            return yield* Effect.fail(attempted.left);
          } else {
            yield* output.warn(
              `Could not create the script: ${failureMessage(attempted.left)}`,
            );
            yield* output.dim(
              "  Run `bunny dns scripts create` from the project to retry.",
            );
          }
        }

        if (text) {
          yield* output.log();
          yield* output.dim(`  cd ${directory}`);
          if (!created)
            yield* output.dim("  Create:   bunny dns scripts create");
          yield* output.dim("  Deploy:   bunny dns scripts deploy");
          yield* output.dim("  Attach:   bunny dns scripts attach");
        }
        return {
          directory,
          example: chosen.key,
          entry: DEFAULT_ENTRY,
          ...(created && { script: created }),
        };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string("name", "Project directory name"),
    },
    flags: {
      example: {
        ...flag.string(
          "example",
          `Starter example: ${EXAMPLES.map((entry) => entry.key).join(", ")}`,
        ),
        choices: EXAMPLES.map((entry) => entry.key),
      },
      deploy: flag.boolean(
        "deploy",
        "Create the script on bunny.net after scaffolding",
      ),
      skipInstall: flag.boolean(
        "skip-install",
        "Skip installing editor type dependencies",
      ),
    },
  },
);
