/**
 * From the API's resources to a script: the anti-corruption layer.
 *
 * The wire shapes are the generated clients' Schemas, narrowed to what an
 * script reads. The mapping only renames and reshapes: it builds the script's
 * encoded form, and decoding that with `Script` applies the brands, types and
 * invariants. API quirks are named here, once:
 *
 * - `ScriptType` 1 is standalone, 2 middleware, 0 a DNS script.
 * - `CurrentReleaseId` is -1 when the script was never published.
 * - Nullable names and lists mean "none".
 * - A linked pull zone's `DefaultHostname` sometimes carries its scheme
 *   (`https://x.bunny.run`) and sometimes doesn't.
 * - The pull zone marks only its own `*.b-cdn.net` hostname as a system
 *   hostname, and says `IsSystemHostname: false` for the script's
 *   `*.bunny.run` default hostname. For the script, the default hostname is
 *   the system one; when the pull zone lists it, the pull zone's own
 *   `*.b-cdn.net` address is left out, so the script keeps one.
 */
import type {
  EdgeScriptCodeModel,
  EdgeScriptModel,
  EdgeScriptReleaseModel,
  ListEdgeScriptSecretsModel,
} from "@bunny.net/api-client-effect-v4-compute";
import type { PullZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { Effect, Option, Schema } from "effect";
import { InvalidObject, ObjectNotFound } from "../../kernel/errors.ts";
import { DeployedScript, Script, type ScriptKind, ScriptSummary } from "../model/script.ts";

/** An Edge Script as `scripts.get` and `scripts.list` answer. */
export type ScriptWire = EdgeScriptModel;

/** The resources a script is made of, as their read commands answer (`scripts.get`, `pullzones.get`, ...). */
export interface ScriptResources {
  readonly script: EdgeScriptModel;
  /** Only its hostnames are read. */
  readonly pullZone: Option.Option<Pick<PullZoneModel, "Hostnames">>;
  readonly secrets: ListEdgeScriptSecretsModel;
  readonly release: Option.Option<EdgeScriptReleaseModel>;
}

const OBJECT = "Edge Script";

/** Each kind as `ScriptType` names it: a standalone script is a "CDN" one. */
export const SCRIPT_TYPES: Readonly<Record<ScriptKind, string>> = {
  standalone: "CDN",
  middleware: "Middleware",
  dns: "DNS",
};

/** `ScriptType` to the business's words; a type this CLI doesn't know is none. */
export const kindOf = (scriptType: number | undefined): ScriptKind | undefined =>
  scriptType === 1 ? "standalone" : scriptType === 2 ? "middleware" : scriptType === 0 ? "dns" : undefined;

const text = (value: string | null | undefined) =>
  value === null || value === undefined || value === "" ? null : value;
const iso = (value: Date | undefined) =>
  value === undefined || Number.isNaN(value.getTime()) ? null : value.toISOString();
const positive = (value: number | undefined) => (value !== undefined && value > 0 ? value : null);
const bare = (host: string | null | undefined) =>
  text(host)
    ?.replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

/** The script's default hostname, as the script or its pull zone gives it, or any `*.bunny.run` one. */
const defaultHostname = (script: EdgeScriptModel) => {
  const named = bare(script.DefaultHostname) ?? bare(script.LinkedPullZones?.[0]?.DefaultHostname);

  return (host: string) => host === named || host.endsWith(".bunny.run");
};

/** Build the script from its resources, then decode it: anything that breaks the model fails here. */
export const scriptFromResources = (id: number, resources: ScriptResources) =>
  Effect.gen(function* () {
    const { script } = resources;
    const kind = kindOf(script.ScriptType);
    if (script.Deleted === true) return yield* new ObjectNotFound({ object: OBJECT, id, reason: "it was deleted" });
    if (!kind) return yield* new ObjectNotFound({ object: OBJECT, id, reason: "its type isn't one this CLI knows" });

    const isDefault = defaultHostname(script);
    const listed = Option.match(resources.pullZone, {
      onNone: () => [],
      onSome: (zone) => zone.Hostnames ?? [],
    });
    const hasDefault = listed.some((host) => isDefault(host.Value ?? ""));
    const hostnames = listed.filter(
      (host) => !(hasDefault && host.IsSystemHostname === true && !isDefault(host.Value ?? "")),
    );
    const encoded: typeof Script.Encoded = {
      id: script.Id ?? id,
      name: script.Name ?? "",
      kind,
      pullZone: positive(script.LinkedPullZones?.[0]?.Id),
      domains: hostnames.flatMap((host) =>
        text(host.Value)
          ? [
              {
                name: host.Value as string,
                system: host.IsSystemHostname === true || isDefault(host.Value as string),
                https: host.HasCertificate === true,
                forceSsl: host.ForceSSL === true,
              },
            ]
          : [],
      ),
      variables: (script.EdgeScriptVariables ?? []).flatMap((variable) =>
        text(variable.Name)
          ? [
              {
                name: variable.Name as string,
                required: variable.Required === true,
                value: text(variable.DefaultValue),
              },
            ]
          : [],
      ),
      secrets: (resources.secrets.Secrets ?? []).flatMap((secret) =>
        text(secret.Name) ? [secret.Name as string] : [],
      ),
      release: Option.match(resources.release, {
        onNone: () => null,
        onSome: (release) =>
          positive(release.Id) === null
            ? null
            : { id: release.Id as number, publishedAt: iso(release.DatePublished), note: text(release.Note) },
      }),
      updatedAt: iso(script.LastModified),
    };

    return yield* Schema.decodeUnknownEffect(Script)(encoded).pipe(
      Effect.mapError((error) => new InvalidObject({ object: OBJECT, id, issue: firstIssue(error.message) })),
    );
  });

/** A listing row, from the listing alone. */
export const summaryFromScript = (script: EdgeScriptModel) =>
  Effect.gen(function* () {
    const kind = kindOf(script.ScriptType);
    if (!kind || script.Deleted === true) return Option.none();
    const host = text(script.LinkedPullZones?.[0]?.DefaultHostname)?.replace(/^https?:\/\//, "");
    const encoded: typeof ScriptSummary.Encoded = {
      id: script.Id ?? 0,
      name: script.Name ?? "",
      kind,
      // System hostnames (`*.b-cdn.net`) always have a certificate.
      url: host ? `https://${host}` : null,
      live: positive(script.CurrentReleaseId) !== null,
    };

    return Option.some(
      yield* Schema.decodeUnknownEffect(ScriptSummary)(encoded).pipe(
        Effect.mapError(
          (error) => new InvalidObject({ object: OBJECT, id: script.Id, issue: firstIssue(error.message) }),
        ),
      ),
    );
  });

const firstIssue = (message: string) => message.split("\n").slice(0, 2).join(" ").trim();

/** What deploy reads of a script besides the script: its code and its secrets' names. */
export interface DeployedResources {
  readonly script: EdgeScriptModel;
  readonly code: Pick<EdgeScriptCodeModel, "Code">;
  readonly secrets: ListEdgeScriptSecretsModel;
}

/**
 * The script as deploy compares it. `pullZone` is whether one is linked;
 * a script just made says so itself (`linked`), since its answer may not list it yet.
 */
export const deployedScriptFromResources = (id: number, resources: DeployedResources, linked?: boolean) =>
  Effect.gen(function* () {
    const { script } = resources;
    const kind = kindOf(script.ScriptType);
    if (script.Deleted === true) return yield* new ObjectNotFound({ object: OBJECT, id, reason: "it was deleted" });
    if (!kind) return yield* new ObjectNotFound({ object: OBJECT, id, reason: "its type isn't one this CLI knows" });
    const host = bare(script.DefaultHostname);
    const encoded: typeof DeployedScript.Encoded = {
      id: script.Id ?? id,
      name: script.Name ?? "",
      kind,
      ...(host ? { url: `https://${host}` } : {}),
      pullZone: linked ?? (script.LinkedPullZones ?? []).length > 0,
      code: resources.code.Code ?? "",
      variables: (script.EdgeScriptVariables ?? []).flatMap((variable) =>
        text(variable.Name) ? [{ name: variable.Name as string, value: variable.DefaultValue ?? null }] : [],
      ),
      secrets: (resources.secrets.Secrets ?? []).flatMap((secret) =>
        text(secret.Name) ? [secret.Name as string] : [],
      ),
    };

    return yield* Schema.decodeUnknownEffect(DeployedScript)(encoded).pipe(
      Effect.mapError((error) => new InvalidObject({ object: OBJECT, id, issue: firstIssue(error.message) })),
    );
  });
