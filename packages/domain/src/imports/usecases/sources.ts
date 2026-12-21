/**
 * The sources a library can be imported from. A source is data (its label,
 * tag, hosts, how it authenticates: `SourceSpec`, from the overlay) plus a
 * small adapter (a file each, beside this one) that lists its videos and
 * finds one's download URL.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { StreamImportSourcesInput } from "../../generated/inputs.ts";
import type { ImportSources, SourceId, SourceSpec } from "../model.ts";
import type { Adapter, SourceInput } from "./adapter.ts";
import { brightcove } from "./brightcove.ts";
import { cloudflare } from "./cloudflare.ts";
import { jwplayer } from "./jwplayer.ts";
import { mux } from "./mux.ts";
import { s3 } from "./object-storage.ts";
import { vimeo } from "./vimeo.ts";
import { wistia } from "./wistia.ts";

export type { Adapter, SourceInput } from "./adapter.ts";
export type { SourceFailure } from "./http.ts";
export { type AwsCredentials, signS3 } from "./signing.ts";

/** The adapter for a source, from the run's input. */
export const adapterFor = (
  source: SourceId,
  spec: SourceSpec,
  input: SourceInput,
): Effect.Effect<Adapter, CommandInputError> => {
  switch (source) {
    case "vimeo":
      return vimeo(spec, input);
    case "s3":
      return s3(spec, input);
    case "mux":
      return mux(spec, input);
    case "wistia":
      return wistia(spec, input);
    case "cloudflare":
      return cloudflare(spec, input);
    case "jwplayer":
      return jwplayer(spec, input);
    case "brightcove":
      return brightcove(spec, input);
  }
};

/** A source's spec, by its id. */
export const specOf = (sources: Readonly<Record<string, SourceSpec>>, source: string) => {
  const spec = sources[source];
  return spec ? Effect.succeed(spec) : Effect.fail(new CommandInputError({ message: `Unknown source "${source}"` }));
};

/** `stream import sources`: the sources and the credentials each takes, from the IR. */
export const importSources = (
  sources: Readonly<Record<string, SourceSpec>>,
  fields: ReadonlyArray<{
    readonly source: string;
    readonly flag: string;
    readonly env: ReadonlyArray<string>;
    readonly secret: boolean;
    readonly required: boolean;
  }>,
  _input: StreamImportSourcesInput,
): Effect.Effect<ImportSources> =>
  Effect.succeed({
    sources: Object.entries(sources).map(([id, spec]) => ({
      id,
      label: spec.label,
      folders: spec.folders,
      tag: spec.tag,
      connect: `bunny stream import connect ${id} --name <name>`,
      credentials: fields
        .filter((field) => field.source === id)
        .map(({ flag, env, secret, required }) => ({ flag, env, secret, required })),
    })),
  });
