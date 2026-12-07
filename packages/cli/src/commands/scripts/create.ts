import { basename, isAbsolute, relative, resolve } from "node:path";
import {
  CURRENT_VERSION,
  decodeScriptsConfig,
  KNOWN_VERSIONS,
  scriptsRootOf,
  withCreatedScript,
} from "@bunny.net/config";
import {
  PROJECT_CONFIG_FILE,
  Progress,
  ProjectConfig,
  type ProjectConfigFile,
  type ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  type CreatedHere,
  type CreationFacts,
  type CreationRecordHow,
  type CreationRefusal,
  type CreationUnpreparable,
  type CreationWritten,
  type FileHere,
  type LinkRefusal,
  type LinkThatCounts,
  linkedZoneOf,
  linkFileText,
  linkTextBeside,
  type NewScript,
  NewScriptNotRecorded,
  nearestLinkFile,
  prepareCreationRecord,
  pullZoneNamed,
  recordCreatedHere,
  rememberedKind,
  type Script,
  type ScriptCreationUnread,
  type ScriptId,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import {
  addHostname,
  type DomainName,
  domainNameFrom,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import { SCHEMA_REF } from "@/core/bunny-config.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { formatKeyValue } from "@/core/format.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { offerToOpen } from "./browser-offer.ts";
import { creationMayHaveHappened } from "./deploy.ts";
import { createdDocument, kindLabel } from "./documents.ts";
import {
  addedButUnreadMessage,
  setupFailureMessage,
  setupHostname,
} from "./domains/flow.ts";
import { failureMessage, scripts } from "./family.ts";
import { askKind, kindNamed } from "./kind-question.ts";
import {
  issueLine,
  printableKey,
  ScriptsConfigInvalid,
  scriptsConfigErrors,
  scriptsSectionIn,
} from "./project-config.ts";
import { linkNotRemovedLine, linkRefusalText } from "./project-script.ts";
import {
  linkedZoneNotAddedLine,
  putBackWith,
  putBackWithKeys,
  wroteCreatedLine,
} from "./recording-lines.ts";
import {
  type FlagGivenTwice,
  flagGivenTwiceError,
  type TextFlag,
  textFlag,
} from "./text-flag.ts";

const COMMAND = "create [name]";
const DESCRIPTION = "Create a new Edge Script on bunny.net.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION =
  "Script name (default: scripts.name of bunny.jsonc, else the directory's name)";
const ARG_TYPE = "type";
const ARG_TYPE_DESCRIPTION =
  "Script type: standalone or middleware (default: scripts.type of bunny.jsonc, else the type .bunny/script.json remembers; asked in a terminal)";
const ARG_PULL_ZONE = "pull-zone";
const ARG_PULL_ZONE_DESCRIPTION =
  "Create a linked pull zone (default: true). Use --no-pull-zone to skip.";
const ARG_PULL_ZONE_NAME = "pull-zone-name";
const ARG_PULL_ZONE_NAME_DESCRIPTION = "Name for the linked pull zone";
const ARG_LINK = "link";
const ARG_LINK_DESCRIPTION =
  "Record the new script in this directory's bunny.jsonc (default: true). Use --no-link to skip.";
const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION =
  "Add a custom domain to the new script's pull zone (prompted when interactive)";

export interface CreateArgs {
  [ARG_NAME]?: TextFlag;
  [ARG_TYPE]?: TextFlag;
  [ARG_PULL_ZONE]?: boolean;
  [ARG_PULL_ZONE_NAME]?: TextFlag;
  [ARG_LINK]?: boolean;
  [ARG_DOMAIN]?: TextFlag;
}

/** The script has no name: none was given and the directory's is empty. */
export class ScriptNameRequired extends Data.TaggedError(
  "ScriptNameRequired",
) {}

/** `--domain` was given with `--no-pull-zone`: a custom domain is a hostname of the script's pull zone. */
export class DomainNeedsPullZone extends Data.TaggedError(
  "DomainNeedsPullZone",
) {}

/** No flag, no section, no link file and no answer says which kind of script to create. */
export class ScriptTypeRequired extends Data.TaggedError(
  "ScriptTypeRequired",
) {}

/** Why the working directory's `bunny.jsonc` cannot be used, as `create` found it. */
export type ConfigUnusable =
  /** The system refused the read, with its code. */
  | { readonly kind: "unreadable"; readonly code: string }
  /** No JSON value: empty, or only white space and comments. */
  | { readonly kind: "blank" }
  /** Not a JSONC object, or a section that does not decode: the family's own failure, worded once. */
  | { readonly kind: "invalid"; readonly failure: ScriptsConfigInvalid };

/**
 * Why `create` records nothing in this directory, and so creates nothing:
 * the rule's refusals and the preparation's, each with the paths as the
 * person reads them from where they are.
 */
export type CreateRefusal =
  | {
      readonly kind: "link-unusable";
      readonly link: string;
      readonly reason: LinkRefusal;
    }
  | {
      readonly kind: "linked-elsewhere";
      readonly link: string;
      readonly id: ScriptId;
    }
  | {
      readonly kind: "unusable";
      readonly path: string;
      readonly why: ConfigUnusable;
    }
  | {
      readonly kind: "names-a-script";
      readonly path: string;
      readonly id: ScriptId;
    }
  | {
      readonly kind: "version";
      readonly path: string;
      /** The file's own value, none when it has no `version`: printed escaped when it is text, and as a fixed word otherwise. */
      readonly found: Option.Option<unknown>;
    }
  | {
      readonly kind: "cannot-take";
      readonly path: string;
      readonly why: Extract<
        CreationUnpreparable,
        { readonly kind: "cannot-take" }
      >["why"];
    }
  /** No file here, and none can be made in the working directory, with the system's code. The directory is never printed: it is the one the person is in. */
  | { readonly kind: "cannot-create"; readonly code: string };

/**
 * `create` would record the new script in this directory and cannot, or
 * the directory is another script's: found out before anything is asked,
 * before the login is looked at and before anything is sent. Nothing was
 * created. A tag of `create`'s own: the family words the failures it is
 * made from in its own way, with remedies `create` does not offer.
 */
export class CreateRefused extends Data.TaggedError("CreateRefused")<{
  readonly reason: CreateRefusal;
}> {}

/** How a new script is written into a `bunny.jsonc` and read back from one: the config package's edit and its decoder, in the model's terms. */
const CREATION_RECORD: CreationRecordHow = {
  edit: (text, written) =>
    Option.fromNullable(
      withCreatedScript(Option.getOrUndefined(text), {
        schema: SCHEMA_REF,
        id: written.id,
        ...Option.match(written.name, {
          onNone: () => ({}),
          onSome: (name) => ({ name }),
        }),
        ...Option.match(written.type, {
          onNone: () => ({}),
          onSome: (type) => ({ type }),
        }),
        ...Option.match(written.zone, {
          onNone: () => ({}),
          onSome: (zone) => ({
            zone: Option.match(zone.name, {
              onNone: () => ({ id: zone.id }),
              onSome: (name) => ({ id: zone.id, name }),
            }),
          }),
        }),
      }),
    ),
  keysIn: (text) => {
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config") return Option.none();
    const { id, name, type, pullZones } = decoded.value;
    return Option.some({
      id: id === undefined ? Option.none() : scriptIdFrom(id),
      name: name !== undefined,
      type: type !== undefined,
      zones: (pullZones ?? []).length,
    });
  },
};

/** A path as the person reads it from the working directory. One that is not absolute is a bare name already: the working directory was gone when it was made. */
const shownFrom = (from: string, path: string): string =>
  isAbsolute(path) ? relative(from, path) : path;

/** The working directory's `bunny.jsonc` as the rule takes it, from the file as it was read. */
const fileHere = (
  file: ProjectConfigFile,
  path: string,
): FileHere<ConfigUnusable, ProjectConfigFile> => {
  const root = scriptsRootOf(file.text);
  switch (root.kind) {
    case "blank":
      return { kind: "unusable", why: { kind: "blank" } };
    case "invalid":
      return {
        kind: "unusable",
        why: {
          kind: "invalid",
          // The decoder reads the root as this reader does, so the failure is its own. The issue is worded here where the two differ: a `version` nested too deep to walk, in a file with no section, which the decoder does not judge.
          failure: Either.match(scriptsSectionIn(file.text, path), {
            onLeft: (failure) => failure,
            onRight: () =>
              new ScriptsConfigInvalid({
                path,
                of: "file",
                issues: [issueLine(root.issue)],
              }),
          }),
        },
      };
    case "object": {
      const section = scriptsSectionIn(file.text, path);
      if (Either.isLeft(section)) {
        return {
          kind: "section-invalid",
          why: { kind: "invalid", failure: section.left },
        };
      }
      return Option.match(section.right, {
        onNone: () => ({
          kind: "no-section" as const,
          file,
          version: root.version,
        }),
        onSome: ({ decoded, project }) => ({
          kind: "section" as const,
          file,
          id: project.id,
          name: project.name,
          type: project.kind,
          listed: decoded.pullZones ?? [],
        }),
      });
    }
  }
};

/** Whether the file here has a `scripts` section, one that decodes or not: the link that counts is then the one beside it. A declared answer, so a kind of file with no case does not compile. */
const hasSection = (
  file: FileHere<ConfigUnusable, ProjectConfigFile>,
): boolean => {
  switch (file.kind) {
    case "section":
    case "section-invalid":
      return true;
    case "absent":
    case "unusable":
    case "no-section":
      return false;
  }
};

/** What `create` found in the working directory before anything else was done, with the paths its lines print. */
interface Gathered {
  readonly facts: Pick<
    CreationFacts<ConfigUnusable, ProjectConfigFile>,
    "file" | "link"
  >;
  /** The working directory, absolute. */
  readonly from: string;
  /** The working directory's `bunny.jsonc`, as the person reads it. */
  readonly path: string;
  /** The link that counts, as the person reads it; none when no link was looked up. */
  readonly link: Option.Option<string>;
  /** A `bunny.jsonc` above the working directory, as the person reads it, looked for only when none is here: once `create` has made its own file, that one is no longer the nearest. */
  readonly above: Option.Option<string>;
}

/**
 * The facts `creationRecord` is asked with, gathered once.
 *
 * - **The file** is the working directory's own, never one above.
 * - **The link that counts** is the family's: where the file here has a
 *   `scripts` section, only the link beside it, and only as a plain file;
 *   otherwise the nearest link above. It is read once, as text. A file
 *   that cannot say whether it has a section has no link to look up: its
 *   own row of the rule answers.
 * - **A `bunny.jsonc` above** is looked for only when none is here, and
 *   only to say that it is no longer used. One that cannot be read says
 *   nothing and refuses nothing.
 *
 * Nothing here fails: what cannot be read is a fact, and the rule refuses
 * on it. The error channel is `never` on purpose.
 */
const gathered: Effect.Effect<
  Gathered,
  never,
  ProjectConfig | ProjectDirectory
> = Effect.gen(function* () {
  const config = yield* ProjectConfig;
  const from = yield* config.directory();
  const path = PROJECT_CONFIG_FILE;
  const found = yield* Effect.either(config.readHere());

  let file: FileHere<ConfigUnusable, ProjectConfigFile>;
  let beside = Option.none<ProjectConfigFile>();
  let above = Option.none<string>();
  if (Either.isLeft(found)) {
    file = {
      kind: "unusable",
      why: { kind: "unreadable", code: found.left.code },
    };
  } else if (Option.isNone(found.right)) {
    file = { kind: "absent" };
    above = yield* config.read().pipe(
      Effect.map(Option.map((nearest) => shownFrom(from, nearest.path))),
      Effect.orElseSucceed(() => Option.none<string>()),
    );
  } else {
    file = fileHere(found.right.value, path);
    if (hasSection(file)) beside = found.right;
  }

  let counts: LinkThatCounts;
  let link: Option.Option<string>;
  if (file.kind === "unusable") {
    counts = { kind: "none" };
    link = Option.none();
  } else if (Option.isSome(beside)) {
    const read = yield* Effect.either(linkTextBeside(beside.value));
    if (Either.isLeft(read)) {
      counts = { kind: "unusable", reason: read.left.reason };
      link = Option.some(shownFrom(from, read.left.link));
    } else {
      counts = Option.match(read.right.text, {
        onNone: () => ({ kind: "none" }) as const,
        // The link beside the file here: the working directory's own.
        onSome: (text) => ({ kind: "read", text, beside: true }) as const,
      });
      link = Option.some(shownFrom(from, read.right.site.link));
    }
  } else {
    const read = yield* Effect.either(nearestLinkFile);
    if (Either.isLeft(read)) {
      counts = {
        kind: "unusable",
        reason: { kind: "unavailable", code: read.left.code },
      };
      link = Option.some(shownFrom(from, read.left.path));
    } else {
      const { root } = read.right;
      counts = Option.match(read.right.text, {
        onNone: () => ({ kind: "none" }) as const,
        // The nearest link is beside the file that is or will be here only when its directory is the working directory; one above is never touched.
        onSome: (text) =>
          ({ kind: "read", text, beside: root === from }) as const,
      });
      link = Option.some(shownFrom(from, read.right.path));
    }
  }
  return { facts: { file, link: counts }, from, path, link, above };
});

/** A refusal of the rule or of the preparation, with the paths the person reads. */
const refusalOf = (
  refused: CreationRefusal<ConfigUnusable> | CreationUnpreparable,
  here: Gathered,
): CreateRefusal => {
  // A link refusal comes only of a link that was looked up, so its path is there; the name is the fallback of a branch that cannot be taken.
  const link = Option.getOrElse(here.link, () => ".bunny/script.json");
  switch (refused.kind) {
    case "link-unusable":
      return { kind: "link-unusable", link, reason: refused.reason };
    case "linked-elsewhere":
      return { kind: "linked-elsewhere", link, id: refused.id };
    case "unusable":
      return { kind: "unusable", path: here.path, why: refused.why };
    case "names-a-script":
      return { kind: "names-a-script", path: here.path, id: refused.id };
    case "version":
      return { kind: "version", path: here.path, found: refused.found };
    case "cannot-take":
      return {
        kind: "cannot-take",
        path: shownFrom(here.from, refused.path),
        why: refused.why,
      };
    case "cannot-create":
      return { kind: "cannot-create", code: refused.code };
  }
};

/** One zone as a `pullZones` entry, on one line. */
const zoneEntryText = (
  zone: Option.Option.Value<CreationWritten["zone"]>,
): string =>
  Option.match(zone.name, {
    onNone: () => `{ "id": ${zone.id} }`,
    onSome: (name) => `{ "id": ${zone.id}, "name": ${JSON.stringify(name)} }`,
  });

/** The keys a new script was to be written with, each with its value as JSON writes it, in the order the file has them. */
const writtenKeys = (written: CreationWritten): ReadonlyArray<string> => [
  `"id": ${written.id}`,
  ...Option.match(written.name, {
    onNone: () => [],
    onSome: (name) => [`"name": ${JSON.stringify(name)}`],
  }),
  ...Option.match(written.type, {
    onNone: () => [],
    onSome: (type) => [`"type": ${JSON.stringify(type)}`],
  }),
  ...Option.match(written.zone, {
    onNone: () => [],
    onSome: (zone) => [`"pullZones": [${zoneEntryText(zone)}]`],
  }),
];

/** The section a new script was to be written as, on one line. */
const writtenSection = (written: CreationWritten): string =>
  `"scripts": { ${writtenKeys(written).join(", ")} }`;

/** The whole file a new script was to be written as, on one line. */
const writtenFile = (written: CreationWritten): string =>
  `{ "$schema": ${JSON.stringify(SCHEMA_REF)}, "version": ${JSON.stringify(CURRENT_VERSION)}, ${writtenSection(written)} }`;

/**
 * The warning for a script that exists and is not in `bunny.jsonc`, by why
 * the write was not made and by what was to be written: a whole file, a
 * section, or keys of a section. What it gives to paste is built from the
 * values the write was made with, as JSON writes them.
 */
const notRecordedLine = (
  failure: NewScriptNotRecorded,
  path: string,
): string => {
  const { reason, planned } = failure;
  const created = `Script ${printableKey(failure.scriptName)} (${failure.id}) was created, and`;
  const setId = `Set scripts.id to ${failure.id} in it`;
  // The zone that was to be written, as a list to set beside the id.
  const andZone = Option.match(planned.written.zone, {
    onNone: () => "",
    onSome: (zone) => `, and "pullZones": [{ "id": ${zone.id} }]`,
  });
  switch (reason.kind) {
    case "has-id":
      return `${created} ${path} names script ${reason.found} now, and was left as it is. Script ${failure.id} is recorded nowhere: if it is not wanted, delete it with \`bunny scripts delete ${failure.id}\`.`;
    // The list is to be set only where the file as it now stands is known to list no zone: entries written meanwhile are someone's, and nothing here says to set a list over them.
    case "changed":
      return `${created} ${path} changed during the creation. ${setId}${
        Option.contains(reason.zones, 0) ? andZone : ""
      }.`;
    // The file exists and is someone else's: it is not to be written over with a whole file.
    case "appeared":
      return `${created} ${path} was not written: a file of that name appeared during the creation and was left as it is. ${setId}${andZone}.`;
    case "unavailable": {
      const notWritten = `${created} ${path} was not written (${reason.code}).`;
      switch (planned.row) {
        // The file is opened before it is written: a write cut short leaves it there, empty or in part, and it is then to be replaced whole.
        case "new-file":
          return `${created} ${path} may be there, incomplete (${reason.code}). Replace it with: ${writtenFile(planned.written)}`;
        case "add-section":
          return `${notWritten} Add to it: ${writtenSection(planned.written)}`;
        case "fill-section":
          return `${notWritten} Add to its scripts section: ${writtenKeys(planned.written).join(", ")}`;
      }
      break;
    }
    // Nothing has the name any more: where a file was there, it is to be put back, and nothing is to be added to what is gone.
    case "gone":
      switch (planned.row) {
        case "new-file":
          return `${created} ${path} was not written (the directory is no longer there). Write it with: ${writtenFile(planned.written)}`;
        case "add-section":
          return `${created} ${path} was not written (the file is no longer there). ${putBackWith(path, writtenSection(planned.written))}`;
        case "fill-section":
          return `${created} ${path} was not written (the file is no longer there). ${putBackWithKeys(path, writtenKeys(planned.written).join(", "))}.`;
      }
  }
};

/** The warnings of a script that is recorded, from what the use case answered, in order: a key the file keeps with another value, a name left out, a zone left alone, a link that could not be removed, and a file above that is no longer the nearest. */
const recordedWarnings = (
  here: CreatedHere,
  kind: CreatableKind,
  paths: Gathered,
): ReadonlyArray<string> => {
  const path = shownFrom(paths.from, here.path);
  // Each fate is read by a function with a declared answer, so a kind with no case does not compile.
  const nameLines = (): ReadonlyArray<string> => {
    switch (here.name.kind) {
      case "kept":
        return here.name.differs
          ? [
              `${path} keeps "name": ${printableKey(here.name.value)}; the script was created as ${printableKey(here.script.name)}.`,
            ]
          : [];
      case "left-out":
        return [
          `The script's name (${printableKey(here.name.asked)}) is not one bunny.jsonc can hold; scripts.name was left out.`,
        ];
      case "written":
        return [];
    }
  };
  const typeLines = (): ReadonlyArray<string> => {
    switch (here.type.kind) {
      case "kept":
        return here.type.differs
          ? [
              `${path} keeps "type": "${here.type.value}"; the script was created as "${kind}".`,
            ]
          : [];
      case "written":
        return [];
    }
  };
  const zoneLines = (): ReadonlyArray<string> => {
    switch (here.zone.kind) {
      case "left":
        return [linkedZoneNotAddedLine(here.zone.zone, path)];
      case "written":
      case "none":
      case "not-planned":
        return [];
    }
  };
  const linkLines = (): ReadonlyArray<string> => {
    switch (here.link.kind) {
      case "not-removed":
        return [
          linkNotRemovedLine(
            shownFrom(paths.from, here.link.path),
            here.link.reason,
          ),
        ];
      case "none-seen":
      case "removed":
        return [];
    }
  };
  return [
    ...nameLines(),
    ...typeLines(),
    ...zoneLines(),
    ...linkLines(),
    // A file above was looked for only where none was here: then the file written is one made new.
    ...Option.match(paths.above, {
      onNone: () => [],
      onSome: (above) => [
        `${above} is not used here: this directory now has its own bunny.jsonc.`,
      ],
    }),
  ];
};

/** What `create` leaves: the document `--output json` prints, and whether a custom domain that was asked for could not be added. */
export interface CreateResult {
  readonly document: ReturnType<typeof createdDocument>;
  readonly exitCode: 0 | 1;
}

/**
 * `scripts create`, as a function a test can run on in-memory ports and
 * scripted services. `directoryName` is the working directory's name, the
 * script's when nothing else names it.
 *
 * In order:
 *
 * 1. The flags are read. A flag given twice, a missing name and `--domain`
 *    with `--no-pull-zone` are refused here.
 * 2. Unless `--no-link`, the working directory is judged: its own
 *    `bunny.jsonc` and the link that counts, by the model's one rule
 *    (`creationRecord`), and whether the directory can take the write. A
 *    refusal fails the command here, as `CreateRefused`: before any
 *    question, before the login is looked at, with nothing sent.
 * 3. The name and the kind are the rule's: a flag, else the section's
 *    value, else the directory's name and the kind a link remembers. With
 *    no kind, it is asked, or required.
 * 4. The login.
 * 5. The script is created and recorded in `bunny.jsonc` in one region an
 *    interrupt does not cut (`recordCreatedHere`): one write holds the id,
 *    the name, the type and the linked pull zone, and a link file that
 *    was read beside the written file is removed. A write that fails once
 *    the script exists is `NewScriptNotRecorded`: exit 1, and nothing
 *    below runs.
 * 6. The custom domain, the browser offer, the closing hint. A custom
 *    domain that cannot be set up is a warning in text mode; under JSON
 *    one that could not be added is in the document, with exit code 1.
 *
 * With `--no-link` no `bunny.jsonc` is read or written and nothing of step
 * 2 applies. The nearest link file is still read, for the kind alone, and
 * one that cannot be read fails the command as it always did.
 *
 * Limits. The warnings printed from what the region answered (a kept
 * name or type, a name left out, a zone left alone, a link not removed, a
 * file above) are lost to an interrupt that arrived during the region.
 * The region holds a request: if the API never answers, an interrupt waits
 * in silence.
 */
export const runCreate = (
  args: CreateArgs & Pick<GlobalArgs, "output" | "verbose">,
  directoryName: string,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    // Whether someone reads the output: stdout alone decides, whatever stdin is.
    const interactive = yield* Effect.flatMap(Interactivity, (interactivity) =>
      interactivity.stdoutIsTerminal(args.output),
    );

    // The four flags that take text, read as what the parser really hands over.
    const nameGiven = yield* textFlag(ARG_NAME, args[ARG_NAME]);
    // `--no-name` gives no name and the name is then required; only with no name flag at all is another name looked for.
    const nameFlag =
      args[ARG_NAME] === undefined
        ? Option.none<string>()
        : Option.some(Option.getOrElse(nameGiven, () => ""));
    if (Option.contains(nameFlag, "")) {
      return yield* Effect.fail(new ScriptNameRequired());
    }

    const domainFlag = Option.flatMap(
      yield* textFlag(ARG_DOMAIN, args[ARG_DOMAIN]),
      domainNameFrom,
    );
    const zoneName = yield* textFlag(
      ARG_PULL_ZONE_NAME,
      args[ARG_PULL_ZONE_NAME],
    );
    const wantsZone = args[ARG_PULL_ZONE] !== false;
    if (Option.isSome(domainFlag) && !wantsZone) {
      return yield* Effect.fail(new DomainNeedsPullZone());
    }
    // Given twice it arrives as a list, which names no kind. It is refused here, so no other kind is taken in its place in silence.
    const kindFlag = Option.flatMap(
      yield* textFlag(ARG_TYPE, args[ARG_TYPE]),
      kindNamed,
    );
    // Whether the directory becomes the script's project: its `bunny.jsonc` is written.
    const linked = args[ARG_LINK] !== false;

    // The directory is judged before anything is asked: the rule's answer, and whether the write it plans can be made.
    const here = linked ? Option.some(yield* gathered) : Option.none();
    const prepared = yield* Effect.transposeMapOption(here, (found) =>
      Effect.flatMap(
        prepareCreationRecord(
          {
            ...found.facts,
            given: { name: nameFlag, kind: kindFlag },
            directoryName,
          },
          { wantsZone },
          CREATION_RECORD,
        ),
        Either.match({
          onLeft: (refused) =>
            Effect.fail(
              new CreateRefused({ reason: refusalOf(refused, found) }),
            ),
          onRight: (answer) => Effect.succeed({ ...answer, found }),
        }),
      ),
    );

    // The name and the kind: the rule's answer in a directory that is recorded in; with `--no-link` the flag, else the directory's name, and the kind the nearest link file remembers.
    let name: string;
    let known: Option.Option<CreatableKind>;
    if (Option.isSome(prepared)) {
      const answer = prepared.value;
      name = answer.name.value;
      known = Option.map(answer.kind, (kind) => kind.value);
      // Which file gave a default, said before anything is asked or sent. Only the keys a value was taken from are named.
      const taken = [
        ...(answer.name.from === "section" ? ["scripts.name"] : []),
        ...(Option.exists(answer.kind, (kind) => kind.from === "section")
          ? ["scripts.type"]
          : []),
      ];
      if (taken.length > 0) {
        yield* output.info(`Using ${answer.found.path} (${taken.join(", ")})`);
      }
    } else {
      name = Option.getOrElse(nameFlag, () => directoryName);
      const link = yield* linkFileText;
      known = Option.orElse(kindFlag, () =>
        Option.flatMap(link, rememberedKind),
      );
    }
    if (name === "") return yield* Effect.fail(new ScriptNameRequired());
    const kind = yield* Option.match(
      Option.isNone(known) && interactive ? yield* askKind : known,
      {
        onNone: () => Effect.fail(new ScriptTypeRequired()),
        onSome: (chosen) => Effect.succeed(chosen),
      },
    );

    // A missing login is said before anything is shown to be under way.
    yield* requireLogin;
    const request: NewScript = {
      name,
      kind,
      pullZone: wantsZone
        ? Option.some(pullZoneNamed(Option.getOrUndefined(zoneName)))
        : Option.none(),
    };
    const creating = `Creating script ${printableKey(name)}...`;
    // A creation that failed and may have created the script all the same is said as that, in both forms of the command: the failure that follows is the creation's own.
    const creationFailed = (
      failure: Parameters<typeof creationMayHaveHappened>[0],
    ) =>
      Option.match(creationMayHaveHappened(failure), {
        onNone: () => Effect.void,
        onSome: (why) =>
          output.warn(
            `Script ${printableKey(name)} may have been created: ${why}. Run \`bunny scripts list\` before creating it again.`,
          ),
      });
    // For a person, that the script exists is said as soon as it does. Under JSON it is not printed at all, as before.
    const announce = (script: Script) =>
      args.output === "json"
        ? Effect.void
        : output.success(
            `Created script ${printableKey(script.name)} (${script.id}).`,
          );

    let created: Script;
    if (Option.isSome(prepared)) {
      const { recordable, found } = prepared.value;
      const progress = yield* Progress;
      const recorded = yield* recordCreatedHere(recordable, request, {
        // The step is shown over the creation alone: it is gone when a line below is printed.
        creating: Effect.asVoid(progress.start(creating)),
        created: announce,
        creationFailed,
        recorded: (script, file) =>
          output.success(
            wroteCreatedLine(script.id, file, (path) =>
              shownFrom(found.from, path),
            ),
          ),
        notRecorded: (failure) =>
          output.warn(
            notRecordedLine(failure, shownFrom(found.from, failure.path)),
          ),
      }).pipe(
        // Worded from its own fields: the path the person reads is put in it here.
        Effect.catchTag("NewScriptNotRecorded", (failure) =>
          Effect.fail(
            new NewScriptNotRecorded({
              id: failure.id,
              scriptName: failure.scriptName,
              path: shownFrom(found.from, failure.path),
              reason: failure.reason,
              planned: failure.planned,
            }),
          ),
        ),
      );
      created = recorded.script;
      for (const line of recordedWarnings(recorded, kind, found)) {
        yield* output.warn(line);
      }
    } else {
      created = yield* Progress.step(creating)(
        Effect.flatMap(ScriptRepository, (repository) =>
          repository.create(request),
        ),
      ).pipe(Effect.tapError(creationFailed));
      yield* announce(created);
    }

    // The zone of a script just created, by the model's one rule for it: the first, where `pullZoneOf` would call several ambiguous and leave none, and the command would then act as if the script had no zone.
    const zone = linkedZoneOf(created);
    // The address as sent, for the document; and, for a person, as an address only when it is not empty.
    const hostnameSent = Option.map(zone, (linkedZone) => linkedZone.hostname);
    const hostname = Option.filter(hostnameSent, (address) => address !== "");
    const document = (
      customDomain: Parameters<typeof createdDocument>[0]["customDomain"],
      customDomainError: Option.Option<string>,
    ): CreateResult => ({
      document: createdDocument({
        script: created,
        kind,
        hostname: hostnameSent,
        linked,
        customDomain,
        customDomainError,
      }),
      exitCode: Option.isSome(customDomainError) ? 1 : 0,
    });

    if (args.output === "json") {
      // --domain is added and nothing more: no certificate, no wait, no Bunny DNS. A failure still reports the script.
      if (Option.isNone(domainFlag) || Option.isNone(zone)) {
        return document(Option.none(), Option.none());
      }
      const added = yield* Effect.either(
        addHostname(PullZoneId.make(zone.value.id), domainFlag.value),
      );
      return Either.isRight(added)
        ? document(
            Option.some({
              hostname: domainFlag.value,
              cnameTarget: added.right.cnameTarget,
            }),
            Option.none(),
          )
        : document(Option.none(), Option.some(addFailureMessage(added.left)));
    }

    yield* output.log();
    yield* output.log(
      formatKeyValue(
        [
          { key: "ID", value: String(created.id) },
          { key: "Name", value: created.name },
          { key: "Type", value: kindLabel(kind) },
          ...Option.match(hostname, {
            onNone: () => [],
            onSome: (value) => [{ key: "Hostname", value }],
          }),
        ],
        args.output,
      ),
    );
    yield* output.log();

    // What the browser is offered: the script's own address, or the custom domain once its certificate is issued.
    let openTarget = hostname;
    if (Option.isSome(zone)) {
      const domain = Option.isSome(domainFlag)
        ? domainFlag
        : interactive
          ? yield* askDomain
          : Option.none<DomainName>();
      if (Option.isSome(domain)) {
        // In a directory that is not the script's project the commands to run later name the script.
        const idSuffix = linked ? "" : ` --id ${created.id}`;
        const setUp = yield* Effect.either(
          setupHostname({
            zone: PullZoneId.make(zone.value.id),
            name: domain.value,
            sslHint: `bunny scripts domains ssl ${domain.value}${idSuffix}`,
            retryHint: `bunny scripts domains add ${domain.value}${idSuffix}`,
            interactive,
            verbose: args.verbose,
            // The DNS zone is linked only in a directory that is this script's project.
            linkDirectory: linked,
          }),
        );
        if (Either.isRight(setUp)) {
          if (setUp.right) openTarget = Option.some(domain.value);
        } else {
          // The script exists: a domain that could not be finished is a warning, never the command's failure.
          yield* output.warn(
            `Couldn't finish setting up ${domain.value}: ${setupFailureMessage(setUp.left)}`,
          );
          yield* output.dim(
            `  Retry later: bunny scripts domains add ${domain.value}${idSuffix} --wait`,
          );
        }
        yield* output.log();
      }
    } else if (Option.isSome(domainFlag)) {
      yield* output.warn("No linked pull zone — can't attach a custom domain.");
    }

    if (Option.isSome(openTarget) && interactive) {
      yield* offerToOpen(openTarget.value);
    } else {
      yield* output.dim("  Deploy:  bunny scripts deploy <file>");
    }
    return document(Option.none(), Option.none());
  });

/** The custom domain a person types; a blank answer, a cancelled question and nobody to answer are all none. */
const askDomain = Effect.flatMap(Prompt, (prompt) =>
  prompt.text({ message: "Custom domain (leave blank to skip):" }),
).pipe(
  Effect.map(domainNameFrom),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<DomainName>()),
  ),
);

