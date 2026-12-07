import { existsSync, writeFileSync } from "node:fs";
import {
  type ApiAccess,
  type ApiFailure,
  apiClient,
  type NotLoggedIn,
  type RemoteFailure,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { ExampleApi, type Widget } from "@bunny.net/effect-kit/testing";
import { Context, Data, Effect, Layer } from "effect";
import type { CommandModule } from "yargs";
import { defineNamespace } from "@/core/define-namespace.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import {
  accountAccess,
  BUNNY_API_URL,
  requireLogin,
} from "@/core/effect/credential.ts";
import {
  Declined,
  effectCommands,
} from "@/core/effect/define-effect-command.ts";
import type { EdgeServices } from "@/core/effect/layer.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt, PromptUnanswered } from "@/core/effect/prompt.ts";
import { ApiError, UserError } from "@/core/errors.ts";
import type { GlobalArgs } from "@/core/types.ts";

/**
 * A command family that is not scripting, on the same bridge, credential,
 * transport, prompt and output services and error table as a real one: its
 * own service over two clients, its own domain error, its own error table,
 * staged commands and a flow.
 *
 * Two things differ from a real family, to keep the fixture in one file. A
 * real family keeps its service and its adapter layer in its own package,
 * and its command files may not import `@bunny.net/effect-kit/api`; here
 * both halves share a file, which the boundary test allows only because
 * this is not under `commands/`. And a real family's service returns its
 * own domain types; this one hands the client's `Widget` through.
 *
 * It exists to show that the shared pieces are not scripting's: if this
 * family needs an edit to the shared code to work, the shared code is not
 * shared. It is mounted by `main.ts` and by its test, never by the CLI.
 */

export class WidgetNotFound extends Data.TaggedError("WidgetNotFound")<{
  readonly id: number;
}> {}

type WidgetFailure = RemoteFailure;

export interface WidgetsService {
  readonly list: () => ReadonlyArray<number>;
  readonly get: (
    id: number,
  ) => Effect.Effect<Widget, WidgetNotFound | WidgetFailure>;
  /** The same read, through the second client: another credential, another host. */
  readonly getFromZone: (
    id: number,
  ) => Effect.Effect<Widget, WidgetNotFound | WidgetFailure>;
  readonly add: (
    name: string,
    secret: string,
  ) => Effect.Effect<Widget, WidgetFailure>;
  readonly remove: (
    id: number,
  ) => Effect.Effect<void, WidgetNotFound | WidgetFailure>;
}

export class Widgets extends Context.Tag("@bunny.net/cli/fixture/Widgets")<
  Widgets,
  WidgetsService
>() {}

/** The second client's credential and host. Not the account's: a zone has its own password and its own host. */
export type ZoneAccess = Effect.Effect<ApiAccess, NotLoggedIn>;

const notFound =
  (id: number) =>
  <A, E extends { readonly _tag: string }, R>(
    effect: Effect.Effect<A, E | ApiFailure, R>,
  ) =>
    Effect.catchIf(
      effect,
      (failure): failure is Extract<ApiFailure, { _tag: "ApiRejected" }> =>
        failure._tag === "ApiRejected" &&
        "status" in failure &&
        failure.status === 404,
      () => Effect.fail(new WidgetNotFound({ id })),
    );

const widgetsLayer = (
  zoneAccess: ZoneAccess,
): Layer.Layer<Widgets, never, EdgeServices> =>
  Layer.effect(
    Widgets,
    Effect.gen(function* () {
      const account = yield* apiClient(
        ExampleApi,
        accountAccess(BUNNY_API_URL),
      );
      const zone = yield* apiClient(ExampleApi, zoneAccess);
      const read =
        (client: typeof account) =>
        (id: number): Effect.Effect<Widget, WidgetNotFound | WidgetFailure> =>
          Effect.flatMap(client, (api) =>
            withApiFailures(api.getWidget({ path: { id } })),
          ).pipe(
            notFound(id),
            Effect.map((response) => response.value),
          );
      return {
        list: () => [7],
        get: read(account),
        getFromZone: read(zone),
        add: (name, secret) =>
          Effect.flatMap(account, (api) =>
            withApiFailures(
              api.addWidget({ body: { Name: name, Secret: secret } }),
            ),
          ).pipe(Effect.map((response) => response.value)),
        remove: (id) =>
          Effect.flatMap(account, (api) =>
            withApiFailures(api.removeWidget({ path: { id } })),
          ).pipe(notFound(id), Effect.asVoid),
      };
    }),
  );

export interface WidgetFixtureOptions {
  /** The CLI's edge, or a test's stand-in for it. */
  readonly edge: (args: GlobalArgs) => Layer.Layer<EdgeServices>;
  readonly zoneAccess: ZoneAccess;
  /** Called once per layer built, so a test can count. */
  readonly onLayerBuilt?: () => void;
}

