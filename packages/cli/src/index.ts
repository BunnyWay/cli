#!/usr/bin/env bun

import { hintGlobalSkillInstall } from "./commands/skills/offer.ts";
import { checkForUpdate } from "./core/update-check.ts";
import { runCli } from "./main.ts";

const args = process.argv.slice(2);
await runCli(args);
await checkForUpdate();
// Skills commands manage the skill explicitly, so the nudge would be noise there.
if (args[0] !== "skills") hintGlobalSkillInstall();
