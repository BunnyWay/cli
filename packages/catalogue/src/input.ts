import { Schema } from "effect";

/** What the CLI parsed or the MCP client sent, keyed by wire name. */
export interface Invocation {
  readonly params: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

/** Input that doesn't decode: a missing parameter, an unknown enum name, a bad date, a name nothing has. */
export class CommandInputError extends Schema.TaggedError<CommandInputError>()("CommandInputError", {
  message: Schema.String,
  /** What to do about it: `Run \`bunny dns zones list\` to see them.` */
  hint: Schema.optionalKey(Schema.String),
}) {}
