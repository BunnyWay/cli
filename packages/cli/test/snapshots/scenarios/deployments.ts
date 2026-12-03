import { type FakeApi, IDS } from "@bunny.net/scripting/testing";
import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  fault,
  GAMMA,
  LINKED_ALPHA,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

/** A history of `count` releases, newest first, every tenth one deleted. */
const longHistory = (count: number) => (fake: FakeApi) => {
  // Pages as the spec describes them; the recorded API sends the whole history at once.
  fake.state.pagedReleases = true;
  const entry = fake.state.scripts.get(IDS.alpha);
  if (!entry) return;
  entry.releases = Array.from({ length: count }, (_, index) => ({
    Id: 9000 - index,
    Deleted: index % 10 === 9,
    Code: null,
    Uuid: `release-uuid-${9000 - index}`,
    Note: null,
    Author: null,
    AuthorEmail: null,
    CommitSha: null,
    Status: 0 as const,
    DateReleased: "2026-03-01T00:00:00Z",
    DatePublished: "0001-01-01T00:00:00",
  }));
};

export const deploymentsScenarios = [
  spawned(
    "deployments-list/text",
    `scripts deployments list ${ALPHA}`,
    "The table without the deleted release; dates rendered in the pinned non-UTC zone, including one without a zone and the zero date.",
  ),
  spawned(
    "deployments-list/json",
    `scripts deployments list ${ALPHA} --output json`,
    "The document (D1): the releases that are not deleted, newest first, without their code; one request, no paging query.",
    { declared: ["D1"] },
  ),
  spawned(
    "deployments-list/alias-ls",
    `scripts deployments ls ${ALPHA} --output json`,
    "The `ls` alias.",
    { declared: ["D1"] },
  ),
  spawned(
    "deployments-list/linked",
    "scripts deployments list --output json",
    "With no id the linked script is listed.",
    { files: LINKED_ALPHA, declared: ["D1"] },
  ),
  spawned(
    "deployments-list/empty",
    `scripts deployments list ${GAMMA}`,
    "No releases: an info line, exit 0.",
  ),
  spawned(
    "deployments-list/empty-json",
    `scripts deployments list ${GAMMA} --output json`,
    "No releases under JSON: an empty array.",
  ),
  spawned(
    "deployments-list/no-live-release",
    `scripts deployments list ${ALPHA}`,
    "With no live release the pull zone is not read and no `Live at` line prints.",
    {
      api: (fake) => {
        for (const release of fake.state.scripts.get(IDS.alpha)?.releases ??
          []) {
          release.Status = 0;
        }
      },
    },
  ),
  spawned(
    "deployments-list/unparseable-date",
    `scripts deployments list ${ALPHA}`,
    "A date that is not one fails the command: the answer does not decode (D16). Before the move it printed a dash.",
    {
      declared: ["D16"],
      api: (fake) => {
        const release = fake.state.scripts.get(IDS.alpha)?.releases[0];
        if (release) release.DateReleased = "not-a-date";
      },
    },
  ),
  spawned(
    "deployments-list/first-page-only",
    `scripts deployments list ${ALPHA} --output json`,
    "Only the first page is read, even when the API says there are more (an API that pages as the spec describes).",
    {
      declared: ["D1"],
      api: (fake) => {
        fake.state.pagedReleases = true;
        const entry = fake.state.scripts.get(IDS.alpha);
        if (!entry) return;
        entry.releases = Array.from({ length: 1001 }, (_, index) => ({
          Id: 5000 - index,
          Deleted: false,
          Code: null,
          Uuid: `release-uuid-${5000 - index}`,
          Note: null,
          Author: null,
          AuthorEmail: null,
          CommitSha: null,
          Status: 0 as const,
          DateReleased: "2026-03-01T00:00:00Z",
          DatePublished: "0001-01-01T00:00:00",
        }));
      },
    },
  ),
  spawned(
    "deployments-list/limit",
    `scripts deployments list ${ALPHA} --limit 2 --output json`,
    "`--limit` (D6): the two most recent releases that are not deleted, from one request.",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-text",
    `scripts deployments list ${ALPHA} --limit 1`,
    "`--limit` in text mode: one row, which is not the live release. The script names a current release that the row does not show, so it is live and the address is printed.",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-across-pages",
    `scripts deployments list ${ALPHA} --limit 1500 --output json`,
    "`--limit` past the first page (D6): the second page is asked for by number alone, deleted releases are not counted, and no third request is sent once the limit is held.",
    { declared: ["D6"], api: longHistory(2500) },
  ),
  spawned(
    "deployments-list/limit-past-the-end",
    `scripts deployments list ${ALPHA} --limit 5000 --output json`,
    "`--limit` beyond the history (D6): reading stops at its end.",
    { declared: ["D6"], api: longHistory(1200) },
  ),
  spawned(
    "deployments-list/limit-twice",
    `scripts deployments list ${ALPHA} --limit 1 --limit 2`,
    "`--limit` given twice is refused before any request (D6).",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-without-a-value",
    `scripts deployments list ${ALPHA} --limit`,
    "`--limit` with no value is a usage error (D6).",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-zero",
    `scripts deployments list ${ALPHA} --limit 0`,
    "A limit of zero is refused before any request (D6).",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-fraction-json",
    `scripts deployments list ${ALPHA} --limit 1.5 --output json`,
    "A limit that is not a whole number is refused before any request (D6).",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/limit-not-a-number",
    `scripts deployments list ${ALPHA} --limit many`,
    "A limit that is not a number is refused before any request (D6).",
    { declared: ["D6"] },
  ),
  spawned(
    "deployments-list/not-found-json",
    `scripts deployments list ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body.",
    { declared: ["D21"] },
  ),
  spawned(
    "deployments-list/no-id-json",
    "scripts deployments list --output json",
    "No id and no link under JSON: an error naming `link`.",
  ),
  atTerminal(
    "deployments-list/picker",
    "scripts deployments list",
    [PICK_ALPHA, false],
    "The picker, the table, then the link offer.",
  ),
  spawned(
    "deployments-publish/force",
    `scripts deployments publish 3004 ${ALPHA} --force`,
    "The release is found by paging with a page size of 1000, published by its uuid, and the live hostnames are printed.",
  ),
  spawned(
    "deployments-publish/force-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "The publish document; no pull zone is read under JSON.",
  ),
  spawned(
    "deployments-publish/linked",
    "scripts deployments publish 3004 -f --output json",
    "With no script id the linked script is used; `-f` is --force.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "deployments-publish/release-not-found",
    `scripts deployments publish 4999 ${ALPHA} --force`,
    "An unknown release: an error with a hint, exit 1, no publish.",
  ),
  spawned(
    "deployments-publish/release-deleted-json",
    `scripts deployments publish 3002 ${ALPHA} --force --output json`,
    "A deleted release does not exist.",
  ),
  spawned(
    "deployments-publish/release-without-uuid",
    `scripts deployments publish 3001 ${ALPHA} --force`,
    "A release without a uuid cannot be published.",
  ),
  spawned(
    "deployments-publish/found-on-second-page",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "The lookup pages until the release is found (an API that pages as the spec describes).",
    {
      api: (fake) => {
        fake.state.pagedReleases = true;
        const entry = fake.state.scripts.get(IDS.alpha);
        if (!entry) return;
        const filler = Array.from({ length: 1000 }, (_, index) => ({
          Id: 9000 + index,
          Deleted: false,
          Code: null,
          Uuid: `release-uuid-${9000 + index}`,
          Note: null,
          Author: null,
          AuthorEmail: null,
          CommitSha: null,
          Status: 0 as const,
          DateReleased: "2026-03-01T00:00:00Z",
          DatePublished: "0001-01-01T00:00:00",
        }));
        entry.releases = [...filler, ...entry.releases];
      },
    },
  ),
  spawned(
    "deployments-publish/script-not-found-json",
    `scripts deployments publish 3004 ${MISSING} --force --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body.",
    { declared: ["D20"] },
  ),
  spawned(
    "deployments-publish/no-force-no-terminal",
    `scripts deployments publish 3004 ${ALPHA}`,
    "Without --force and without a terminal the gate fails with the --force hint; nothing is published.",
  ),
  spawned(
    "deployments-publish/no-force-no-terminal-json",
    `scripts deployments publish 3004 ${ALPHA} --output json`,
    "The same under JSON.",
  ),
  atTerminal(
    "deployments-publish/confirmed",
    `scripts deployments publish 3004 ${ALPHA}`,
    [true],
    "Confirmed at the prompt: published.",
  ),
  atTerminal(
    "deployments-publish/declined",
    `scripts deployments publish 3004 ${ALPHA}`,
    [false],
    "Declined: `Cancelled.` on stdout, exit 0, nothing published.",
  ),
  atTerminal(
    "deployments-publish/picker",
    "scripts deployments publish 3004",
    [PICK_ALPHA, true, false],
    "The picker, the confirmation, the publish, then the link offer.",
  ),
  atTerminal(
    "deployments-publish/picker-cancelled",
    "scripts deployments publish 3004",
    [CANCEL],
    "A cancelled pick: exit 1.",
  ),
  atTerminal(
    "deployments-publish/confirmed-under-json",
    `scripts deployments publish 3004 ${ALPHA} --output json`,
    [],
    "Under JSON nobody is asked to confirm, even at a terminal: --force is required, and nothing is published (D4). Before the move the confirmation opened and the release was published.",
    { declared: ["D4"] },
  ),
  spawned(
    "deployments-list/bad-limit-logged-out",
    `scripts deployments list ${ALPHA} --limit 0`,
    "The login is checked before the limit is looked at.",
    { auth: "none" },
  ),
  spawned(
    "deployments-list/no-id-logged-out",
    "scripts deployments list",
    "Login is checked before the missing id.",
    { auth: "none" },
  ),
  spawned(
    "deployments-publish/no-id-logged-out",
    "scripts deployments publish 3004 --force",
    "Login is checked before the missing id.",
    { auth: "none" },
  ),
  spawned(
    "deployments-list/unreadable-zone",
    `scripts deployments list ${ALPHA}`,
    "A pull zone that cannot be read: the table still prints, the zone's default hostname stands in, and a warning says which zone was left out (D7).",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "deployments-publish/unreadable-zone",
    `scripts deployments publish 3004 ${ALPHA} --force`,
    "A pull zone that cannot be read after publishing: the zone's default hostname stands in, and a warning says which zone was left out (D7). Before the move nothing was said.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "deployments-publish/api-refuses-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "A 400 from the publish route: `status` and `field` from the API's body.",
    {
      api: fault({
        method: "POST",
        path: /\/publish\//,
        status: 400,
        body: {
          ErrorKey: "release.invalid",
          Field: "Uuid",
          Message: "Cannot publish this release.",
        },
      }),
    },
  ),
];
