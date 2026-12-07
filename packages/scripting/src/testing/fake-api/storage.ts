/**
 * A stateful fake of a storage host: the four routes the storage client
 * sends (a listing, an upload, a download, a deletion), over a store of
 * zones and their files.
 *
 * **Written from the source of `@bunny.net/storage-sdk` 0.3.1**
 * (`dist/lib.js`), and from nothing else: no session with a storage host
 * was recorded (the owner's ruling, 2026-12-03). The request shapes, the
 * fourteen fields of a listed entry and the statuses the SDK words (400,
 * 401, 404 on a listing, an upload and a download) are the SDK's. What the source does
 * not say and the fake does all the same is in `STORAGE_INFERENCES`, each
 * line held by a test. Which 2xx an upload or a deletion answers, and
 * with what body, is not known either: the fake answers 201 and 200 with
 * no body, and nothing reads them. Nor is the content type a download
 * answers with: the fake sends `application/octet-stream`, and nothing
 * reads that either.
 *
 * It is a plain `(Request) => Promise<Response>` like the API's fake, and
 * a listener of its own: a storage host is another host, with another
 * credential. It accepts a zone's password and nothing else, the
 * account's key included.
 *
 * It accepts a new zone's password at once. A real storage host was seen
 * refusing it at first, and accepting it within about 10 s (2026-12-07): a
 * test that stands for that refusal makes it with a fault.
 */
import { createHash } from "node:crypto";
import { seedState } from "./seed.ts";

/** A file as a zone holds it. */
export interface FakeStoredFile {
  readonly bytes: Uint8Array;
  /** The checksum as a listing shows it. An upload stores the one computed from the bytes received, in upper case; a seed may hold anything, or none. */
  readonly checksum: string | null;
}

export interface FakeStorageZone {
  readonly id: number;
  readonly password: string;
  /** The zone's region, as the account's API states it (`DE`). */
  readonly region: string;
  /** Whether the account's API marks the zone deleted. The storage host itself does not look at it. */
  readonly deleted: boolean;
  /** Files by path: names joined by `/`, as they are, with no leading slash. In the order they were written. */
  files: Map<string, FakeStoredFile>;
  /** Directories that exist though nothing is under them. One that holds a file needs no entry. */
  directories: Set<string>;
}

/** What the fake storage host holds: the store the in-memory `StoredAssets`, `ZoneMarker` and `StorageZones` read and write too. */
export interface FakeStorageState {
  zones: Map<string, FakeStorageZone>;
  /** Region codes, in lower case, that have no storage host. For the in-memory port, which has no table of hosts to ask. */
  unsupportedRegions: Set<string>;
}

/** A zone as it is when the account's API has just created it: nothing in it. */
export const emptyZone = (
  given: Pick<FakeStorageZone, "id" | "password" | "region">,
): FakeStorageZone => ({
  ...given,
  deleted: false,
  files: new Map(),
  directories: new Set(),
});

/** A region code no storage host has, in the form an account gives one. */
export const UNSUPPORTED_REGION = "ZZ";

/** The SHA-256 of some bytes, as the fake lists it: hexadecimal, in upper case. */
export const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex").toUpperCase();

const text = (content: string): Uint8Array => new TextEncoder().encode(content);

const fileOf = (bytes: Uint8Array): FakeStoredFile => ({
  bytes,
  checksum: sha256Of(bytes),
});

/**
 * The storage of the seeded account: each of its storage zones, under its
 * seeded password, holding a few files. Among them a nested directory, a
 * file listed with no checksum, a directory with nothing in it, and a path
 * under a dot name, which a sync does not own.
 */
export const seedStorage = (): FakeStorageState => ({
  zones: new Map(
    seedState().storageZones.map((zone) => [
      zone.Name,
      {
        id: zone.Id,
        password: zone.Password,
        region: zone.Region,
        deleted: zone.Deleted,
        files: new Map<string, FakeStoredFile>([
          ["index.html", fileOf(text("<h1>seeded</h1>\n"))],
          ["img/logo.png", fileOf(new Uint8Array([137, 80, 78, 71, 0, 255]))],
          ["legacy.txt", { bytes: text("no checksum\n"), checksum: null }],
          [".bunny/assets.json", fileOf(text("{}\n"))],
        ]),
        directories: new Set(["empty"]),
      },
    ]),
  ),
  unsupportedRegions: new Set([UNSUPPORTED_REGION.toLowerCase()]),
});

