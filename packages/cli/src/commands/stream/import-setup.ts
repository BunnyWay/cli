import {
  assertFolderSupported,
  type CredentialField,
  missingCredentials,
  parseSourceConfig,
  resolveSourceConfig,
  type SourcePlugin,
} from "@bunny.net/stream-import";
import { Effect, Redacted } from "effect";
import {
  deleteImportCredentials,
  getImportCredentials,
  setImportCredentials,
} from "@/config/index.ts";
import { bunny } from "@/core/colors.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import type { OutputFormat } from "@/core/types.ts";
import { extendToolContext, type ToolContext } from "@/tools/index.ts";
import {
  requireSource,
  SOURCE_IDS,
  SOURCES,
  SourceCredentialsError,
  StateHomeError,
  streamImportSources,
} from "@/tools/stream/index.ts";
import {
  canPrompt,
  fromLegacy,
  orRefuse,
  refuse,
  steered,
  syncOutput,
} from "./effect.ts";

/** Reword an import tool error whose hint names the tool context's env; undefined leaves the error as it is. */
export function cliImportError(error: unknown): Error | undefined {
  if (error instanceof StateHomeError)
    return new UserError(error.message, "Set XDG_STATE_HOME or HOME.");
  return undefined;
}

/** Run one tool call under its own spinner, which the tool's progress messages steer; tool errors are reworded for the CLI. */
export const withToolSpinner = <T>(
  ctx: ToolContext,
  text: string,
  fn: (ctx: ToolContext) => Promise<T>,
) =>
  steered(text, (relabel) =>
    fn(extendToolContext(ctx, { onProgress: relabel })).catch((error) => {
      throw cliImportError(error) ?? error;
    }),
  );

export interface SavedCredentials {
  /** The tool context with saved values filling the variables the environment leaves unset. */
  ctx: ToolContext;
  /** Per source, the saved values that were actually used. */
  used: Map<string, Record<string, string>>;
}

/** Layer the profile's saved import credentials under the real environment, which always wins. */
export function withSavedCredentials(
  ctx: ToolContext,
  profile: string,
): SavedCredentials {
  const env: Record<string, string> = {};
  const used = new Map<string, Record<string, string>>();
  for (const plugin of SOURCES) {
    const filled: Record<string, string> = {};
    for (const [name, value] of Object.entries(
      getImportCredentials(profile, plugin.id),
    )) {
      if (!ctx.env[name]) filled[name] = value;
    }
    if (Object.keys(filled).length === 0) continue;
    Object.assign(env, filled);
    used.set(plugin.id, filled);
  }

  return { ctx: extendToolContext(ctx, { env }), used };
}

/** After the source accepted them, offer to keep what was typed so later runs (and `--resume`) skip the prompts. */
export const offerToSaveCredentials = (
  plugin: SourcePlugin,
  entered: Record<string, string>,
  profile: string,
) =>
  Effect.gen(function* () {
    if (Object.keys(entered).length === 0) return;
    const prompt = yield* Prompt;
    const output = yield* Output;
    const save = yield* prompt.offer({
      message: `Save ${plugin.label} credentials for next time?`,
      initial: true,
    });
    if (!save) {
      const required = plugin.credentials.filter((f) => f.required);
      yield* output.dim(
        `Set ${required.map((f) => f.env).join(", ")} to skip these prompts next time.`,
      );
      return;
    }
    yield* fromLegacy(() =>
      setImportCredentials(profile, plugin.id, {
        ...getImportCredentials(profile, plugin.id),
        ...entered,
      }),
    );
    yield* output.success(
      `Saved ${plugin.label} credentials to the "${profile}" profile.`,
    );
  });

/** `--source` wins, then the only source whose credentials are all in the environment, then a picker. */
export const resolveImportSource = (
  ctx: ToolContext,
  requested: string | undefined,
  output: OutputFormat,
) =>
  Effect.gen(function* () {
    if (requested) return yield* fromLegacy(() => requireSource(requested));

    const sources = yield* fromLegacy(() =>
      streamImportSources.invoke(ctx, {}),
    );
    const ready = sources.filter((s) => s.readiness === "ready");
    const only = ready.length === 1 ? ready[0] : undefined;
    if (only) {
      const out = yield* Output;
      yield* out.info(
        `Importing from ${only.label}, the only source configured.`,
      );
      return yield* fromLegacy(() => requireSource(only.id));
    }

    if (!(yield* canPrompt(output))) {
      return yield* refuse(
        "No source selected.",
        `Pass --source <${SOURCE_IDS.join("|")}>.`,
      );
    }

    const prompt = yield* Prompt;
    const id = yield* prompt
      .select({
        message: "Where are the videos coming from?",
        choices: sources.map((source) => ({
          title:
            source.readiness === "ready"
              ? `${source.label} (configured)`
              : source.label,
          value: source.id,
        })),
      })
      .pipe(orRefuse("A source is required."));
    return yield* fromLegacy(() => requireSource(id));
  });

