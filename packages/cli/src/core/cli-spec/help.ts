import cliui from "cliui";
import stringWidth from "string-width";
import type { Help } from "./spec.ts";

export interface HelpGroup {
  /** With its colon, e.g. `Options:`. */
  readonly title: string;
  /** Positionals print their bare names; flags print `-p, --profile`. */
  readonly positional?: true;
  readonly rows: ReadonlyArray<Help>;
}

/** Everything `--help` prints for one command, in order. */
export interface HelpDoc {
  readonly usage: string;
  readonly describe?: string;
  /** A group's subcommands, `[command after the usage, describe]`. */
  readonly commands?: ReadonlyArray<readonly [string, string]>;
  readonly groups: ReadonlyArray<HelpGroup>;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
}

/** The width help wraps at: the terminal's, at most 120, and 80 when piped. */
export const helpWidth = (): number =>
  Math.min(120, process.stdout.columns ?? 80);

interface Cell {
  readonly text: string;
  readonly indent: number;
}

const isLong = (text: string) => text.startsWith("--");

const switchText = (row: Help, positional: boolean): string =>
  positional
    ? row.names.join(", ")
    : row.names
        .map((name) => (name.length > 1 ? `--${name}` : `-${name}`))
        .sort((a, b) => Number(isLong(a)) - Number(isLong(b)))
        .join(", ");

const defaultText = (value: Help["default"]): string | undefined =>
  value === undefined
    ? undefined
    : `[default: ${typeof value === "string" ? `"${value}"` : String(value)}]`;

const extra = (row: Help): string =>
  [
    `[${row.type}]`,
    row.required ? "[required]" : undefined,
    row.choices
      ? `[choices: ${row.choices.map((choice) => `"${choice}"`).join(", ")}]`
      : undefined,
    defaultText(row.default),
  ]
    .filter(Boolean)
    .join(" ");

const columnWidth = (cells: ReadonlyArray<Cell>, width: number): number =>
  Math.min(
    Math.max(0, ...cells.map((cell) => stringWidth(cell.text) + cell.indent)),
    Math.floor(width * 0.5),
  );

/** Help laid out as yargs laid it out, so a command reads the same whichever parser runs it. */
export const renderHelp = (doc: HelpDoc, width = helpWidth()): string => {
  const ui = cliui({ width, wrap: true });
  ui.div({ text: doc.usage });
  if (doc.describe) ui.div({ text: doc.describe, padding: [1, 0, 0, 0] });
  ui.div();

  if (doc.commands && doc.commands.length > 0) {
    const prefix = doc.usage.replace(/ <command>.*$/, "");
    const commands = doc.commands.map(
      ([command, describe]) => [`${prefix} ${command}`, describe] as const,
    );
    const commandWidth =
      columnWidth(
        commands.map(([text]) => ({ text, indent: 0 })),
        width,
      ) + 4;
    ui.div("Commands:");
    for (const [command, describe] of commands) {
      ui.div(
        { text: command, padding: [0, 2, 0, 2], width: commandWidth },
        { text: describe },
      );
    }
    ui.div();
  }

  const groups = doc.groups.filter((group) => group.rows.length > 0);
  // Once any flag has a short form, every long-only flag is indented to line up with `-x, --name`.
  const shortUsed = groups.some(
    (group) =>
      !group.positional &&
      group.rows.some((row) => !isLong(switchText(row, false))),
  );
  for (const group of groups) {
    const cells = group.rows.map((row) => {
      const text = switchText(row, group.positional === true);
      const indent =
        !group.positional && shortUsed && isLong(text) ? "-x, ".length : 0;
      return { text, indent };
    });
    const flagsWidth = columnWidth(cells, width) + 4;
    ui.div(group.title);
    group.rows.forEach((row, index) => {
      const cell = cells[index] ?? { text: "", indent: 0 };
      ui.span(
        {
          text: cell.text,
          padding: [0, 2, 0, 2 + cell.indent],
          width: flagsWidth,
        },
        row.describe,
      );
      ui.div({ text: extra(row), padding: [0, 0, 0, 2], align: "right" });
    });
    ui.div();
  }

  if (doc.examples && doc.examples.length > 0) {
    const examples = doc.examples.map(
      ([command, describe]) =>
        [command.replace(/\$0/g, "bunny"), describe] as const,
    );
    const examplesWidth =
      columnWidth(
        examples.map(([text]) => ({ text, indent: 0 })),
        width,
      ) + 4;
    ui.div("Examples:");
    for (const [command, describe] of examples) {
      if (describe === "") {
        ui.div({ text: command, padding: [0, 2, 0, 2] });
      } else {
        ui.div(
          { text: command, padding: [0, 2, 0, 2], width: examplesWidth },
          { text: describe },
        );
      }
    }
    ui.div();
  }

  if (doc.epilogue) ui.div(`${doc.epilogue.replace(/\$0/g, "bunny")}\n`);
  return ui.toString().replace(/\s*$/, "");
};
