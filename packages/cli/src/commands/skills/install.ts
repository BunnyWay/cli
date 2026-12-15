import { Effect } from "effect";
import { authCommands } from "@/commands/auth/shared.ts";
import { installGlobalSkill, installProjectSkill } from "@/core/agent-skill.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { BUNNY_CLI_SKILL } from "./content.ts";

const COMMAND = "install";
const ALIASES = ["add", "update"] as const;
const DESCRIPTION =
  "Install the bunny agent skill so AI coding tools know how to use the CLI.";

interface InstallArgs {
  global?: boolean;
}

/**
 * Install the bunny-cli agent skill.
 *
 * Project install (default) maintains a marked block in AGENTS.md, which most
 * coding agents read, and writes the full skill with references under
 * .agents/skills/bunny-cli/, plus .claude/skills/bunny-cli/ when the project
 * uses Claude Code. Installing into the home directory or the filesystem root
 * is refused, since neither is a project. A global install writes the skill to
 * ~/.agents/skills/bunny-cli/ (the cross-tool directory) and
 * ~/.claude/skills/bunny-cli/ so AI coding tools pick it up in every project.
 * Reinstalling refreshes the same files, so `update` is an alias.
 *
 * @example
 * ```bash
 * bunny skills install
 * bunny skills install --global
 * ```
 */
export const skillsInstallLeaf = toLeaf(
  authCommands.native<InstallArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      [
        "$0 skills install",
        "Install into this project (AGENTS.md and .agents/skills)",
      ],
      [
        "$0 skills install --global",
        "Install to ~/.agents/skills and ~/.claude/skills for every project",
      ],
    ],
    prepare: (args) => Effect.succeed(Boolean(args.global)),
    program: (isGlobal) =>
      Effect.map(
        fromLegacy(() =>
          isGlobal
            ? installGlobalSkill(BUNNY_CLI_SKILL)
            : installProjectSkill(process.cwd(), BUNNY_CLI_SKILL),
        ),
        (files) => ({ scope: isGlobal ? "global" : "project", files }),
      ),
    render: ({ scope, files }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        for (const file of files) yield* output.success(`Wrote ${file}`);
        yield* output.dim(
          scope === "global"
            ? "AI coding tools now know how to use the bunny CLI in every project."
            : "AI coding tools working in this project now know how to use the bunny CLI.",
        );
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    flags: {
      global: flag.boolean(
        "global",
        "Install to ~/.agents/skills and ~/.claude/skills instead of the current project",
      ),
    },
  },
);
