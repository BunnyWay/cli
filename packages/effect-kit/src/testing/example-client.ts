import {
  type BunnyClientError,
  BunnyCredentials,
  type ClientContext,
  type ClientOptions,
  executeOperation,
  type OperationDescriptor,
  type OperationFailure,
  type ResponseSpec,
  type ResponseUnion,
} from "@bunny.net/api-client-effect-runtime";
import { HttpClient } from "@effect/platform";
import { Context, Effect, Schema } from "effect";

/**
 * A client the size of a test, built the way the generated ones are: the
 * same runtime, the same `make(options)`, the same failures. It lets what
 * is built on clients (the client accessor, the failure mapper, a command
 * family) be tested without a generated package, and it is the second
 * client that shows those pieces are not one API's.
 *
 * Its three operations declare what the cases need: a JSON success with a
 * secret-looking field and a date, a documented error with a body, a
 * documented error without one (which still carries the body the API sent), and a write whose only declared success is
 * an empty 204.
 */

const Widget = Schema.Struct({
  Id: Schema.Number,
  Name: Schema.String,
  DeploymentKey: Schema.String,
  DateCreated: Schema.Date,
});
export type Widget = Schema.Schema.Type<typeof Widget>;

const ApiErrorData = Schema.Struct({
  ErrorKey: Schema.optional(Schema.NullOr(Schema.String)),
  Field: Schema.optional(Schema.NullOr(Schema.String)),
  Message: Schema.optional(Schema.NullOr(Schema.String)),
});

const accessKey = { type: "apiKey", in: "header", name: "AccessKey" } as const;
const json = <S extends Schema.Schema.AnyNoContext>(schema: S) =>
  ({ schema, kind: "json" }) as const;
const empty = { schema: Schema.Void, kind: "empty" } as const;
/** An error the spec declares without content, as the generated clients declare it: whatever body the API sent comes with it. */
const undeclared = { schema: Schema.Unknown, kind: "empty" } as const;

const getWidgetOperation = {
  name: "getWidget",
  method: "GET",
  path: "/widget/{id}",
  security: accessKey,
  input: Schema.Struct({ path: Schema.Struct({ id: Schema.Number }) }),
  success: { "200": json(Widget) },
  error: { "400": json(ApiErrorData), "401": undeclared, "404": undeclared },
} as const satisfies AnyOperation;

const addWidgetOperation = {
  name: "addWidget",
  method: "POST",
  path: "/widget",
  security: accessKey,
  input: Schema.Struct({
    body: Schema.Struct({
      Name: Schema.String.pipe(Schema.maxLength(20)),
      Secret: Schema.String,
    }),
  }),
  success: { "201": json(Widget) },
  error: { "400": json(ApiErrorData), "401": undeclared },
} as const satisfies AnyOperation;

const removeWidgetOperation = {
  name: "removeWidget",
  method: "DELETE",
  path: "/widget/{id}",
  security: accessKey,
  input: Schema.Struct({ path: Schema.Struct({ id: Schema.Number }) }),
  success: { "204": empty },
  error: { "401": undeclared, "404": undeclared },
} as const satisfies AnyOperation;

type AnyOperation = OperationDescriptor<ResponseSpec, ResponseSpec | undefined>;

type Operation<D extends AnyOperation> = (
  input: Schema.Schema.Type<NonNullable<D["input"]>>,
) => Effect.Effect<
  ResponseUnion<D["success"]>,
  BunnyClientError | OperationFailure<D["error"]>
>;

export interface ExampleApiService {
  readonly getWidget: Operation<typeof getWidgetOperation>;
  readonly addWidget: Operation<typeof addWidgetOperation>;
  readonly removeWidget: Operation<typeof removeWidgetOperation>;
}

export class ExampleApi extends Context.Tag(
  "@bunny.net/effect-kit/testing/ExampleApi",
)<ExampleApi, ExampleApiService>() {
  static readonly make = (
    options: ClientOptions = {},
  ): Effect.Effect<
    ExampleApiService,
    never,
    HttpClient.HttpClient | BunnyCredentials
  > =>
    Effect.gen(function* () {
      const context: ClientContext = {
        http: yield* HttpClient.HttpClient,
        credentials: yield* BunnyCredentials,
        options,
      };
      return {
        getWidget: (input) =>
          executeOperation(context, getWidgetOperation, input),
        addWidget: (input) =>
          executeOperation(context, addWidgetOperation, input),
        removeWidget: (input) =>
          executeOperation(context, removeWidgetOperation, input),
      };
    });
}
