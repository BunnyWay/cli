/**
 * `bunny api <method> <path>`: a raw request for anything no command covers
 * yet, on the same contract as every generated command. The run's
 * credential and transport send it (`sendRaw`, through the runtime the
 * generated clients use), `--verbose` traces it with secrets withheld,
 * failures print as every command's do, and a write is destructive: it asks
 * first, or needs `--force` where nobody can answer. `--dry-run` prints the
 * request and sends nothing. Not an MCP tool (see `@bunny.net/catalogue`'s `raw.ts`).
 */
import {
  BASE_URL,
  CommandInputError,
  commandForRaw,
  describeRaw,
  RAW_METHODS,
  type RawMethod,
  sendRaw,
} from "@bunny.net/catalogue";
import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { withApi } from "./api.ts";
import { parseBody, parseJson, pipedStdin, readJsonFile } from "./body.ts";
import { optionalEnv } from "./config-file.ts";
import { gate } from "./confirm.ts";
import { handled, outputMode, printResult, say } from "./output.ts";

const methodOf = (raw: string) => {
  const method = raw.toUpperCase();
  return (RAW_METHODS as ReadonlyArray<string>).includes(method)
    ? Effect.succeed(method as RawMethod)
    : Effect.fail(
        new CommandInputError({ message: `${raw} isn't a method here: use one of ${RAW_METHODS.join(", ")}` }),
      );
};

/** The answer as a person reads it: JSON indented, text as it came. */
const show = (body: unknown) =>
  Effect.gen(function* () {
    if ((yield* outputMode) === "json" || body === undefined) return yield* printResult(body);
    return yield* Console.log(typeof body === "string" ? body : JSON.stringify(body, null, 2));
  });

export const apiCommand = Command.make(
  "api",
  {
    method: Argument.String("method").pipe(Argument.withDescription(`HTTP method: ${RAW_METHODS.join(", ")}`)),
    path: Argument.String("path").pipe(
      Argument.withDescription("A path on the API, with any query string: /pullzone?page=2"),
    ),
    body: Flag.String("body").pipe(
      Flag.withDescription("Request body as JSON, @file.json, or - to read it from standard input"),
      Flag.optional,
    ),
    file: Flag.String("file").pipe(Flag.withDescription("Request body from a JSON file"), Flag.optional),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Print the request instead of sending it"),
      Flag.withDefault(false),
    ),
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Send a write without asking (needed where nobody can answer)"),
      Flag.withDefault(false),
    ),
  },
  (flags) =>
    Effect.gen(function* () {
      const method = yield* methodOf(flags.method);
      if (Option.isSome(flags.body) && Option.isSome(flags.file)) {
        return yield* new CommandInputError({ message: "Give --body or --file, not both" });
      }
      const given = Option.isSome(flags.body)
        ? yield* parseBody(flags.body.value)
        : Option.isSome(flags.file)
          ? yield* readJsonFile(flags.file.value)
          : undefined;
      if (given !== undefined && method === "GET") {
        return yield* new CommandInputError({ message: "--body: a GET sends no body" });
      }
      // A write with no body given takes what's piped in, as the released CLI did: `cat zone.json | bunny api POST …`.
      const piped = given === undefined && method !== "GET" ? yield* pipedStdin : undefined;
      const body = piped !== undefined ? yield* parseJson(piped, "Standard input") : given;
      const request = { method, path: flags.path, ...(body !== undefined ? { body } : {}) };
      const covered = commandForRaw(request);
      if (covered) {
        yield* say(`\`bunny ${covered.path.join(" ")}\` sends this too, checking its input and shaping its answer.`);
      }
      if (flags.dryRun) {
        return yield* printResult(yield* describeRaw(request, (yield* optionalEnv("BUNNYNET_API_URL")) ?? BASE_URL));
      }
      if (method !== "GET") {
        yield* gate(`bunny api ${method} ${flags.path}`, `Send ${method} ${flags.path}?`, flags.force);
      }
      const answer = yield* withApi(sendRaw(request));

      return yield* show(answer.body);
    }).pipe(handled),
).pipe(
  Command.withDescription(
    "Send a raw request to the bunny.net API with your credentials, for what no command covers yet. Writes ask first (--force skips); --dry-run prints the request",
  ),
);