const promptCredential = (field: CredentialField) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const output = yield* Output;
    if (field.hint) yield* output.dim(`  ${field.hint}`);
    const message = `${field.label}:`;
    const value = field.secret
      ? Redacted.value(
          yield* prompt.password({ message }).pipe(orRefuse("Cancelled.")),
        )
      : yield* prompt
          .text({
            message,
            ...(field.default === undefined
              ? {}
              : { initial: String(field.default) }),
          })
          .pipe(orRefuse("Cancelled."));
    const trimmed = value.trim();
    if (trimmed) return trimmed;
    if (field.default !== undefined) return String(field.default);
    return yield* refuse(`${field.label} is required.`);
  });

const promptMissing = (
  plugin: SourcePlugin,
  env: ToolContext["env"],
  overrides: Record<string, string | number | undefined>,
) =>
  Effect.gen(function* () {
    const entered: Record<string, string> = {};
    const resolved = resolveSourceConfig(plugin, { env, overrides });
    if (missingCredentials(plugin, resolved).length === 0) return entered;
    const explicit = resolveSourceConfig(plugin, {
      env,
      overrides,
      includeDefaults: false,
    });
    const toPrompt = plugin.credentials.filter(
      (f) => f.required && explicit[f.key] === undefined,
    );
    // What is left is a bad combination of set values, which a prompt cannot fix.
    if (toPrompt.length === 0) return entered;

    const output = yield* Output;
    yield* output.log(bunny.bold(`${plugin.label} credentials`));
    for (const field of toPrompt) {
      entered[field.env] = yield* promptCredential(field);
    }
    return entered;
  });

/** Prompts, interactively, for required credentials that neither a flag nor the tool context's env sets; returns them as env overrides for this run only. */
export const promptSourceCredentials = (
  ctx: ToolContext,
  plugin: SourcePlugin,
  overrides: Record<string, string | number | undefined>,
  output: OutputFormat,
) =>
  Effect.gen(function* () {
    const { env } = ctx;
    const entered = (yield* canPrompt(output))
      ? yield* promptMissing(plugin, env, overrides)
      : {};
    // Validated here so a bad value fails with the CLI's wording rather than the tool's host-neutral one.
    yield* fromLegacy(() =>
      parseSourceConfig(
        plugin,
        resolveSourceConfig(plugin, { env: { ...env, ...entered }, overrides }),
      ),
    );
    return entered;
  });

export interface ImportSourceArgs {
  profile: string;
  source?: string;
  folder?: string;
  bucket?: string;
  prefix?: string;
  urlTtl?: number;
}

/** Settle the source and its credentials, then run one tool call with them; saved credentials the source rejects are dropped, and typed ones offered for saving once it accepts them. */
export const withImportSource = <T>(
  baseCtx: ToolContext,
  args: ImportSourceArgs,
  output: OutputFormat,
  spinnerText: string,
  fn: (ctx: ToolContext, plugin: SourcePlugin) => Promise<T>,
) =>
  Effect.gen(function* () {
    const saved = withSavedCredentials(baseCtx, args.profile);
    const plugin = yield* resolveImportSource(saved.ctx, args.source, output);
    if (!args.source)
      yield* fromLegacy(() => assertFolderSupported(plugin, args.folder));
    const usedSaved = saved.used.get(plugin.id) ?? {};
    const entered = yield* promptSourceCredentials(
      saved.ctx,
      plugin,
      {
        bucket: args.bucket,
        prefix: args.prefix,
        presignedUrlTtl: args.urlTtl,
      },
      output,
    );
    // Saved values travel in `env` alongside what was typed, layered over the base context.
    const env = { ...usedSaved, ...entered };
    const say = yield* syncOutput;
    const result = yield* steered(spinnerText, (relabel) =>
      fn(
        extendToolContext(baseCtx, { env, onProgress: relabel }),
        plugin,
      ).catch((error) => {
        // Timeouts and outages keep saved values; only a rejection drops them, so the next run prompts instead of failing the same way.
        if (
          Object.keys(usedSaved).length > 0 &&
          error instanceof SourceCredentialsError
        ) {
          deleteImportCredentials(args.profile, plugin.id);
          say.warn(
            `Removed the saved ${plugin.label} credentials. Run again to enter new ones.`,
          );
        }
        throw cliImportError(error) ?? error;
      }),
    );
    yield* offerToSaveCredentials(plugin, entered, args.profile);
    return { plugin, env, result };
  });