type AddFailure = Effect.Effect.Error<ReturnType<typeof addHostname>>;

/** Why the custom domain is not in the document. A name that was added and whose zone could not be read afterwards is said as that. */
const addFailureMessage = (failure: AddFailure): string =>
  failure._tag === "HostnameAddedZoneUnread"
    ? addedButUnreadMessage(failure)
    : failureMessage(failure);

/** The remedy both refusals of a directory that is another script's give. */
const ELSEWHERE_HINT =
  "Pass --no-link to create a script without recording it here, or run create in another directory.";

/** The codes of a file, or of a directory, the process may not write. Any other code is printed as it is. */
const READ_ONLY_CODES: ReadonlyArray<string> = ["EACCES", "EPERM", "EROFS"];

/** The codes of a file that is there and that the process may not read. */
const NO_READ_PERMISSION_CODES: ReadonlyArray<string> = ["EACCES", "EPERM"];

/** The form the versions of `bunny.jsonc` have: a date. */
const VERSION_FORM = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a `version` found in a file is one a newer CLI could have written: text of the form the known versions have, which this CLI does not know. Anything else no update will come to know, and it is to be corrected in the file. */
const fromNewerCli = (found: unknown): boolean =>
  typeof found === "string" &&
  VERSION_FORM.test(found) &&
  !KNOWN_VERSIONS.includes(found);

