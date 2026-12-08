import { describe, expect, test } from "bun:test";
import { ApiDrift, ApiRejected } from "@bunny.net/effect-kit/api";
import { Data, Schema } from "effect";
import {
  failureDetail,
  sharedErrors,
  sharedErrorsFor,
} from "./api-failures.ts";

class Bare extends Data.TaggedError("PullZoneNotFound")<{
  readonly zone: number;
}> {}

describe("failureDetail", () => {
  test("a failure with nothing to add is its name, with no colon left dangling", () => {
    expect(failureDetail(new Bare({ zone: 7 }))).toBe("PullZoneNotFound");
  });

  test("a refusal carries the API's own message", () => {
    expect(
      failureDetail(
        new ApiRejected({
          operation: "pullZonePublicIndex",
          status: 500,
          message: "Internal server error.",
        }),
      ),
    ).toBe("ApiRejected: Internal server error.");
  });

  test("an answer that does not decode names the operation, the status and the field, and never the value found", () => {
    const cause = Schema.decodeUnknownEither(
      Schema.Struct({ Value: Schema.String }),
    )({ Value: ["CANARY"] });
    if (cause._tag === "Right") throw new Error("the answer decoded");
    const detail = failureDetail(
      new ApiDrift({
        operation: "pullZonePublicIndex",
        status: 200,
        cause: cause.left,
      }),
    );
    expect(detail).toContain("pullZonePublicIndex");
    expect(detail).toContain("HTTP 200");
    expect(detail).toContain("Value");
    expect(detail).not.toContain("CANARY");
  });
});

describe("sharedErrorsFor", () => {
  // An answer under a status the spec does not declare: its body is part of the `--verbose` detail.
  const drift = new ApiDrift({
    operation: "getEdgeScriptReleaseEndpointGetReleases",
    status: 202,
    cause: {
      _tag: "BunnyUnexpectedStatusError",
      operation: "getEdgeScriptReleaseEndpointGetReleases",
      status: 202,
      body: { Items: [{ Id: 1, Code: "SOURCE-of-a-release" }], Note: "kept" },
    },
  });
  const detailOf = (table: typeof sharedErrors): string => {
    const entry = table.ApiDrift;
    const presented = typeof entry === "function" ? entry(drift) : entry;
    return presented.detail ?? "";
  };

  test("a family's withheld names are left out of the detail of a drifted answer", () => {
    const detail = detailOf(sharedErrorsFor(["Code"]));
    expect(detail).not.toContain("SOURCE-");
    expect(detail).toContain("kept");
  });

  test("the control: the table of a family that withholds nothing prints it", () => {
    expect(detailOf(sharedErrors)).toContain("SOURCE-of-a-release");
    expect(detailOf(sharedErrorsFor([]))).toContain("SOURCE-of-a-release");
  });
});
