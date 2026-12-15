import { Effect } from "effect";
import { list, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { formatTable } from "@/core/format.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import type { DnsZoneModel } from "../api.ts";
import { dns, refuse } from "../effect.ts";
import { selectZone } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";
import { type DnsPreset, findPreset, PRESETS } from "./presets.ts";
import {
  allFailed,
  reviewAndApply,
  type WriteRecordsResult,
  writeDocument,
} from "./write.ts";

interface PresetArgs {
  readonly name?: string;
  readonly domain?: string;
  readonly param?: ReadonlyArray<string>;
}

/** Repeated `--param key=value` flags as a lookup, blanks trimmed. */
const parseParamFlags = (flags: ReadonlyArray<string> | undefined) =>
  Effect.gen(function* () {
    const provided: Record<string, string> = {};
    for (const entry of flags ?? []) {
      const eq = entry.indexOf("=");
      if (eq === -1) {
        return yield* refuse(
          `Invalid --param "${entry}".`,
          "Use --param key=value (repeat for multiple values).",
        );
      }
      const key = entry.slice(0, eq).trim();
      if (key) provided[key] = entry.slice(eq + 1).trim();
    }
    return provided;
  });

/** Each value a preset needs, from flags first; the rest asked for in plain text, required otherwise. */
const gatherParams = (
  preset: DnsPreset,
  provided: Record<string, string>,
  interactive: boolean,
) =>
  Effect.gen(function* () {
    const params: Record<string, string> = {};
    for (const param of preset.params) {
      const supplied = provided[param.key]?.trim();
      if (supplied) {
        params[param.key] = supplied;
        continue;
      }
      if (!interactive) {
        if (!param.optional) {
          return yield* refuse(
            `Preset "${preset.id}" needs a value for "${param.key}".`,
            `Pass --param ${param.key}=<value> (${param.message}).`,
          );
        }
        continue;
      }
      const prompt = yield* Prompt;
      const value = yield* prompt.text({
        message: param.optional
          ? `${param.message} (blank to skip)`
          : param.message,
        ...(param.initial === undefined ? {} : { initial: param.initial }),
        validate: (typed) =>
          param.optional || typed.trim() !== ""
            ? true
            : `${param.message} is required.`,
      });
      if (value.trim()) params[param.key] = value.trim();
    }
    return params;
  });

/** Expand a preset, let the person review it in plain text, then write each record. */
export const applyPreset = (opts: {
  readonly zone: DnsZoneModel;
  readonly preset: DnsPreset;
  readonly output: OutputFormat;
  readonly provided?: Record<string, string>;
}) =>
  Effect.gen(function* () {
    const { zone, preset, output } = opts;
    const params = yield* gatherParams(
      preset,
      opts.provided ?? {},
      output === "text",
    );
    const records = preset.build({ domain: zone.Domain ?? "", params });
    if (records.length === 0)
      return yield* refuse("This preset produced no records to add.");
    return yield* reviewAndApply({
      zone,
      records,
      output,
      selectMessage: `Select records to add to ${zone.Domain}:`,
      spinnerLabel: `Applying ${preset.title}...`,
      successFor: (n) =>
        `Applied ${preset.title} to ${zone.Domain}: ${n} record(s) added.`,
    });
  });

/** The preset named, or one picked from the list grouped by category. */
export const pickAndApplyPreset = (opts: {
  readonly zone: DnsZoneModel;
  readonly output: OutputFormat;
  readonly name?: string;
  readonly provided?: Record<string, string>;
}) =>
  Effect.gen(function* () {
    let preset: DnsPreset | undefined;
    if (opts.name) {
      preset = findPreset(opts.name);
      if (!preset) {
        return yield* refuse(
          `Unknown preset "${opts.name}".`,
          `Run "bunny dns records preset" to choose from the list.`,
        );
      }
    } else {
      const prompt = yield* Prompt;
      const id = yield* prompt.select({
        message: "Choose a preset:",
        choices: PRESETS.map((t) => ({
          title: `${t.title}  ${t.category}`,
          description: t.description,
          value: t.id,
        })),
      });
      preset = findPreset(id);
    }
    if (!preset) return yield* refuse(`Unknown preset "${opts.name}".`);
    return yield* applyPreset({ ...opts, preset });
  });

type PresetResult =
  | { readonly kind: "list" }
  | { readonly kind: "applied"; readonly result: WriteRecordsResult };

const presetList = PRESETS.map(({ id, title, category, description }) => ({
  id,
  title,
  category,
  description,
}));

/** `bunny dns records preset`: a ready-made set of records, or the list of them. */
export const recordPresetLeaf = toLeaf(
  dns.nativeFlow<PresetArgs>()({
    command: "preset [name] [domain]",
    describe:
      "Add a preset set of DNS records (email providers, verification, ...).",
    examples: [
      ["$0 dns records preset", "Pick a preset interactively"],
      [
        "$0 dns records preset google-workspace example.com",
        "Apply a named preset",
      ],
      [
        "$0 dns records preset bluesky example.com --param did=did:plc:abc123",
        "Apply a preset non-interactively",
      ],
      ["$0 dns records preset list", "List available presets"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        if (args.name === "list") {
          if (args.output !== "json") {
            const output = yield* Output;
            yield* output.log(
              formatTable(
                ["Preset", "Category", "Description"],
                PRESETS.map((t) => [t.id, t.category, t.description]),
                args.output,
              ),
            );
          }
          return { kind: "list" } as PresetResult;
        }
        const provided = yield* parseParamFlags(args.param);
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const result = yield* pickAndApplyPreset({
          zone,
          output: args.output,
          ...(args.name ? { name: args.name } : {}),
          provided,
        });
        return { kind: "applied", result } as PresetResult;
      }),
    json: (result: PresetResult) =>
      result.kind === "list" ? presetList : writeDocument(result.result),
    exitCode: (result: PresetResult) =>
      result.kind === "applied" && allFailed(result.result) ? 1 : 0,
    errors: {},
  }),
  {
    positionals: {
      name: positional.string(
        "name",
        "Preset id (omit to pick interactively, or 'list' to list)",
      ),
      domain: DOMAIN_POSITIONAL,
    },
    flags: {
      param: {
        ...list.flag(
          "param",
          "Preset value as key=value (repeatable), e.g. --param did=did:plc:...",
        ),
        whole: true,
      },
    },
  },
);
