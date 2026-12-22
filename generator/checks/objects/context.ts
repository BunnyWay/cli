import type { CommandMeta } from "@bunny.net/ir";
import type { Schema } from "../spec.ts";

/** What object checks read: the commands, and the merged spec's schemas for their models. */
export interface ObjectContext {
  readonly commands: ReadonlyArray<CommandMeta>;
  readonly schemas: Readonly<Record<string, Schema>>;
}
