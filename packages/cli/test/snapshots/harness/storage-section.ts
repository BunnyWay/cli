/**
 * The storage section of a feature snapshot: what a run sent to the fake
 * storage host, and what the host holds afterwards.
 *
 * A sync sends eight requests at a time, so the order in which uploads
 * arrive, and removals after them, is not the command's and is not
 * recorded: each is shown as a sorted set. The order of the phases is the
 * command's, and a sorted set cannot show it. So the builder reads the log
 * in order first, and fails the scenario when the phases interleave.
 */
import {
  type FakeStorageState,
  type LoggedRequest,
  type StorageLoggedRequest,
  ZONE_PASSWORD_FORM,
} from "@bunny.net/scripting/testing";

/**
 * Where a zone's marker is, below the zone's name. Written out here and
 * not imported: if the command moved its marker, the snapshots would show
 * a file uploaded under a dot name and no marker, which is the truth.
 */
export const MARKER = ".bunny/assets.json";

/** A marker longer than this is not one, and its bytes are not shown. */
const MARKER_SHOWN_LIMIT = 4 * 1024;

/** What the section is built from: the storage listener's log, and its store after the run. */
export interface StorageRun {
  readonly requests: ReadonlyArray<StorageLoggedRequest>;
  readonly zones: FakeStorageState["zones"];
}

type Kind =
  | "marker read"
  | "marker write"
  | "listing"
  | "download"
  | "upload"
  | "removal";

/** The zone a request names, and the path below it, from the decoded path. */
function target(request: StorageLoggedRequest): { zone: string; rest: string } {
  const [zone = "", ...rest] = request.path.split("/").slice(1);
  return { zone, rest: rest.join("/") };
}

function kindOf(request: StorageLoggedRequest): Kind | undefined {
  const { rest } = target(request);
  if (request.method === "GET") {
    if (request.raw.endsWith("/")) return "listing";
    return rest === MARKER ? "marker read" : "download";
  }
  if (request.method === "PUT") {
    return rest === MARKER ? "marker write" : "upload";
  }
  if (request.method === "DELETE") return "removal";
  return undefined;
}

/** The path as it was sent: encoded, so that no name can break a line of the snapshot. */
const line = (request: StorageLoggedRequest): string =>
  `${request.method} ${request.raw}`;

const answered = (request: StorageLoggedRequest): string =>
  `${line(request)} -> ${request.status}`;

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/** Lines sorted, each once; one that was sent more than once says how often. */
function sortedSet(lines: ReadonlyArray<string>): string[] {
  const counts = new Map<string, number>();
  for (const one of lines) counts.set(one, (counts.get(one) ?? 0) + 1);
  return [...counts]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([text, count]) => (count === 1 ? text : `${text} (${count} times)`));
}

/**
 * Fail on a log whose phases interleave, zone by zone. A sync writes the
 * marker before its first upload, removes nothing before its last upload,
 * and lists nothing once it removes.
 */
function assertPhases(
  scenario: string,
  requests: ReadonlyArray<StorageLoggedRequest>,
): void {
  const seen = new Map<
    string,
    { uploads: number; removals: number; listedSinceRemoval: boolean }
  >();
  const refuse = (request: StorageLoggedRequest, why: string): never => {
    throw new Error(
      `Scenario ${scenario}: the storage log is interleaved: ${why} (at ${line(request)}). The storage section shows uploads and removals as sets, so it cannot record this order.`,
    );
  };
  for (const request of requests) {
    const kind = kindOf(request);
    if (kind === undefined) {
      throw new Error(
        `Scenario ${scenario} sent the storage host a request that is no read, upload or removal: ${line(request)}`,
      );
    }
    const { zone } = target(request);
    const state = seen.get(zone) ?? {
      uploads: 0,
      removals: 0,
      listedSinceRemoval: false,
    };
    seen.set(zone, state);
    switch (kind) {
      case "marker read":
      case "download":
        break;
      case "marker write":
        if (state.uploads > 0) {
          refuse(request, "an upload came before the marker's write");
        }
        if (state.removals > 0) {
          refuse(request, "a removal came before the marker's write");
        }
        break;
      case "upload":
        if (state.removals > 0) {
          refuse(request, "a removal came before the last upload");
        }
        state.uploads += 1;
        break;
      case "listing":
        if (state.removals > 0) state.listedSinceRemoval = true;
        break;
      case "removal":
        if (state.listedSinceRemoval) {
          refuse(request, "a listing came between two removals");
        }
        state.removals += 1;
        break;
    }
  }
}

function indent(text: string, by = "  "): string {
  return text
    .split("\n")
    .map((one) => (one === "" ? "" : `${by}${one}`))
    .join("\n");
}