/** One entry of a directory, as the store has it. */
export interface FakeStoredEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly length: number;
  readonly checksum: string | null;
}

/**
 * The entries of one directory of a zone (`""` is the root), in the order
 * the store holds them, which is no order a caller may rely on; nothing
 * when no such directory exists. The root always does.
 */
export const entriesIn = (
  zone: FakeStorageZone,
  directory: string,
): ReadonlyArray<FakeStoredEntry> | undefined => {
  const prefix = directory === "" ? "" : `${directory}/`;
  const entries: FakeStoredEntry[] = [];
  const directories = new Set<string>();
  const below = (path: string): string | undefined =>
    path.startsWith(prefix) && path.length > prefix.length
      ? path.slice(prefix.length)
      : undefined;
  const sub = (name: string): void => {
    if (directories.has(name)) return;
    directories.add(name);
    entries.push({ name, isDirectory: true, length: 0, checksum: null });
  };
  for (const [path, file] of zone.files) {
    const rest = below(path);
    if (rest === undefined) continue;
    const slash = rest.indexOf("/");
    if (slash >= 0) {
      sub(rest.slice(0, slash));
    } else {
      entries.push({
        name: rest,
        isDirectory: false,
        length: file.bytes.length,
        checksum: file.checksum,
      });
    }
  }
  let exists = directory === "" || entries.length > 0;
  for (const made of zone.directories) {
    if (made === directory) exists = true;
    const rest = below(made);
    if (rest === undefined) continue;
    exists = true;
    sub(rest.split("/")[0] ?? rest);
  }
  return exists ? entries : undefined;
};

export interface StorageLoggedRequest {
  readonly method: string;
  /** The path as it was sent, encoded. */
  readonly raw: string;
  /** The path with every name decoded. */
  readonly path: string;
  readonly accessKey: string | null;
  readonly checksum: string | null;
  readonly contentType: string | null;
  readonly accept: string | null;
  /** How many bytes of body arrived. */
  readonly bytes: number;
  status: number;
  /** False when no route matched. */
  handled: boolean;
}

export interface StorageFault {
  readonly method: string;
  /** The decoded path, exact, or a pattern over it. */
  readonly path: string | RegExp;
  readonly status: number;
  /** Sent as it is; nothing when left out. */
  readonly body?: string;
  readonly contentType?: string;
  /** A `Location` to answer with, for a status that redirects. */
  readonly location?: string;
  /** How many matching requests to answer; all of them when left out. */
  readonly times?: number;
  /** Lets this many matching requests through first. */
  readonly after?: number;
}

export interface FakeStorage {
  state: FakeStorageState;
  log: StorageLoggedRequest[];
  faults: StorageFault[];
  /** The most requests that were being answered at one time. */
  readonly mostInFlight: () => number;
  /** Awaited by each request before it is answered, when set: to hold requests open and count them. */
  hold: (() => Promise<void>) | undefined;
  handle: (request: Request) => Promise<Response>;
}

/**
 * What the fake does that the SDK's source does not say. Each line is an
 * assumption the client, the adapter and their tests share with this file;
 * `storage.test.ts` holds one test to each line, and fails when a line is
 * added or dropped without one.
 */
export const STORAGE_INFERENCES = [
  "a DELETE of nothing answers 404",
  "a GET of a directory's name, with no slash after it, answers 404",
  "a missing directory lists as 404",
  "a PUT creates the directories on the way",
  "a wrong key, or a zone that is not there, is 401",
  "names are percent-decoded",
] as const;

/** The fake's clock. Nothing in it moves. */
const NOW = "2026-03-05T12:00:00.000";

const empty = (status: number): Response => new Response(null, { status });

/** A listed entry, with the fourteen fields the SDK's schema names. */
const wireEntry = (
  zoneName: string,
  zone: FakeStorageZone,
  directory: string,
  entry: FakeStoredEntry,
  index: number,
) => ({
  Guid: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  StorageZoneName: zoneName,
  Path: `/${zoneName}/${directory === "" ? "" : `${directory}/`}`,
  ObjectName: entry.name,
  Length: entry.length,
  LastChanged: NOW,
  ServerId: 0,
  IsDirectory: entry.isDirectory,
  UserId: "00000000-0000-4000-8000-000000000000",
  ContentType: "",
  DateCreated: NOW,
  StorageZoneId: zone.id,
  Checksum: entry.checksum,
  ReplicatedZones: null,
});

