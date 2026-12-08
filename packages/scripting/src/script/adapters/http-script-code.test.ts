import { describe, expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED } from "../../testing/account.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import { ScriptCode } from "../ports/script-code.ts";

/** What the contract cannot state of an upload: the request it sends, and each answer it may get. */

const CODE = "export default { fetch() {} };\n";
const ROUTE = `/compute/script/${SEEDED.alpha}/code`;

for (const mount of MOUNTS) {
  describe(`the code adapter, ${mount}`, () => {
    effectTest(
      "an upload sends the request the old command sent: POST, the code as it is under `Code`, no query",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          yield* Context.get(services, ScriptCode).upload(SEEDED.alpha, CODE);
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.query,
              request.body,
              request.status,
            ]),
          ).toEqual([["POST", ROUTE, [], { Code: CODE }, 204]]);
          expect(fake.state.scripts.get(SEEDED.alpha)?.code).toBe(CODE);
        }),
    );

    effectTest(
      "an upload answered 200 with a JSON body is done; a server error keeps its status and message; a missing script is ScriptNotFound with the API's field",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const code = Context.get(services, ScriptCode);
          fake.faults.push({
            method: "POST",
            path: ROUTE,
            status: 200,
            body: { anything: true },
            times: 1,
          });
          yield* code.upload(SEEDED.alpha, CODE);
          fake.faults.push({
            method: "POST",
            path: ROUTE,
            status: 500,
            body: { Message: "The store is down." },
          });
          expect(
            yield* Effect.flip(code.upload(SEEDED.alpha, CODE)),
          ).toMatchObject({
            _tag: "ApiRejected",
            status: 500,
            message: "The store is down.",
          });
          expect(
            yield* Effect.flip(code.upload(SEEDED.missing, CODE)),
          ).toMatchObject({ _tag: "ScriptNotFound", field: "EdgeScript" });
        }),
    );

    effectTest(
      "an upload answered with a success status and JSON cut short, or a page, is a failure: no upload is claimed",
      () =>
        Effect.gen(function* () {
          const failures: string[] = [];
          for (const [body, contentType] of [
            ['{"Code":"export def', "application/json"],
            ["<html>a proxy's page</html>", "text/html"],
          ] as const) {
            const { fake, services } = yield* scriptingOverFake(mount);
            fake.faults.push({
              method: "POST",
              path: ROUTE,
              status: 200,
              body,
              contentType,
            });
            const failure = yield* Effect.flip(
              Context.get(services, ScriptCode).upload(SEEDED.alpha, CODE),
            );
            failures.push(failure._tag);
          }
          // Text under a status the operation does not declare: an answer the client did not expect.
          expect(failures).toEqual(["ApiDrift", "ApiDrift"]);
        }),
    );
  });
}