const document = (widget: Widget) => ({
  id: widget.Id,
  name: widget.Name,
  createdAt: widget.DateCreated.toISOString(),
});

const CONFIRMATION_REQUIRED = {
  message: "Confirmation required, but stdin is not an interactive terminal.",
  hint: "Re-run with --force to skip the confirmation.",
} as const;

export const widgetCommands = (
  options: WidgetFixtureOptions,
): ReadonlyArray<CommandModule> => {
  const family = effectCommands({
    layer: (args) => {
      options.onLayerBuilt?.();
      return Layer.provideMerge(
        widgetsLayer(options.zoneAccess),
        options.edge(args),
      );
    },
    errors: {
      ...sharedErrors,
      WidgetNotFound: (failure: WidgetNotFound) => ({
        message: `Widget ${failure.id} not found.`,
        status: 404,
      }),
    },
  });

  const show = family.staged<{ id: number; zone: boolean }>()({
    command: "show <id>",
    describe: "Show a widget.",
    builder: (yargs) =>
      yargs
        .positional("id", { type: "number", demandOption: true })
        .option("zone", { type: "boolean", default: false }),
    prepare: (args) => Effect.as(requireLogin, args),
    program: ({ id, zone }) =>
      Effect.flatMap(Widgets, (widgets) =>
        zone ? widgets.getFromZone(id) : widgets.get(id),
      ),
    render: (widget) =>
      Effect.flatMap(Output, (output) =>
        output.log(`${widget.Id}  ${widget.Name}`),
      ),
    json: document,
    jsonStyle: "compact",
    errors: {},
  });

  const both = family.staged()({
    command: "both",
    describe: "Read one widget through each client.",
    prepare: () => requireLogin,
    program: () =>
      Effect.flatMap(Widgets, (widgets) =>
        Effect.all([widgets.get(7), widgets.getFromZone(7)]),
      ),
    render: (found) =>
      Effect.flatMap(Output, (output) =>
        output.log(found.map((widget) => widget.Name).join(", ")),
      ),
    json: (found) => found.map(document),
    errors: {},
  });

  const add = family.staged<{ name: string; secret: string }>()({
    command: "add <name>",
    describe: "Add a widget.",
    builder: (yargs) =>
      yargs
        .positional("name", { type: "string", demandOption: true })
        .option("secret", { type: "string", default: "" }),
    prepare: (args) => Effect.as(requireLogin, args),
    program: ({ name, secret }) =>
      Effect.flatMap(Widgets, (widgets) => widgets.add(name, secret)),
    render: (widget) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Added ${widget.Name} (${widget.Id}).`),
      ),
    json: document,
    errors: {},
  });

  const remove = family.staged<{ id?: number; force: boolean }>()({
    command: "remove [id]",
    describe: "Remove a widget.",
    builder: (yargs) =>
      yargs
        .positional("id", { type: "number" })
        .option("force", { type: "boolean", default: false }),
    prepare: (args) =>
      Effect.gen(function* () {
        yield* requireLogin;
        const prompt = yield* Prompt;
        const widgets = yield* Widgets;
        const id =
          args.id ??
          (yield* prompt.select({
            message: "Which widget?",
            choices: widgets
              .list()
              .map((value) => ({ title: `Widget ${value}`, value })),
          }));
        const confirmed =
          args.force ||
          (yield* prompt.gate({ message: `Remove widget ${id}?` }));
        return confirmed ? { id } : Declined;
      }),
    program: ({ id }) =>
      Effect.flatMap(Widgets, (widgets) =>
        Effect.as(widgets.remove(id), { removed: id }),
      ),
    render: ({ removed }) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Removed widget ${removed}.`),
      ),
    json: (result) => result,
    after: ({ removed }) =>
      Effect.gen(function* () {
        const prompt = yield* Prompt;
        const output = yield* Output;
        if (yield* prompt.offer({ message: "Remove its backups too?" })) {
          yield* output.info(`Backups of widget ${removed} would be removed.`);
        }
      }),
    errors: {
      // One command, two wordings: a cancelled pick and a gate nobody can answer.
      PromptUnanswered: (failure) =>
        failure.operation === "gate"
          ? CONFIRMATION_REQUIRED
          : { message: "Cancelled." },
    },
  });

  const check = family.staged<{ ids: number[] }>()({
    command: "check <ids..>",
    describe: "Report which widgets exist. Exits 1 when one is missing.",
    builder: (yargs) =>
      yargs.positional("ids", { type: "number", array: true, default: [] }),
    prepare: (args) => Effect.as(requireLogin, args.ids),
    program: (ids) =>
      Effect.flatMap(Widgets, (widgets) =>
        Effect.forEach(
          ids,
          (id) =>
            Effect.map(Effect.either(widgets.get(id)), (found) => ({
              id,
              found: found._tag === "Right",
            })),
          { concurrency: 1 },
        ),
      ),
    render: (report) =>
      Effect.flatMap(Output, (output) =>
        Effect.forEach(
          report,
          (entry) =>
            output.log(`${entry.id}  ${entry.found ? "found" : "missing"}`),
          { discard: true },
        ),
      ),
    json: (report) => ({ widgets: report }),
    exitCode: (report) => (report.every((entry) => entry.found) ? 0 : 1),
    errors: {},
  });

  type Legacy = "none" | "user-error" | "api-error" | "throws";

  const wizard = family.flow<{
    legacy: Legacy;
    die: "no" | "bug" | "drift" | "wrapped" | "interrupt";
    hang?: string;
    stuck: boolean;
    hold?: string;
    "hold-fails": boolean;
    decline: boolean;
  }>()({
    command: "wizard",
    describe: "Ask for a name, then add the widget.",
    builder: (yargs) =>
      yargs
        .option("legacy", {
          choices: ["none", "user-error", "api-error", "throws"] as const,
          default: "none" as const,
        })
        .option("die", {
          choices: ["no", "bug", "drift", "wrapped", "interrupt"] as const,
          default: "no" as const,
        })
        .option("hang", { type: "string" })
        .option("stuck", { type: "boolean", default: false })
        .option("hold", { type: "string" })
        .option("hold-fails", { type: "boolean", default: false })
        .option("decline", { type: "boolean", default: false }),
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const prompt = yield* Prompt;
        if (args.decline) {
          // A flow the person declined: it prints its own line and answers `Declined`, and `json` below, typed for a widget, is never handed it.
          yield* output.log("Cancelled.");
          return Declined;
        }
        if (args.hang !== undefined) {
          const marker = args.hang;
          yield* Effect.acquireRelease(output.info("ready"), () =>
            args.stuck
              ? Effect.never
              : Effect.sync(() => writeFileSync(marker, "released\n")),
          );
          yield* Effect.never;
        }
        if (args.hold !== undefined) {
          // A region an interrupt does not cut, held until the file named exists: what a command does that must finish what it began. What it prints inside is printed before the signal ends the run; what follows it is not reached.
          const gate = args.hold;
          yield* output.info("ready");
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              yield* Effect.repeat(Effect.sleep("5 millis"), {
                until: () => existsSync(gate),
              });
              yield* output.success("said inside the region");
              if (args["hold-fails"]) {
                // Any failure of the flow's table: the one it has.
                return yield* Effect.fail(
                  new PromptUnanswered({ operation: "text", message: "held" }),
                );
              }
            }),
          );
          yield* output.success("said after the region");
        }
        if (args.die === "bug") {
          yield* Effect.die(new TypeError("a bug in the flow"));
        }
        if (args.die === "interrupt") yield* Effect.interrupt;
        if (args.die === "wrapped") {
          // The same failure, its own message copied into a plain error on the way out.
          const widgets = yield* Widgets;
          yield* Effect.orDieWith(
            widgets.get(7),
            (failure) =>
              new Error(
                failure._tag === "ApiDrift"
                  ? String(failure.cause)
                  : failure._tag,
              ),
          );
        }
        if (args.die === "drift") {
          // A failure nobody mapped, escaping as a defect with the client's own cause inside it.
          const widgets = yield* Widgets;
          yield* Effect.orDie(widgets.get(7));
        }
        yield* fromLegacy(() => {
          switch (args.legacy) {
            case "user-error":
              throw new UserError("The old code refused.", "Try the new code.");
            case "api-error":
              throw new ApiError("The old client was refused.", 409, "Name");
            case "throws":
              throw new RangeError("a bug in the old code");
            case "none":
              return undefined;
          }
        });
        const name = yield* prompt.text({ message: "Widget name?" });
        yield* output.info(`Adding ${name}...`);
        const widgets = yield* Widgets;
        const widget = yield* widgets.add(name, "");
        if (yield* prompt.offer({ message: "Show it?" })) {
          yield* output.log(`${widget.Id}  ${widget.Name}`);
        }
        return widget;
      }),
    json: document,
    // Asked of a widget and of nothing else: it throws on anything but one, so a bridge that hands it a declined run ends as a defect, in text as under JSON.
    exitCode: (widget) => {
      if (typeof widget !== "object" || widget === null || !("Id" in widget)) {
        throw new TypeError("exitCode was asked of what is not a widget");
      }
      return 0;
    },
    errors: { PromptUnanswered: { message: "Cancelled." } },
  });

  return [show, both, add, remove, check, wizard];
};

export const widgetsNamespace = (
  options: WidgetFixtureOptions,
): CommandModule =>
  defineNamespace("widgets", "A fixture family on the Effect edge.", [
    ...widgetCommands(options),
  ]);
