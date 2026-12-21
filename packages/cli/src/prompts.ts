/**
 * Fallback prompts for generated commands.
 *
 * The overlay lists which fields a command asks for; the spec decides how.
 * Enums become a select, booleans a confirm, numbers a number input, and a
 * field with `choices` gets a select filled from another command. Prompts
 * only run when a flag is missing and the terminal can prompt, which
 * `Flag.withFallbackPrompt` checks for us.
 */

import { type CommandMeta, execute, type FieldMeta, findCommand, type PromptMeta } from "@bunny.net/catalogue";
import { Console, Effect } from "effect";
import { Prompt } from "effect/cli";
import { withApi } from "./api.ts";

/** Lists over this size get a filterable picker instead of a plain select. */
const FILTER_AFTER = 12;

const shown = new Set<string>();

/** Print the overlay's intro once per command, just before its first question. */
const intro = (meta: CommandMeta) =>
  Effect.suspend(() => {
    const text = meta.prompts?.intro;
    if (!text || shown.has(meta.id)) return Effect.void;
    shown.add(meta.id);

    return Console.error(text);
  });

const items = (value: unknown): ReadonlyArray<Record<string, unknown>> => {
  if (Array.isArray(value)) return value;
  const page = (value as { Items?: unknown } | undefined)?.Items;

  return Array.isArray(page) ? page : [];
};

/** Run the `choices.from` command and turn its rows into select choices. */
const loadChoices = (field: FieldMeta, choices: NonNullable<PromptMeta["choices"]>) =>
  Effect.gen(function* () {
    const source = findCommand(choices.from);
    if (!source) return [];
    const perPage = source.params.find((param) => param.name === "perPage");
    const value = yield* withApi(execute(source, { params: perPage ? { perPage: 1000 } : {} }));

    return items(value).map((row) => ({
      title: String(row[choices.title] ?? row[choices.value]),
      value: field.type === "integer" ? Number(row[choices.value]) : String(row[choices.value]),
    }));
  });

/** Pick one: a plain select, or a filterable one for a long list. Each choice shows only its title. */
export const select = <A>(
  message: string,
  choices: ReadonlyArray<{ readonly title: string; readonly value: A }>,
): Prompt.Prompt<A> => {
  const options = choices.map((choice) => ({ title: choice.title, value: choice.value }));
  return options.length > FILTER_AFTER
    ? Prompt.AutoComplete<A>({ message, choices: options })
    : Prompt.Select<A>({ message, choices: options });
};

/** The plain input for a field's type, used directly or when choices cannot be loaded. */
const input = (field: FieldMeta, message: string): Prompt.Prompt<unknown> => {
  const names = field.enumNames ?? field.enum?.map(String);
  if (names)
    return select(
      message,
      names.map((name) => ({ title: name, value: name })),
    );
  switch (field.type) {
    case "boolean":
      return Prompt.Confirm({ message });
    case "integer":
      return Prompt.Int({ message });
    case "number":
      return Prompt.Number({ message });
    default:
      return Prompt.String({
        message: field.type === "array" ? `${message} (comma separated)` : message,
        validate: (value) =>
          field.required && value.trim() === "" ? Effect.fail(`${message} is required`) : Effect.succeed(value),
      });
  }
};

/** The fallback prompt for one field. Built lazily, so nothing is fetched unless the question is asked. */
export const fallbackPrompt = (meta: CommandMeta, field: FieldMeta, ask: PromptMeta) =>
  Effect.gen(function* () {
    yield* intro(meta);
    const message = ask.message ?? field.description ?? field.name;
    if (!ask.choices) return input(field, message);

    // A failed lookup (no key yet, offline) still lets you type the value.
    const choices = yield* loadChoices(field, ask.choices).pipe(
      Effect.catch(() => Console.error(`Couldn't load ${ask.choices?.from}, so type the value.`).pipe(Effect.as([]))),
    );

    return choices.length > 0 ? select(message, choices) : input(field, message);
  });
