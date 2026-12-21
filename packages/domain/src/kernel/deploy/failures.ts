/** Everything that becomes a `DeployError`: an action's failure, and a Schema that doesn't decode. */
import { type ApiError, describeFailure, pathsOf } from "@bunny.net/catalogue";
import { Effect, Schema } from "effect";
import type { DomainFailure } from "../business-object.ts";
import { DeployError } from "../errors.ts";
import type { DeployObject } from "../from-ir.ts";

/** The first line of a failure, as people read it: the API's own reason, or the object's. */
const messageOf = (error: DomainFailure): string =>
  error._tag === "ObjectNotFound" || error._tag === "InvalidObject" || error._tag === "Incomplete"
    ? error.message
    : describeFailure(error as ApiError).message;

export const failWith = (resource: string) => (error: DomainFailure) =>
  new DeployError({ resource, message: messageOf(error) });

/** Decode an action's input: each field that's wrong with its problem, else its rules' message. */
export const decodeInput = (resource: string, schema: Schema.Top, input: unknown) =>
  Schema.decodeUnknownEffect(schema as Schema.Decoder<unknown>)(input).pipe(
    Effect.mapError(
      (error) => new DeployError({ resource, message: pathsOf(error, true) ?? error.message.split("\n")[0] ?? "" }),
    ),
  );

export const encodeDocument = (resource: string, object: DeployObject, value: unknown) =>
  Schema.encodeUnknownEffect(object.document as Schema.Codec<unknown, unknown>)(value).pipe(
    Effect.mapError((error) => new DeployError({ resource, message: error.message.split("\n")[0] ?? "" })),
  );

export const decodeId = (resource: string, object: DeployObject, id: unknown) =>
  Schema.decodeUnknownEffect(object.object.id.schema as Schema.Decoder<unknown>)(id).pipe(
    Effect.mapError(
      () => new DeployError({ resource, message: `id ${String(id)} isn't a valid ${object.object.singular} id` }),
    ),
  );