export function createFakeStorage(options?: {
  state?: FakeStorageState;
}): FakeStorage {
  const state = options?.state ?? seedStorage();
  const log: StorageLoggedRequest[] = [];
  const faults: StorageFault[] = [];
  const seen = new Map<StorageFault, number>();
  let inFlight = 0;
  let most = 0;

  const faultFor = (method: string, path: string): StorageFault | undefined => {
    for (const fault of faults) {
      const matches =
        typeof fault.path === "string"
          ? fault.path === path
          : fault.path.test(path);
      if (fault.method !== method || !matches) continue;
      const count = seen.get(fault) ?? 0;
      seen.set(fault, count + 1);
      const skipped = fault.after ?? 0;
      if (count < skipped) continue;
      if (fault.times !== undefined && count - skipped >= fault.times) continue;
      return fault;
    }
    return undefined;
  };

  const answer = async (
    request: Request,
    url: URL,
    body: Uint8Array,
    entry: StorageLoggedRequest,
    names: ReadonlyArray<string> | undefined,
  ): Promise<Response> => {
    // A path that does not decode, or a name that decodes to hold a separator, names nothing.
    if (names === undefined) return empty(400);
    const directoryForm = url.pathname.endsWith("/");
    const [zoneName, ...rest] = directoryForm ? names.slice(0, -1) : names;
    const zone = zoneName === undefined ? undefined : state.zones.get(zoneName);
    if (
      zoneName === undefined ||
      zone === undefined ||
      entry.accessKey !== zone.password
    ) {
      return empty(401);
    }

    const fault = faultFor(request.method, entry.path);
    if (fault !== undefined) {
      return new Response(fault.body ?? null, {
        status: fault.status,
        headers: {
          ...(fault.body === undefined
            ? {}
            : { "content-type": fault.contentType ?? "text/plain" }),
          ...(fault.location === undefined ? {} : { location: fault.location }),
        },
      });
    }

    const path = rest.join("/");
    if (request.method === "GET" && directoryForm) {
      const entries = entriesIn(zone, path);
      if (entries === undefined) return empty(404);
      return Response.json(
        entries.map((one, index) =>
          wireEntry(zoneName, zone, path, one, index),
        ),
      );
    }
    if (request.method === "GET" && !directoryForm && rest.length > 0) {
      const file = zone.files.get(path);
      if (file === undefined) return empty(404);
      return new Response(file.bytes, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    if (request.method === "PUT" && !directoryForm && rest.length > 0) {
      const computed = sha256Of(body);
      if (
        entry.checksum !== null &&
        entry.checksum.toUpperCase() !== computed
      ) {
        return empty(400);
      }
      // Never the header echoed: what is listed is what arrived.
      zone.files.delete(path);
      zone.files.set(path, { bytes: body, checksum: computed });
      return empty(201);
    }
    if (request.method === "DELETE" && !directoryForm && rest.length > 0) {
      return empty(zone.files.delete(path) ? 200 : 404);
    }
    entry.handled = false;
    return Response.json(
      {
        Message: `fake storage: no route for ${request.method} ${url.pathname}`,
      },
      { status: 501 },
    );
  };

  async function handle(request: Request): Promise<Response> {
    inFlight += 1;
    most = Math.max(most, inFlight);
    try {
      const url = new URL(request.url);
      const body = new Uint8Array(await request.arrayBuffer());
      let names: ReadonlyArray<string> | undefined;
      try {
        const decoded = url.pathname
          .split("/")
          .slice(1)
          .map(decodeURIComponent);
        names = decoded.some((name) => name.includes("/"))
          ? undefined
          : decoded;
      } catch {
        names = undefined;
      }
      const entry: StorageLoggedRequest = {
        method: request.method,
        raw: url.pathname,
        path: names === undefined ? url.pathname : `/${names.join("/")}`,
        accessKey: request.headers.get("AccessKey"),
        checksum: request.headers.get("Checksum"),
        contentType: request.headers.get("Content-Type"),
        accept: request.headers.get("Accept"),
        bytes: body.length,
        status: 0,
        handled: true,
      };
      log.push(entry);
      if (fake.hold !== undefined) await fake.hold();
      const response = await answer(request, url, body, entry, names);
      entry.status = response.status;
      return response;
    } finally {
      inFlight -= 1;
    }
  }

  const fake: FakeStorage = {
    state,
    log,
    faults,
    mostInFlight: () => most,
    hold: undefined,
    handle,
  };
  return fake;
}
