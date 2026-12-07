import { Data, Option, Schema } from "effect";
import {
  type CreatableKind,
  codeOfKind,
  ScriptId,
  type ScriptSummary,
} from "../../script/domain/script.ts";

/** The file, in a project's state directory, that links the directory to a script. */
export const SCRIPT_LINK_FILE = "script.json";

/** Neither an id nor a linked directory says which script is meant. */
export class NoLinkedScript extends Data.TaggedError("NoLinkedScript") {}

/**
 * The link file beside a project's configuration is there and cannot be
 * used: it is not a plain file in a plain state directory, or the system
 * refused to read it. It is never read as "no link": whether it names a
 * script is not known.
 */
export class ScriptLinkUnusable extends Data.TaggedError("ScriptLinkUnusable")<{
  /** The link file. Absolute here; whoever words it makes it relative. */
  readonly link: string;
  /** The configuration file it is beside. Absolute likewise. */
  readonly path: string;
  readonly reason: LinkRefusal;
}> {}

/** Why a link file was not read or not removed: the system's code, or which check of a plain file it failed. */
export type LinkRefusal =
  | { readonly kind: "unavailable"; readonly code: string }
  | {
      readonly kind: "not-plain";
      readonly why: "link" | "directory-link" | "not-file" | "too-long";
    };

// The CLI writes the id as a number. A file edited by hand may hold it as text, which the old stack sent as it was:
// read when it is digits and nothing else, so no other spelling of a number (`0x10`, `1e3`, ` 7 `) names a script.
const DigitsOnly = Schema.String.pipe(Schema.pattern(/^[1-9][0-9]*$/));
const LinkedId = Schema.parseJson(
  Schema.Struct({
    id: Schema.Union(
      ScriptId,
      Schema.compose(
        Schema.compose(DigitsOnly, Schema.NumberFromString),
        ScriptId,
      ),
    ),
  }),
);

/**
 * The script a link file names. None when the text names no script: it is
 * not JSON, or its id is not one a script can have. A link file that names
 * no script reads as no link, so the command goes on as in a directory
 * that was never linked.
 */
export const linkedScriptId = (text: string): Option.Option<ScriptId> =>
  Option.map(Schema.decodeUnknownOption(LinkedId)(text), (link) => link.id);

/** The link file for a script. The kind is stored as the API's number: link files written by earlier versions hold it that way, and commands on the old stack still read it. */
export const linkFileFor = (script: ScriptSummary): string =>
  `${JSON.stringify(
    { id: script.id, name: script.name, scriptType: codeOfKind(script.kind) },
    null,
    2,
  )}\n`;

/**
 * The link file of a project whose script does not exist yet: the kind
 * alone, as the API's number, which is what `rememberedKind` reads back.
 */
export const linkFileForKind = (kind: CreatableKind): string =>
  `${JSON.stringify({ scriptType: codeOfKind(kind) }, null, 2)}\n`;

/** A link file as loosely as the commands that run before a script exists read it: any JSON object, else nothing. */
const fieldsOf = (text: string): Readonly<Record<string, unknown>> => {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? { ...parsed } : {};
  } catch {
    return {};
  }
};

/**
 * The kind a link file remembers for a script that does not exist yet:
 * `init` writes it before anything is created, and `create` takes it as
 * the default. None unless the file holds the API's number for one of the
 * two kinds this family creates, as a number.
 */
export const rememberedKind = (text: string): Option.Option<CreatableKind> => {
  const { scriptType } = fieldsOf(text);
  if (scriptType === codeOfKind("standalone")) return Option.some("standalone");
  if (scriptType === codeOfKind("middleware")) return Option.some("middleware");
  return Option.none();
};

/**
 * What to call the script a link file already points at, when it is not
 * `script`: its name, else its id. None when the file links nothing, or
 * links `script` itself. For the question asked before a link is replaced.
 */
export const linkedElsewhere = (
  text: string,
  script: ScriptId,
): Option.Option<string> => {
  const { id, name } = fieldsOf(text);
  // The file's script as every other command reads it: an id written as text of digits is that script too.
  const same = Option.contains(linkedScriptId(text), script);
  // Loosely beyond that: any id that is there counts as a link to something, whatever its form.
  return id && !same ? Option.some(String(name ?? id)) : Option.none();
};