/** The remedy for a link file that cannot be used. One the process may not read may name a script, so it is to be made readable before it is removed: what it then says decides. A `.bunny` that is a symbolic link is its own case. */
const linkUnusableHint = (link: string, reason: LinkRefusal): string => {
  switch (reason.kind) {
    case "unavailable":
      return NO_READ_PERMISSION_CODES.includes(reason.code)
        ? `Make ${link} readable, or remove it.`
        : `Remove ${link}.`;
    case "not-plain":
      switch (reason.why) {
        case "directory-link":
          return "Make .bunny a directory, or pass --no-link.";
        case "link":
        case "not-file":
        case "too-long":
          return `Remove ${link}.`;
      }
  }
};

/** The sentence of a link file that cannot be used: one that could not be read says its code, as the family's does. */
const linkUnusableMessage = (link: string, reason: LinkRefusal): string => {
  switch (reason.kind) {
    case "unavailable":
      return `Could not read ${link} (${reason.code}).`;
    case "not-plain":
      return `${link} cannot be used: ${linkRefusalText(reason)}.`;
  }
};

/** The remedy for a `bunny.jsonc` that could not be read, by its code: one the process may not read is to be made readable, and a directory of that name removed. */
const configUnreadableHint = (path: string, code: string): string => {
  if (NO_READ_PERMISSION_CODES.includes(code)) {
    return `Make ${path} readable, or pass --no-link.`;
  }
  if (code === "EISDIR") return `Remove ${path}, or pass --no-link.`;
  return "Fix it, or pass --no-link.";
};

