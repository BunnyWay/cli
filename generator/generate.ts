/**
 * OpenAPI specs + overlay → the IR, plus the typed operations map.
 *
 *   node generator/generate.ts            # from the pinned specs/*.json
 *   node generator/generate.ts --fetch    # refresh the pins from the live specs first
 *
 * Emits generated files into the packages (never hand-edit them):
 *
 * - packages/ir/src/generated/ir.json: the IR, in two layers (operations,
 *   business objects with what deploy needs of them), validated against the
 *   `Ir` Schema before it's written. The CLI, the MCP server, deploy and the
 *   docs all read it.
 * - operations.ts: command id → the generated client method that runs it,
 *   type-checked against the Effect clients.
 * - ids.ts: the id brands, and which commands take them.
 * - responses.ts: what each command answers with, as a Schema and a type.
 * - domain's inputs.ts: each business-object action's input Schema and type,
 *   with its defaults and rules, and what each handler takes.
 *
 * This file wires the steps together, each in its own module: specs.ts reads
 * and merges the pinned specs; commands.ts makes a command of each operation
 * (its flags from schemas.ts, its answer from responses.ts); ir.ts adds the
 * rest of the overlay and checks the IR; emit/ writes the TypeScript.
 */
import { writeFile } from "node:fs/promises";
import { IR_VERSION, type Ir } from "@bunny.net/ir";
import { readCommands } from "./commands.ts";
import { emitIds } from "./emit/ids.ts";
import { emitInputs } from "./emit/inputs.ts";
import { emitOperations } from "./emit/operations.ts";
import { emitResponses } from "./emit/responses.ts";
import { assembleIr, IrSchemaError } from "./ir.ts";
import { hidden, undeclaredNulls } from "./overlay/index.ts";
import { schemaReader } from "./schemas.ts";
import { fetchSpecs, type Loaded, mergeSpecs, readSpecs } from "./specs.ts";

const OUT_DIR = new URL("../packages/catalogue/src/generated/", import.meta.url);
const IR_OUT = new URL("../packages/ir/src/generated/ir.json", import.meta.url);
const INPUTS_OUT = new URL("../packages/domain/src/generated/inputs.ts", import.meta.url);

/** Generation's output: the IR and every generated file, and what to print about it. */
export interface Generated {
  readonly ir: Ir;
  /** The IR as written to ir.json. */
  readonly irJson: string;
  /** Every generated file, ir.json first, by where it's written. */
  readonly files: ReadonlyArray<readonly [URL, string]>;
  /** Printed on stderr: the unnamed commands, then what was generated. */
  readonly messages: ReadonlyArray<string>;
}

/**
 * The specs and the overlay → the IR and the generated files, in memory, failing on the
 * first problem any check finds. Mutates `loaded` (hidden operations without an operationId
 * are dropped, `undeclaredNulls` made nullable), so give it freshly parsed specs.
 */
export function generate(loaded: ReadonlyArray<Loaded>): Generated {
  const merged = mergeSpecs(loaded, { hidden, undeclaredNulls });
  const specVersions = loaded.map(({ client, spec: part }) => `${client} ${part.info.version}`).join(", ");
  const reader = schemaReader(merged.spec.components.schemas);
  const read = readCommands(merged.spec, loaded, reader);
  const { ir, irJson } = assembleIr(merged, read, reader, specVersions);
  const { commands, groups } = ir.operations;
  const { objects } = ir;

  return {
    ir,
    irJson,
    files: [
      [IR_OUT, irJson],
      [new URL("operations.ts", OUT_DIR), emitOperations(read.methods)],
      [new URL("ids.ts", OUT_DIR), emitIds(ir)],
      [new URL("responses.ts", OUT_DIR), emitResponses(ir, read.methods)],
      [INPUTS_OUT, emitInputs(ir)],
    ],
    messages: [
      ...read.messages,
      `Generated IR v${IR_VERSION}: ${commands.length} commands in ${groups.length} groups, ${objects.length} business objects, ${objects.filter((object) => object.deploy).length} deployable`,
    ],
  };
}

if (import.meta.main) {
  if (process.argv.includes("--fetch")) await fetchSpecs();
  let generated: Generated;
  try {
    generated = generate(await readSpecs());
  } catch (error) {
    if (!(error instanceof IrSchemaError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
  // Nothing is written unless every check passed.
  for (const [url, text] of generated.files) await writeFile(url, text);
  for (const message of generated.messages) console.error(message);
}
