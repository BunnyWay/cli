/**
 * Planning: the `Api` port for `--dry-run` on a use case of several steps.
 *
 * Reads go through to the port it wraps, so a use case looks things up as
 * it would for real (regions, the state it's about to change). Writes are
 * decoded with the command's input codec, recorded, and answered with a
 * stand-in, so the use case runs to the end and every write it would make
 * is in the plan. Nothing is changed.
 *
 * A stand-in is built from what the command's response model has: the
 * fields the request set, and an `Id`. A write that makes something gets a
 * placeholder id, which the plan shows as `<id from step N>` wherever a
 * later step uses it. A write to something that exists answers with that
 * thing's id.
 *
 * A read of something the plan made (`pullzones.get` with a placeholder id)
 * never reaches the API: it answers with that write's stand-in.
 *
 * Limits: a stand-in only has what the request said, so a use case that
 * branches on a field only the API fills in (a generated password, a
 * status) sees it missing. Placeholder ids are numbers, so a create whose id
 * is a string (`DbId`) gets none.
 */
import { Effect, Layer } from "effect";
import { Api, type ApiError } from "./api.ts";
import { Catalogue, type CommandMeta, findCommand } from "./catalogue.ts";
import type { ClientInput } from "./codec.ts";
import { CommandInputError } from "./input.ts";
import { buildInput, describeRequest } from "./operation.ts";

/** Placeholder ids count up from here: positive, so they decode as ids, and far above any real one. */
const PLACEHOLDER_BASE = 2_000_000_000;

interface RecordedWrite {
  readonly command: CommandMeta;
  readonly input: ClientInput;
  /** The placeholder id this write's stand-in answered with, when it makes something. */
  readonly created?: number;
  /** The stand-in, so a later read of what this write made answers with it. */
  readonly answer?: unknown;
}

/** The writes a planned run would make, in order. */
export interface Plan {
  readonly writes: Array<RecordedWrite>;
}

export const makePlan = (): Plan => ({ writes: [] });

/** One write, as `--dry-run` shows it. */
export interface PlannedWrite {
  readonly step: number;
  readonly command: string;
  readonly method: string;
  readonly url: string;
  readonly body?: unknown;
}

const WITHHELD = new Set([...Catalogue.secretFields, ...Catalogue.withheldFields]);

/** Replace secret values at any depth: the same fields `--verbose` and agents never see. */
export const withholdSecrets = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withholdSecrets);
  if (typeof value === "object" && value !== null && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, WITHHELD.has(key) ? "<withheld>" : withholdSecrets(inner)]),
    );
  }

  return value;
};

/** Commands whose whole body is withheld, as patterns over the request's method and path. */
const WITHHELD_BODIES = Catalogue.commands
  .filter((command) => command.withheldBody)
  .map((command) => ({
    method: command.method,
    path: new RegExp(`^${command.httpPath.replace(/\{\w+\}/g, "[^/]+")}$`),
  }));

/**
 * Whether a request's body is withheld whole (`--verbose` sees only the
 * request, not which command sent it): a body no field name can mark, such
 * as a container's environment variables.
 */
export const bodyWithheld = (method: string, url: string) => {
  const path = new URL(url).pathname;
  return WITHHELD_BODIES.some((entry) => entry.method === method && entry.path.test(path));
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The answer a write gets instead of the API's: what its request set, as its response model has it. */
const standIn = (command: CommandMeta, input: ClientInput, created: number) => {
  const shape = command.response?.shape;
  if (shape === "list") return [];
  if (shape === "page") return { Items: [], CurrentPage: 1, TotalItems: 0, HasMoreItems: false };
  const model = command.response?.model;
  if (!model && !command.undeclaredBody) return undefined;
  const fields = model ? new Set(Catalogue.models[model] ?? []) : undefined;
  const body = isRecord(input.body) ? input.body : {};
  const echoed = Object.fromEntries(Object.entries(body).filter(([key]) => !fields || fields.has(key)));
  const path = input.path ?? {};
  const existing = [path.id, ...Object.values(path)].find((value) => typeof value === "number");
  const id = existing ?? created;

  return !fields || fields.has("Id") ? { ...echoed, Id: id } : echoed;
};

/** Record a write and answer it with a stand-in. */
const recordWrite = (plan: Plan, command: CommandMeta, input: ClientInput) => {
  const makes = Object.keys(input.path ?? {}).length === 0;
  const created = PLACEHOLDER_BASE + plan.writes.length + 1;
  const answer = standIn(command, input, created);
  const answeredId = isRecord(answer) ? answer.Id : undefined;
  plan.writes.push({ command, input, ...(makes && answeredId === created ? { created, answer } : {}) });

  return answer;
};

/**
 * The `Api` port for a dry run, over the port it wraps: reads go through,
 * writes are recorded in `plan` and answered with stand-ins.
 */
export const apiPlanning = (plan: Plan): Layer.Layer<Api, never, Api> =>
  Layer.effect(
    Api,
    Effect.gen(function* () {
      const through = yield* Api;

      return {
        run: (id, invocation): Effect.Effect<unknown, ApiError> => {
          const command = findCommand(id);
          if (!command)
            return Effect.fail(new CommandInputError({ message: `No command "${id}". Run the generator.` }));
          if (command.readOnly) {
            // Something this plan made exists only here: reading it back answers with its stand-in.
            const made = Object.values(invocation.params).flatMap((value) =>
              plan.writes.filter((write) => write.created !== undefined && write.created === value),
            )[0];
            return made ? Effect.succeed(made.answer) : through.run(id, invocation);
          }

          return Effect.map(buildInput(command, invocation), (input) => recordWrite(plan, command, input));
        },
      };
    }),
  );

/** Swap each placeholder id for the step that makes it, at any depth. */
const relabel = (value: unknown, labels: ReadonlyMap<number, string>): unknown => {
  if (typeof value === "number") return labels.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => relabel(item, labels));
  if (isRecord(value) && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, relabel(inner, labels)]));
  }

  return value;
};

/** The plan's writes as `--dry-run` shows them: requests, placeholder ids named by step, secrets withheld. */
export const describePlan = (plan: Plan): ReadonlyArray<PlannedWrite> => {
  const labels = new Map(
    plan.writes.flatMap((write, index) =>
      write.created === undefined ? [] : [[write.created, `<id from step ${index + 1}>`] as const],
    ),
  );

  return plan.writes.map((write, index) => {
    const request = describeRequest(write.command, write.input);
    let url = request.url;
    for (const [id, label] of labels) url = url.replace(new RegExp(`/${id}(?=[/?]|$)`, "g"), `/${label}`);

    return {
      step: index + 1,
      command: write.command.id,
      method: request.method,
      url,
      ...(request.body !== undefined
        ? { body: write.command.withheldBody ? "<withheld>" : withholdSecrets(relabel(request.body, labels)) }
        : {}),
    };
  });
};
