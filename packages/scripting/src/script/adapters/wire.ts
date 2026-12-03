import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Option, Schema } from "effect";
import {
  type Integration,
  isCreatable,
  kindWithCode,
  LinkedPullZoneId,
  type ListedScript,
  ReleaseId,
  type Script,
  ScriptId,
  ScriptNotFound,
  type ScriptOverview,
  type ScriptVariable,
  VariableId,
} from "../domain/script.ts";
import { instantOf } from "./wire-instant.ts";

/**
 * What this package needs an answer to hold, beyond what the spec asks:
 * the spec marks every field optional, and a script without an id or a
 * name is not one, nor is a linked pull zone without a hostname. An
 * answer that lacks them is drift.
 */
const absent = <A, I>(schema: Schema.Schema<A, I>) =>
  Schema.optional(Schema.NullOr(schema));

const WirePullZone = Schema.Struct({
  Id: LinkedPullZoneId,
  PullZoneName: Schema.String,
  DefaultHostname: Schema.String,
});

const WireIntegration = Schema.Struct({
  RepositorySettings: absent(
    Schema.Struct({
      Id: absent(Schema.Number),
      Name: absent(Schema.String),
      Private: Schema.optional(Schema.Boolean),
      TemplateUrl: absent(Schema.String),
    }),
  ),
  DeployConfiguration: absent(
    Schema.Struct({
      Branch: absent(Schema.String),
      InstallCommand: absent(Schema.String),
      BuildCommand: absent(Schema.String),
      EntryFile: absent(Schema.String),
      CreateWorkflow: Schema.optional(Schema.Boolean),
    }),
  ),
});

const WireOverview = Schema.Struct({
  Id: ScriptId,
  Name: Schema.String,
  ScriptType: Schema.Literal(0, 1, 2),
  LastModified: Schema.optional(Schema.ValidDateFromSelf),
  DefaultHostname: absent(Schema.String),
  SystemHostname: absent(Schema.String),
  // The API sends -1 for "none": a number that is not a release id is read as no release.
  CurrentReleaseId: Schema.optional(Schema.Number),
  LinkedPullZones: absent(Schema.Array(WirePullZone)),
  Integration: absent(WireIntegration),
  IntegrationId: absent(Schema.Number),
  RepositoryId: absent(Schema.Number),
  MonthlyCost: Schema.optional(Schema.Number),
  MonthlyRequestCount: Schema.optional(Schema.Number),
  MonthlyCpuTime: Schema.optional(Schema.Number),
});

const WireVariable = Schema.Struct({
  Id: VariableId,
  Name: Schema.String,
  Required: Schema.optional(Schema.Boolean),
  DefaultValue: absent(Schema.String),
});

export const WireScript = Schema.Struct({
  ...WireOverview.fields,
  EdgeScriptVariables: absent(Schema.Array(WireVariable)),
});

export const WireScripts = Schema.Array(WireOverview);

/** The integration exists when the script names one; its two parts come with it or not at all. */
const integrationOf = (
  wire: typeof WireOverview.Type,
): Option.Option<Integration> =>
  Option.map(Option.fromNullable(wire.IntegrationId), (id) => ({
    id,
    repositoryId: Option.fromNullable(wire.RepositoryId),
    repository: Option.map(
      Option.fromNullable(wire.Integration?.RepositorySettings),
      (repository) => ({
        id: Option.fromNullable(repository.Id),
        name: Option.fromNullable(repository.Name),
        private: repository.Private ?? false,
        templateUrl: Option.fromNullable(repository.TemplateUrl),
      }),
    ),
    deploy: Option.map(
      Option.fromNullable(wire.Integration?.DeployConfiguration),
      (deploy) => ({
        branch: Option.fromNullable(deploy.Branch),
        installCommand: Option.fromNullable(deploy.InstallCommand),
        buildCommand: Option.fromNullable(deploy.BuildCommand),
        entryFile: Option.fromNullable(deploy.EntryFile),
        createWorkflow: deploy.CreateWorkflow ?? false,
      }),
    ),
  }));