/**
 * How each refusal reads, with a remedy that works.
 *
 * A link that cannot be read is to be removed, or, where the process may
 * not read it, made readable first (it may name a script, and a removal
 * would pass the refusal that script is owed). `--no-link` is not offered
 * for it: that form still reads the nearest link, for the kind, and fails
 * on the same file. A `.bunny` that is a symbolic link is the
 * exception: removing the link file changes nothing there, and `--no-link`
 * does not read through the family's check of a plain file. (Under
 * `--no-link` itself a link that cannot be read fails with the family's
 * `ProjectFileUnavailable`, as it always did, in the family's sentence and
 * with no hint: a hint there would need a second wording under the
 * family's tag.)
 */
const refusedPresentation = (
  reason: CreateRefusal,
): { readonly message: string; readonly hint: string } => {
  switch (reason.kind) {
    case "link-unusable":
      return {
        message: linkUnusableMessage(reason.link, reason.reason),
        hint: linkUnusableHint(reason.link, reason.reason),
      };
    case "linked-elsewhere":
      return {
        message: `This directory is linked to script ${reason.id} (${reason.link}).`,
        hint: ELSEWHERE_HINT,
      };
    case "names-a-script":
      return {
        message: `${reason.path} names script ${reason.id} already (scripts.id).`,
        hint: ELSEWHERE_HINT,
      };
    case "version":
      return {
        message: `${reason.path} has no version this CLI can add a scripts section under (${Option.match(
          reason.found,
          {
            onNone: () => "none",
            // The file's own value: escaped when it is text, and never printed when it is anything else.
            onSome: (found) =>
              typeof found === "string" ? printableKey(found) : "not text",
          },
        )}).`,
        // Only a version a newer CLI could have written is one an update brings: no version, or anything else, is to be set in the file.
        hint: Option.exists(reason.found, fromNewerCli)
          ? "Update the CLI, or pass --no-link."
          : `Set "version": "${CURRENT_VERSION}" in it, or pass --no-link.`,
      };
    case "unusable":
      switch (reason.why.kind) {
        case "unreadable":
          return {
            message: `Could not read ${reason.path} (${reason.why.code}).`,
            hint: configUnreadableHint(reason.path, reason.why.code),
          };
        case "blank":
          return {
            message: `${reason.path} holds no configuration.`,
            hint: "Remove it, or pass --no-link.",
          };
        case "invalid": {
          // The family's own sentence and its list of issues, then what `create` offers.
          const invalid = scriptsConfigErrors.ScriptsConfigInvalid(
            reason.why.failure,
          );
          return {
            message: invalid.message,
            hint: `${invalid.hint}\nFix it, or pass --no-link.`,
          };
        }
      }
      break;
    case "cannot-take":
      switch (reason.why.kind) {
        case "unavailable":
          return {
            message: `${reason.path} cannot take the new script (${
              READ_ONLY_CODES.includes(reason.why.code)
                ? "the file is read-only"
                : reason.why.code
            }).`,
            hint: "Make the file writable, or pass --no-link.",
          };
        case "edit":
          return {
            message: `${reason.path} cannot take the new script (a comment is where it would go).`,
            hint: "Move the comment, or pass --no-link.",
          };
      }
      break;
    case "cannot-create":
      return {
        message: `bunny.jsonc cannot be created in this directory (${reason.code}).`,
        hint: READ_ONLY_CODES.includes(reason.code)
          ? "Make the directory writable, or pass --no-link."
          : "Pass --no-link.",
      };
  }
};

