import { Either, Option } from "effect";
import { StorageEndpointRefused } from "./failures.ts";

const made = Symbol("StorageEndpoint");

/** The loopback literals an override may name. Nothing that has to be resolved: `localhost` is a name. */
const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]"]);

/**
 * Where storage is reached in this run: the hosts of the region table, or
 * one loopback address in their place. Only `storageEndpointFrom` makes
 * one. A cast still typechecks; what refuses a forged one is the check
 * where it is spent (`StorageEndpoint.is`, in the adapter's `baseFor`).
 *
 * The override is held as text, the address that was accepted, and not as
 * a `URL` that could be changed after the check.
 */
export class StorageEndpoint {
  readonly #made = made;
  readonly #override: string | undefined;

  /** @internal */
  constructor(token: typeof made, override: Option.Option<string>) {
    if (token !== this.#made) {
      throw new Error("A StorageEndpoint is made by storageEndpointFrom.");
    }
    // Held as text behind a private field: nothing outside can change the address once it was accepted.
    this.#override = Option.getOrUndefined(override);
    Object.freeze(this);
  }

  /** The address every request goes to in place of a region's host; none when the region table is in force. */
  get override(): Option.Option<string> {
    return Option.fromNullable(this.#override);
  }

  static is(value: unknown): value is StorageEndpoint {
    return typeof value === "object" && value !== null && #made in value;
  }
}

// The class itself is closed too: replacing its getter would re-aim every endpoint that was ever accepted.
Object.freeze(StorageEndpoint.prototype);

/** The address an override's text names, when it is one that is accepted. */
const loopbackAddress = (text: string): Option.Option<string> => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return Option.none();
  }
  const accepted =
    url.protocol === "http:" &&
    LOOPBACK.has(url.hostname) &&
    // A port the parser kept: `:80` is dropped as the scheme's own, and no port at all is the same.
    url.port !== "" &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    // Nothing else the parser kept: an empty query or fragment is in the address and not in the fields above.
    url.href === `${url.origin}/`;
  return accepted ? Option.some(url.origin) : Option.none();
};

/**
 * The one constructor of a `StorageEndpoint`.
 *
 * - No override, the API at its production address: the region table.
 * - No override, the API elsewhere: refused, with which of the two moved
 *   it. Decided by whether an address was given at all, never by comparing
 *   addresses: the variable set to production's own address refuses too.
 * - An override whose parsed host is `127.0.0.1` or `[::1]`, over `http`,
 *   with an explicit port that survives parsing, no credentials, no path,
 *   no query and no fragment: that address, whatever the API's is.
 * - Any other override: refused, and nothing of its text is kept.
 */
export const storageEndpointFrom = (given: {
  /** The text given as the storage address for this run, if any. */
  readonly override: Option.Option<string>;
  /** What gave the API another address for this run, if anything did. */
  readonly apiElsewhere: Option.Option<"variable" | "profile">;
}): Either.Either<StorageEndpoint, StorageEndpointRefused> => {
  if (Option.isSome(given.override)) {
    return Option.match(loopbackAddress(given.override.value), {
      onNone: () =>
        Either.left(
          new StorageEndpointRefused({ reason: { kind: "override-refused" } }),
        ),
      onSome: (address) =>
        Either.right(new StorageEndpoint(made, Option.some(address))),
    });
  }
  return Option.match(given.apiElsewhere, {
    onNone: () => Either.right(new StorageEndpoint(made, Option.none())),
    onSome: (by) =>
      Either.left(
        new StorageEndpointRefused({ reason: { kind: "api-elsewhere", by } }),
      ),
  });
};
