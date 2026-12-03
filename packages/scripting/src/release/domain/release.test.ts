import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { ReleaseId } from "../../script/domain/script.ts";
import {
  type Release,
  type ReleaseStatus,
  releaseLimitFrom,
  servesARelease,
} from "./release.ts";

const release = (id: number, status: ReleaseStatus): Release => ({
  id: ReleaseId.make(id),
  uuid: Option.none(),
  status,
  author: Option.none(),
  authorEmail: Option.none(),
  note: Option.none(),
  commitSha: Option.none(),
  releasedAt: Option.none(),
  publishedAt: Option.none(),
});

const current = (id: number) => Option.some(ReleaseId.make(id));

describe("servesARelease", () => {
  test("a listed release that is live settles it, whatever the script names", () => {
    expect(servesARelease([release(2, "live")], Option.none())).toBe(true);
    expect(servesARelease([release(2, "live")], current(9))).toBe(true);
  });

  test("a current release the listing does not hold counts: a limit may have cut it off", () => {
    expect(servesARelease([release(3, "archived")], current(2))).toBe(true);
    expect(servesARelease([], current(2))).toBe(true);
  });

  test("a current release that is listed and not live is not served", () => {
    expect(
      servesARelease(
        [release(3, "archived"), release(2, "archived")],
        current(2),
      ),
    ).toBe(false);
  });

  test("no live release and no current one: nothing is served", () => {
    expect(servesARelease([release(3, "archived")], Option.none())).toBe(false);
    expect(servesARelease([], Option.none())).toBe(false);
  });
});

describe("releaseLimitFrom", () => {
  test.each([1, 2, 1000])("%d is a limit", (value) => {
    expect(Option.isSome(releaseLimitFrom(value))).toBe(true);
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("%d is not", (value) => {
    expect(Option.isNone(releaseLimitFrom(value))).toBe(true);
  });
});