const overviewOf = (wire: typeof WireOverview.Type): ScriptOverview => ({
  id: wire.Id,
  name: wire.Name,
  kind: kindWithCode(wire.ScriptType),
  lastModified: instantOf(wire.LastModified),
  defaultHostname: Option.fromNullable(wire.DefaultHostname),
  systemHostname: Option.fromNullable(wire.SystemHostname),
  currentRelease: Schema.decodeUnknownOption(ReleaseId)(wire.CurrentReleaseId),
  pullZones: (wire.LinkedPullZones ?? []).map((zone) => ({
    id: zone.Id,
    name: zone.PullZoneName,
    hostname: zone.DefaultHostname,
  })),
  integration: integrationOf(wire),
  monthly: {
    requests: wire.MonthlyRequestCount ?? 0,
    cpuTimeMs: wire.MonthlyCpuTime ?? 0,
    cost: wire.MonthlyCost ?? 0,
  },
});

const variableOf = (wire: typeof WireVariable.Type): ScriptVariable => ({
  id: wire.Id,
  name: wire.Name,
  defaultValue: Option.fromNullable(wire.DefaultValue),
  required: wire.Required ?? false,
});

/** The scripts of a listing. One of a kind the listing was not asked for is left out, not refused. */
export const listedOf = (
  wire: typeof WireScripts.Type,
): ReadonlyArray<ListedScript> =>
  wire.map(overviewOf).flatMap((script) => {
    const { kind } = script;
    return isCreatable(kind) ? [{ ...script, kind }] : [];
  });

export const scriptOf = (wire: typeof WireScript.Type): Script => ({
  ...overviewOf(wire),
  variables: (wire.EdgeScriptVariables ?? []).map(variableOf),
});

/** The API has no script with this id: its 404 is the domain's `ScriptNotFound`, with the field the API named. Any other rejection stays what it is. */
export const missingScript =
  (id: ScriptId) =>
  <A, R>(
    effect: Effect.Effect<A, RemoteFailure, R>,
  ): Effect.Effect<A, RemoteFailure | ScriptNotFound, R> =>
    Effect.catchIf(
      effect,
      // A plain predicate, not a refinement: a refinement would take every rejection out of the channel.
      (failure): boolean =>
        failure._tag === "ApiRejected" && failure.status === 404,
      (failure) =>
        Effect.fail(
          new ScriptNotFound({
            id,
            ...(failure._tag === "ApiRejected" && failure.field !== undefined
              ? { field: failure.field }
              : {}),
          }),
        ),
    );

/**
 * Whether an answer the client did not accept is the API saying yes in its
 * own way: a 2xx of a status the spec does not declare, whose body is JSON
 * or empty, or a 2xx of a declared status whose body, JSON or absent, is
 * not what the spec describes.
 *
 * A body that is text is not the API's yes: a proxy's page, or JSON cut
 * short, says nothing about the write. Under an undeclared status the client
 * hands such a body over as text and it stays a drift, refused here; under a
 * declared status that carries JSON, a body that does not parse never gets
 * this far, since the kit reports it as a garbled answer.
 */
const isUndeclaredSuccess = (failure: { readonly _tag: string }): boolean => {
  if (failure._tag !== "ApiDrift") return false;
  if (!("status" in failure) || typeof failure.status !== "number") {
    return false;
  }
  if (failure.status < 200 || failure.status >= 300) return false;
  const cause: unknown = "cause" in failure ? failure.cause : undefined;
  if (typeof cause !== "object" || cause === null || !("_tag" in cause)) {
    return false;
  }
  // A declared status whose body, parsed or absent, does not fit its schema.
  if (cause._tag === "BunnyDecodeError") return true;
  return (
    cause._tag === "BunnyUnexpectedStatusError" &&
    "body" in cause &&
    typeof cause.body !== "string"
  );
};

/**
 * A write whose answer is not read is done on any 2xx the API sends. The
 * generated operations declare one success status each (204 for a delete),
 * and the runtime reports another as an answer it does not expect; but the
 * write has happened by then, and reporting a failure would send the person
 * to do it again. Recorded on staging and on production: 204. The same
 * holds for a body the client decodes and does not need: an upsert answers
 * 200 with the entry it created, and nothing here reads it.
 *
 * This is the one place an adapter looks inside a drift's cause, and only
 * at the kind of its body: a 2xx that carries text is left a failure, since
 * a proxy answers 200 with a page for a request that never reached the API.
 */
export const doneOnAnySuccess = <E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<unknown, E, R>,
): Effect.Effect<void, E, R> =>
  Effect.asVoid(Effect.catchIf(effect, isUndeclaredSuccess, () => Effect.void));
