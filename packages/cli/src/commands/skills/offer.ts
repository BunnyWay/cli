import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { loadConfigFile } from "@/config/index.ts";
import {
  installGlobalSkill,
  isGlobalSkillInstalled,
  isProjectSkillInstalled,
} from "@/core/agent-skill.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { logger } from "@/core/logger.ts";
import type { OutputFormat } from "@/core/types.ts";
import { CACHE_DIR } from "@/core/update-check.ts";
import { BUNNY_CLI_SKILL } from "./content.ts";

// Losing the cache dir only means one repeat offer.
const OFFER_MARKER = join(CACHE_DIR, "skills-offered");

const INSTALL_COMMAND = "bunny skills install --global";

// Set once login has handled the offer (prompt or flag), so the post-command hint stays quiet in the same process.
let promptedThisRun = false;

function notYetOffered(): boolean {
  return (
    !existsSync(OFFER_MARKER) && !isGlobalSkillInstalled(BUNNY_CLI_SKILL.name)
  );
}

function markOffered(): void {
  mkdirSync(dirname(OFFER_MARKER), { recursive: true });
  writeFileSync(OFFER_MARKER, `${new Date().toISOString()}\n`);
}

// Marks offered only on success, so a failed install is offered again on the next login.
const installAndReport = Effect.gen(function* () {
  const output = yield* Output;
  try {
    installGlobalSkill(BUNNY_CLI_SKILL);
    markOffered();
  } catch (err) {
    return yield* output.warn(
      `Couldn't install the agent skill (${err instanceof Error ? err.message : err}); run: ${INSTALL_COMMAND}`,
    );
  }
  yield* output.success(
    "Agent skill installed to ~/.agents/skills and ~/.claude/skills.",
  );
});

/** One-time interactive offer to install the agent skill globally; never fails or blocks unattended runs. An explicit `installSkill` flag decides without prompting. */
export const offerGlobalSkillInstall = (
  output: OutputFormat,
  installSkill?: boolean,
) =>
  Effect.gen(function* () {
    if (installSkill === false) return;
    if (installSkill === true) {
      promptedThisRun = true;
      return yield* installAndReport;
    }
    const interactivity = yield* Interactivity;
    if (!(yield* interactivity.canPrompt(output)) || !notYetOffered()) return;
    promptedThisRun = true;
    const out = yield* Output;
    yield* out.log();
    const answer = yield* Effect.option(
      (yield* Prompt).confirm({
        message:
          "Install the bunny agent skill so AI coding tools (Claude Code, Cursor, Codex, ...) know how to use this CLI?",
        initial: true,
      }),
    );
    // An interrupted prompt is not an answer; the next login offers again.
    if (answer._tag === "None") return;
    if (!answer.value) {
      markOffered();
      return yield* out.dim(
        `You can install it any time with: ${INSTALL_COMMAND}`,
      );
    }
    yield* installAndReport;
  }).pipe(Effect.catchAllDefect(() => Effect.void));

function hasCredentials(): boolean {
  if (process.env.BUNNYNET_API_KEY) return true;
  const file = loadConfigFile();
  return Object.keys(file?.profiles ?? {}).length > 0;
}

/** One-time passive stderr hint for users who authenticated without `bunny login`; never throws or prompts. */
export function hintGlobalSkillInstall(): void {
  try {
    if (
      promptedThisRun ||
      !(process.stdin.isTTY && process.stdout.isTTY) ||
      !notYetOffered() ||
      !hasCredentials() ||
      isProjectSkillInstalled(process.cwd(), BUNNY_CLI_SKILL.name)
    ) {
      return;
    }
    markOffered();
    logger.dim(
      `\nTip: run \`${INSTALL_COMMAND}\` so AI coding tools (Claude Code, Cursor, Codex, ...) know how to use this CLI.`,
    );
  } catch {}
}
