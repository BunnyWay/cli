import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest } from "@/core/manifest.ts";
import { refuse } from "../effect.ts";
import {
  createDnsScript,
  type EdgeScript,
  fetchDnsScript,
  fetchDnsScripts,
  publishScript,
  uploadCode,
} from "./api.ts";
import {
  type AnswerKind,
  DNS_SCRIPT_MANIFEST,
  type DnsScriptManifest,
  dnsScriptStarter,
} from "./constants.ts";

/** The directory's linked DNS script, if any. */
export const linkedScript = Effect.sync(() =>
  loadManifest<DnsScriptManifest>(DNS_SCRIPT_MANIFEST),
);

/** The account's DNS scripts, refused when there are none. */
export const someDnsScripts = Effect.gen(function* () {
  const scripts = yield* Progress.step("Fetching DNS scripts...")(
    fetchDnsScripts,
  );
  if (scripts.length === 0) {
    return yield* refuse(
      "No DNS scripts found.",
      "Create one with `bunny dns scripts create`.",
    );
  }
  return scripts;
});

export const scriptChoice = (script: EdgeScript) =>
  `${script.Name ?? "(unnamed)"} (${script.Id})`;

/** A DNS script ID: the one given, else the linked one, else picked; each checked to be a DNS script. */
export const resolveDnsScriptId = (
  id: number | undefined,
  action: string,
  interactive: boolean,
) =>
  Effect.gen(function* () {
    if (id !== undefined) {
      if (!Number.isFinite(id))
        return yield* refuse("DNS script ID must be a number.");
      yield* fetchDnsScript(id);
      return id;
    }
    const manifest = yield* linkedScript;
    if (manifest.id) {
      // A stale or hand-edited manifest can point at a non-DNS script.
      const script = yield* fetchDnsScript(manifest.id);
      const output = yield* Output;
      yield* output.dim(
        `Using linked DNS script ${script.Name ?? manifest.id}.`,
      );
      return manifest.id;
    }
    if (!interactive) {
      return yield* refuse(
        "No DNS script ID provided and none linked.",
        "Pass an ID, or link this directory with `bunny dns scripts link`.",
      );
    }
    const scripts = yield* someDnsScripts;
    const prompt = yield* Prompt;
    return yield* prompt.select({
      message: `DNS script to ${action}:`,
      choices: scripts
        .filter((script) => script.Id != null)
        .map((script) => ({
          title: scriptChoice(script),
          value: script.Id as number,
        })),
    });
  });

const CREATE_NEW = -1;

/**
 * Pick a DNS script, or create one seeded with starter code so the record it
 * backs is never dead: uploaded and published, answering with `starterKind`.
 */
export const pickOrCreateDnsScript = (
  opts: { starterKind?: AnswerKind; defaultName?: string } = {},
) =>
  Effect.gen(function* () {
    const scripts = yield* Progress.step("Fetching DNS scripts...")(
      fetchDnsScripts,
    );
    const prompt = yield* Prompt;
    const value = yield* prompt.select({
      message: "DNS script:",
      choices: [
        ...scripts
          .filter((script) => script.Id != null)
          .map((script) => ({
            title: scriptChoice(script),
            value: script.Id as number,
          })),
        { title: "+ Create a new DNS script", value: CREATE_NEW },
      ],
    });
    if (value !== CREATE_NEW) {
      const found = scripts.find((script) => script.Id === value);
      return { id: value, name: found?.Name ?? String(value) };
    }
    const name = yield* prompt.text({
      message: "New script name:",
      initial: opts.defaultName ?? "dns-script",
      validate: (typed) =>
        typed.trim() === "" ? "A script name is required." : true,
    });
    const created = yield* Progress.step(`Creating DNS script "${name}"...`)(
      Effect.gen(function* () {
        const made = yield* createDnsScript(name);
        yield* uploadCode(made.id, dnsScriptStarter(opts.starterKind));
        yield* publishScript(made.id);
        return made;
      }),
    );
    const output = yield* Output;
    yield* output.success(
      `Created DNS script "${created.name}" (${created.id}).`,
    );
    yield* output.dim(`  Edit locally: bunny dns scripts link ${created.id}`);
    return created;
  });
