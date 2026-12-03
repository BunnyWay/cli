import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryScriptCode } from "../../testing/memory/script-code.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type ScriptCodeSubject,
  scriptCodeContract,
} from "./script-code.contract.ts";
import { ScriptCode } from "./script-code.ts";

const world = { script: SEEDED.alpha, missing: SEEDED.missing };

runContract(scriptCodeContract, {
  "in memory": Effect.sync(
    (): ScriptCodeSubject => ({
      code: memoryScriptCode(seededAccount()),
      ...world,
    }),
  ),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): ScriptCodeSubject => ({
          code: Context.get(services, ScriptCode),
          ...world,
        }),
      ),
    ]),
  ),
});