function titled(title: string, lines: ReadonlyArray<string>): string {
  return lines.length === 0
    ? `${title}: (none)`
    : `${title}:\n${lines.map((one) => indent(one)).join("\n")}`;
}

/** What the store holds: each zone's files with their lengths, the marker with its bytes, and the directories nothing is under. */
function storedTree(zones: FakeStorageState["zones"]): string[] {
  const lines: string[] = [];
  for (const name of [...zones.keys()].sort(byCodeUnit)) {
    const zone = zones.get(name);
    if (zone === undefined) continue;
    const entries: Array<[string, string[]]> = [];
    for (const [path, file] of zone.files) {
      const shown = [`${JSON.stringify(path)} (${file.bytes.length} bytes)`];
      if (path === MARKER && file.bytes.length <= MARKER_SHOWN_LIMIT) {
        // A marker holds a format version and a script's id: nothing to keep out of a snapshot.
        shown.push(
          `  bytes: ${JSON.stringify(new TextDecoder().decode(file.bytes))}`,
        );
      }
      entries.push([path, shown]);
    }
    for (const directory of zone.directories) {
      const holds = [...zone.files.keys()].some((path) =>
        path.startsWith(`${directory}/`),
      );
      if (!holds) {
        entries.push([
          directory,
          [`${JSON.stringify(`${directory}/`)} (empty directory)`],
        ]);
      }
    }
    entries.sort(([a], [b]) => byCodeUnit(a, b));
    lines.push(
      titled(
        `zone ${JSON.stringify(name)}`,
        entries.flatMap(([, shown]) => shown),
      ),
    );
  }
  return lines;
}

/**
 * The section, or an error when the log is not one a snapshot of sets can
 * stand for.
 *
 * Requests are counted by credential, reads included, on both listeners.
 * The storage host's: those that carried the password of the zone they
 * named, and those that carried anything else (no credential, the
 * account's key, another zone's password). The API's: those that carried a
 * storage zone's password. The passwords themselves are never written.
 *
 * The last two counts are held to zero: a run that sent the storage host
 * a request with anything but the password of the zone it names, or the
 * API a zone's password, fails its scenario, so that a credential sent to
 * the wrong place cannot become the snapshot by being regenerated. A
 * scenario that means to show such a request says so
 * (`strayCredentials`), and its counts are then shown as they are.
 */
export function storageSection(
  scenario: string,
  storage: StorageRun,
  apiRequests: ReadonlyArray<LoggedRequest>,
  expects: { readonly strayCredentials?: boolean } = {},
): string {
  assertPhases(scenario, storage.requests);

  const of = (...kinds: Kind[]): StorageLoggedRequest[] =>
    storage.requests.filter((request) => {
      const kind = kindOf(request);
      return kind !== undefined && kinds.includes(kind);
    });

  const own = storage.requests.filter((request) => {
    const zone = storage.zones.get(target(request).zone);
    return zone !== undefined && request.accessKey === zone.password;
  }).length;

  const passwords = new Set(
    [...storage.zones.values()].map((zone) => zone.password),
  );
  const leakedToApi = apiRequests.filter(
    (request) =>
      request.accessKey !== null &&
      (passwords.has(request.accessKey) ||
        ZONE_PASSWORD_FORM.test(request.accessKey)),
  ).length;

  const elsewhere = storage.requests.length - own;
  if (expects.strayCredentials !== true) {
    if (elsewhere > 0) {
      throw new Error(
        `Scenario ${scenario}: ${elsewhere} of its requests to the storage host carried something else than the password of the zone they name. If the scenario means to show that, declare \`strayCredentials: true\` on it.`,
      );
    }
    if (leakedToApi > 0) {
      throw new Error(
        `Scenario ${scenario}: ${leakedToApi} of its requests to the API carried a storage zone's password. If the scenario means to show that, declare \`strayCredentials: true\` on it.`,
      );
    }
  }

  const parts = [
    titled(
      // In the log's order: `of` keeps the order of the requests, and nothing sorts them after it.
      "marker, its reads and writes in order",
      of("marker read", "marker write").map(answered),
    ),
    titled(
      "reads, as a set",
      sortedSet(of("listing", "download").map(answered)),
    ),
    titled(
      "uploads, as a sorted set",
      sortedSet(
        of("upload").map(
          (request) =>
            `${line(request)} (${request.bytes} bytes) -> ${request.status}`,
        ),
      ),
    ),
    titled("removals, as a sorted set", sortedSet(of("removal").map(answered))),
    titled("credentials seen by the storage host", [
      `requests with the password of the zone they name: ${own}`,
      `requests with anything else: ${elsewhere}`,
    ]),
    `requests to the API with a storage zone's password: ${leakedToApi}`,
    titled("stored after the run", storedTree(storage.zones)),
  ];
  return `storage:\n${parts.map((part) => indent(part)).join("\n")}`;
}
