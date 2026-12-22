/**
 * The command catalogue: the operations layer of the IR (`@bunny.net/ir`),
 * decoded through its Schema. Everything the CLI, the MCP server, `search`
 * and `schema` need to know about a command, without importing the client.
 * The matching `generated/operations.ts` maps each command id to the
 * typed client method that runs it.
 */
import type { CommandMeta, Operations } from "@bunny.net/ir";
import { ir } from "@bunny.net/ir/data";

export type {
  BodyMeta,
  ChoicesFrom,
  CommandMeta,
  FieldMeta,
  GroupMeta,
  JsonSchema,
  ParamMeta,
  PromptMeta,
  PromptsMeta,
  ResponseMeta,
  ScalarType,
  StateSource,
} from "@bunny.net/ir";
export { MAX_BODY_FIELDS, shownBodyFields } from "@bunny.net/ir";

/** The operations layer of the IR, plus which specs it came from. */
export type Catalogue = Operations & { readonly spec: { readonly name: string; readonly version: string } };

export const Catalogue: Catalogue = { spec: ir.spec, ...ir.operations };

export const findCommand = (idOrTool: string): CommandMeta | undefined =>
  Catalogue.commands.find(
    (command) => command.id === idOrTool || command.tool === idOrTool || command.path.join(" ") === idOrTool,
  );