/** How the failures of `create` read, beside the family's. */
export const createErrors = {
  ScriptNameRequired: { message: "Script name is required." },
  FlagGivenTwice: (failure: FlagGivenTwice) => flagGivenTwiceError(failure),
  DomainNeedsPullZone: {
    message: "--domain requires a linked pull zone.",
    hint: "Drop --no-pull-zone to attach a custom domain.",
  },
  ScriptTypeRequired: {
    message: "Script type is required.",
    hint: "Pass --type standalone or --type middleware.",
  },
  CreateRefused: (failure: CreateRefused) =>
    refusedPresentation(failure.reason),
  // What to write by hand is in the warning printed when the write failed: it holds the values, and under JSON it is on stderr.
  NewScriptNotRecorded: (failure: NewScriptNotRecorded) => ({
    message: `Created script ${printableKey(failure.scriptName)} (${failure.id}), but could not record it in ${failure.path}.`,
    hint: "The script exists: do not create it again.",
  }),
  ScriptCreationUnread: (failure: ScriptCreationUnread) => ({
    message: `bunny.net answered the creation of "${failure.name}" with success, in a form this version of the CLI cannot read: the script may exist.`,
    hint: "Run `bunny scripts list` before creating it again: a second script of that name may be made.",
  }),
};

/**
 * Create a new Edge Script on bunny.net (without scaffolding a project).
 *
 * Use this when you already have a project (e.g. you ran `init` without
 * `--deploy`, or you're working in a custom directory) and need a remote
 * script before running `bunny scripts deploy`.
 *
 * By default the script name is the `scripts.name` of the directory's
 * `bunny.jsonc`, else the current directory name; a linked pull zone is
 * created; and the script is recorded in the directory's `bunny.jsonc`
 * (its id, name, type and linked pull zone), which is made when there is
 * none.
 *
 * @example
 * ```bash
 * # Create, named by scripts.name of bunny.jsonc, else by the directory; recorded in bunny.jsonc
 * bunny scripts create
 *
 * # Explicit name, middleware type, no pull zone
 * bunny scripts create my-script --type middleware --no-pull-zone
 *
 * # Create without recording it here (bunny.jsonc untouched)
 * bunny scripts create my-script --no-link
 * ```
 */
