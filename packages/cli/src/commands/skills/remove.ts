import { Effect } from "effect";
import {
  authCommands,
  CANCELLED,
  cancelled,
  exitUnlessDone,
} from "@/commands/auth/shared.ts";
import {
  AGENTS_FILE,
  removeGlobalSkill,
  removeProjectSkill,
} from "@/core/agent-skill.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { BUNNY_CLI_SKILL } from "./content.ts";

const COMMAND = "remove";
const ALIASES = ["rm", "uninstall"] as const;
const DESCRIPTION = "Remove the bunny agent skill.";

interface RemoveArgs {
  global?: boolean;
  force?: boolean;
}

/**
 * Remove the bunny-cli agent skill.
 *
 * Project removal (default) strips the marked block from AGENTS.md and deletes
 * .agents/skills/bunny-cli/ and .claude/skills/bunny-cli/. A global removal
 * deletes the skill from ~/.agents/skills/ and ~/.claude/skills/. Everything
 * removed is regenerable with `bunny skills install`.
 *
 * @example
 * ```bash
 * bunny skills remove
 * bunny skills remove --global --force
 * ```
 */
export const skillsRemoveLeaf = toLeaf(
  authCommands.nativeFlow<RemoveArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      [
        "$0 skills remove",
        "Remove from this project (AGENTS.md and .agents/skills)",
      ],
      [
        "$0 skills remove --global",
        "Remove from ~/.agents/skills and ~/.claude/skills",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const isGlobal = Boolean(args.global);
        yield* requireConfirmable(args, {
          message: "Removing the skill requires confirmation.",
          hint: "Pass --force to remove without a prompt.",
        });
        const target = isGlobal
          ? "~/.agents/skills and ~/.claude/skills"
          : "this project";
        if (
          !(yield* gateUnlessForced(
            args.force,
            `Remove the bunny agent skill from ${target}?`,
          ))
        )
          return yield* cancelled("Removal cancelled.");

        const removed = yield* fromLegacy(() =>
          isGlobal
            ? removeGlobalSkill(BUNNY_CLI_SKILL.name)
            : removeProjectSkill(process.cwd(), BUNNY_CLI_SKILL.name),
        );
        if (args.output !== "json") {
          const output = yield* Output;
          if (removed.length === 0)
            yield* output.log(
              "Nothing to remove: the bunny agent skill is not installed.",
            );
          for (const path of removed) {
            yield* output.success(
              path === AGENTS_FILE
                ? `Removed the bunny skill from ${AGENTS_FILE}`
                : `Removed ${path}`,
            );
          }
        }
        return { scope: isGlobal ? "global" : "project", removed };
      }),
    json: (result) => (result === CANCELLED ? { cancelled: true } : result),
    exitCode: exitUnlessDone,
    errors: {},
  }),
  {
    flags: {
      global: flag.boolean(
        "global",
        "Remove from the global skills directories instead of the current project",
      ),
      force: flag.boolean("force", "Skip confirmation"),
    },
  },
);
