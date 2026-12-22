/**
 * Ids people don't have to type: a name in place of an id, the id the
 * project's bunny.jsonc links, or one picked in a terminal. For generated
 * commands and business-object actions alike, and about no resource in
 * particular: which brands take names, and where their names are, is the
 * IR's (`IdBrand.lookup`); which sections link a brand is the business
 * objects' (`linkedSections`).
 *
 * - A name is swapped for its id before anything is decoded
 *   (`@bunny.net/catalogue`'s `resolveName`): a read, so it runs in a dry
 *   run too, and once per name per run.
 * - Left out, an id is the one bunny.jsonc links in the brand's sections
 *   (asking which in a terminal when it links several), else picked in a
 *   terminal from the brand's list, else a clear failure.
 */
import {
  CommandInputError,
  type CommandMeta,
  hasNames,
  type Invocation,
  idOf,
  isName,
  lookupBrand,
  lookupChoices,
  makeNameCache,
  type NameCache,
  resolveName,
  resolveNames,
} from "@bunny.net/catalogue";
import { CONFIG_FILE, linkedIds } from "@bunny.net/config";
import { Console, Effect } from "effect";
import { Prompt } from "effect/cli";
import { withApi } from "./api.ts";
import { select } from "./prompts.ts";

type Id = number | string;

/**
 * An id (or a name) given for a parameter taking `brand`, as the id. Looks a
 * name up with the run's credentials, once per `names` (one per command run).
 */
export const nameToId = (brand: string | undefined, value: Id, names: NameCache = makeNameCache()) =>
  isName(brand, value)
    ? withApi(resolveName(brand, value, names)).pipe(Effect.map((id) => id as Id))
    : Effect.succeed(idOf(brand, value) as Id);

/** A generated command's invocation, every id given by name swapped for its id. */
export const namesToIds = (meta: CommandMeta, invocation: Invocation, names: NameCache = makeNameCache()) =>
  hasNames(meta, invocation) ? withApi(resolveNames(meta, invocation, names)) : Effect.succeed(invocation);

/** The entries bunny.jsonc links in a section, a file it can't read a `CommandInputError`. */
export const linkedEntries = (section: string) =>
  linkedIds(section).pipe(Effect.mapError((error) => new CommandInputError({ message: error.message })));

/** The ids bunny.jsonc links in these sections, each once: `pullzones.cdn (98123)`. */
export const linkedIn = (sections: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const found = new Map<Id, string>();
    for (const section of sections) {
      const entries = yield* linkedEntries(section);
      for (const entry of entries) if (!found.has(entry.id)) found.set(entry.id, `${section}.${entry.key}`);
    }
    return [...found].map(([id, key]) => ({ id, key }));
  });

/**
 * The question for a missing id of a brand, as text (the argument is a
 * string, so a name works too): bunny.jsonc's link if it has one, a choice
 * of its links if several, else a pick from the brand's list, else typing.
 * Built only when the question is asked, so nothing is read before.
 */
export const idQuestion = (brand: string | undefined, sections: ReadonlyArray<string>, message?: string) =>
  Effect.gen(function* () {
    const lookup = lookupBrand(brand)?.lookup;
    const noun = lookup?.noun ?? "id";
    const asked = message ?? `Which ${noun}?`;
    const linked = yield* linkedIn(sections).pipe(Effect.orElseSucceed(() => []));
    if (linked.length === 1) return Prompt.succeed(String((linked[0] as { readonly id: Id }).id));
    const choices =
      linked.length > 1
        ? linked.map((link) => ({ title: `${link.key} (${String(link.id)})`, value: link.id }))
        : yield* withApi(lookupChoices(brand)).pipe(
            Effect.catch(() =>
              Console.error(`Couldn't list them, so type the ${noun}'s id or name.`).pipe(Effect.as([])),
            ),
          );
    return choices.length > 0
      ? select(asked, choices).pipe(Prompt.map(String))
      : Prompt.String({ message: asked }).pipe(Prompt.map((text) => text.trim()));
  });

/**
 * A left-out id nobody was asked for (no terminal, or the question was
 * cancelled): the one bunny.jsonc links in the brand's sections, or a
 * failure saying how to give one.
 */
export const linkedId = (brand: string | undefined, sections: ReadonlyArray<string>, argument: string) =>
  Effect.gen(function* () {
    const noun = lookupBrand(brand)?.lookup.noun ?? argument;
    const linked = yield* linkedIn(sections);
    if (linked.length === 1) return (linked[0] as { readonly id: Id }).id;
    if (linked.length > 1) {
      return yield* new CommandInputError({
        message: `${CONFIG_FILE} links ${linked.length} in ${sections.join(", ")} (${linked.map((link) => link.key).join(", ")})`,
        hint: `Pass the ${noun}'s id or name as <${argument}>.`,
      });
    }
    return yield* new CommandInputError({
      message: `Which ${noun}? Pass its id${lookupBrand(brand) ? " or name" : ""} as <${argument}>`,
      hint: `Or link one in ${CONFIG_FILE} (${sections.join(", ")}).`,
    });
  });
