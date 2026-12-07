import { Either, Option } from "effect";
import { configuredNameFrom } from "../project/domain/deploy-target.ts";
import type {
  ProjectRecordHow,
  TemplateRecords,
  TemplateRecordsBlock,
  TextJudged,
} from "../project/domain/recording.ts";
import { ScriptId } from "../script/domain/script.ts";

/**
 * A configuration format for the tests of `init`'s record, with nothing of
 * `bunny.jsonc`: the use cases know no format, only the functions they are
 * handed. A text is lines:
 *
 * - `[scripts]` is the section; `id=`, `name=`, `type=`, `zone=` (one per
 *   zone) and `binding=` are its keys;
 * - `version=missing` or `version=<other>` is a root with that version
 *   (a known one otherwise);
 * - the words `broken` (not an object), `invalid` (a section that does not
 *   decode), `not-object` (a section that is not an object) judge the text;
 * - `comment` (a comment beside an account key), `twice` (a key written
 *   twice), `scripts-twice` and `deep` block the strip, and `noted-name` is
 *   a comment beside the name;
 * - `no-room` is a text the insertion cannot be placed in.
 */
const lines = (text: string): ReadonlyArray<string> => text.split("\n");
const values = (text: string, key: string): ReadonlyArray<string> =>
  lines(text)
    .filter((line) => line.startsWith(`${key}=`))
    .map((line) => line.slice(key.length + 1));
const has = (text: string, word: string): boolean => lines(text).includes(word);

export type FormatWhy =
  | "broken"
  | "invalid"
  | "not-object"
  | `unreadable ${string}`;

export const judgeText = (text: string): TextJudged<FormatWhy> => {
  if (has(text, "broken")) return { kind: "unusable", why: "broken" };
  if (!has(text, "[scripts]")) {
    const [version] = values(text, "version");
    return {
      kind: "no-section",
      version:
        version === undefined
          ? "known"
          : version === "missing"
            ? "missing"
            : { unknown: version },
    };
  }
  if (has(text, "not-object")) {
    return { kind: "section-invalid", why: "not-object" };
  }
  if (
    has(text, "invalid") ||
    has(text, "twice") ||
    has(text, "scripts-twice")
  ) {
    return { kind: "section-invalid", why: "invalid" };
  }
  const [id] = values(text, "id");
  const [name] = values(text, "name");
  const [type] = values(text, "type");
  return {
    kind: "section",
    id: Option.map(Option.fromNullable(id), (value) =>
      ScriptId.make(Number(value)),
    ),
    name: Option.flatMap(Option.fromNullable(name), (value) =>
      Option.getRight(configuredNameFrom(value)),
    ),
    type: Option.flatMap(Option.fromNullable(type), (value) =>
      value === "standalone" || value === "middleware"
        ? Option.some(value)
        : Option.none(),
    ),
    listed: values(text, "zone"),
  };
};

export const recordsIn = (text: string): Option.Option<TemplateRecords> => {
  if (has(text, "broken")) return Option.none();
  if (has(text, "deep-throw"))
    throw new RangeError("Maximum call stack size exceeded");
  const blocked: Option.Option<TemplateRecordsBlock> = has(
    text,
    "scripts-twice",
  )
    ? Option.some({ kind: "scripts-twice" })
    : has(text, "twice")
      ? Option.some({
          kind: "key-twice",
          path: "scripts.main",
          key: Option.none(),
        })
      : has(text, "deep")
        ? Option.some({ kind: "too-deep" })
        : has(text, "comment")
          ? Option.some({ kind: "comment" })
          : Option.none();
  const zones = values(text, "zone");
  return Option.some({
    section: !has(text, "[scripts]")
      ? "absent"
      : has(text, "not-object")
        ? "not-object"
        : "object",
    ids: values(text, "id").map(Number),
    zoneLists: zones.length > 0 ? 1 : 0,
    zones: zones.length,
    bindings: values(text, "binding"),
    name: Option.fromNullable(values(text, "name").at(-1)),
    blocked,
    nameCommented: has(text, "noted-name"),
  });
};

export const strip = (
  text: string,
  keep: { readonly name: Option.Option<string> },
): Option.Option<string> => {
  const held = recordsIn(text);
  if (Option.exists(held, (records) => Option.isSome(records.blocked))) {
    return Option.none();
  }
  if (has(text, "not-object") || has(text, "strip-refuses")) {
    return Option.none();
  }
  const [name] = values(text, "name");
  const removesName = name !== undefined && !Option.contains(keep.name, name);
  if (removesName && has(text, "noted-name")) return Option.none();
  return Option.some(
    lines(text)
      .filter(
        (line) =>
          !line.startsWith("id=") &&
          !line.startsWith("zone=") &&
          !line.startsWith("binding=") &&
          !(removesName && line.startsWith("name=")),
      )
      .join("\n"),
  );
};

export const edit: ProjectRecordHow<FormatWhy>["edit"] = (text, record) => {
  const keys = [
    ...Option.toArray(Option.map(record.name, (name) => `name=${name}`)),
    ...Option.toArray(Option.map(record.type, (type) => `type=${type}`)),
  ];
  return Option.match(text, {
    onNone: () => Option.some(["new", "[scripts]", ...keys].join("\n")),
    onSome: (held) =>
      has(held, "no-room")
        ? Option.none()
        : Option.some(
            [
              held,
              ...(has(held, "[scripts]") ? [] : ["[scripts]"]),
              ...keys,
            ].join("\n"),
          ),
  });
};

export const recordsDecoded = (text: string): boolean => {
  const judged = judgeText(text);
  return (
    judged.kind === "section" &&
    (Option.isSome(judged.id) || judged.listed.length > 0)
  );
};

/** The whole format, as `recordProject` and `projectRecord` are handed it. */
export const PROJECT_FORMAT: ProjectRecordHow<FormatWhy> = {
  judge: judgeText,
  unreadable: (code) => `unreadable ${code}`,
  recordsIn,
  strip,
  edit,
  recordsDecoded,
};

/** A name as the section holds it, for the expectations. */
export const configured = (name: string) =>
  Either.getOrThrow(configuredNameFrom(name));
