/** Vimeo: a token's videos, and its projects as folders, as `@bunny.net/stream-import-vimeo` reads them. */
import type { CommandInputError } from "@bunny.net/catalogue";
import { VimeoClient, VimeoSourceAdapter } from "@bunny.net/stream-import-vimeo";
import { Effect } from "effect";
import type { SourceSpec } from "../model.ts";
import { type Adapter, required, type SourceInput } from "./adapter.ts";
import { fromPackage } from "./packaged.ts";

const HINT = "Create a token at https://developer.vimeo.com/apps with the public, private and video_files scopes.";

export const vimeo = (spec: SourceSpec, input: SourceInput): Effect.Effect<Adapter, CommandInputError> =>
  Effect.map(required(input, "vimeoToken"), (accessToken) =>
    fromPackage(
      spec.label,
      HINT,
      (context) => new VimeoSourceAdapter(new VimeoClient({ accessToken }, context), context),
    ),
  );