export const scriptsCreateCommand = scripts.flow<CreateArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    [
      "$0 scripts create",
      "Create, named by scripts.name of bunny.jsonc, else by the directory",
    ],
    [
      "$0 scripts create my-script --type middleware",
      "Create a middleware script with an explicit name",
    ],
    [
      "$0 scripts create my-script --no-pull-zone --no-link",
      "Skip the pull zone and leave bunny.jsonc untouched",
    ],
    [
      "$0 scripts create my-script --domain shop.example.com",
      "Create and attach a custom domain",
    ],
  ],

  builder: (yargs) =>
    yargs
      .positional(ARG_NAME, {
        type: "string",
        describe: ARG_NAME_DESCRIPTION,
      })
      .option(ARG_TYPE, {
        type: "string",
        choices: CREATABLE_KINDS,
        describe: ARG_TYPE_DESCRIPTION,
      })
      .option(ARG_PULL_ZONE, {
        type: "boolean",
        describe: ARG_PULL_ZONE_DESCRIPTION,
      })
      .option(ARG_PULL_ZONE_NAME, {
        type: "string",
        describe: ARG_PULL_ZONE_NAME_DESCRIPTION,
      })
      .option(ARG_LINK, {
        type: "boolean",
        describe: ARG_LINK_DESCRIPTION,
      })
      .option(ARG_DOMAIN, {
        type: "string",
        describe: ARG_DOMAIN_DESCRIPTION,
      }),

  run: (args) => runCreate(args, basename(resolve(process.cwd()))),

  json: (result) => result.document,
  exitCode: (result) => result.exitCode,

  errors: createErrors,
});
