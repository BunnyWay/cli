# @bunny.net/storage-client-effect

A client for the files of one storage zone, over `HttpClient` from `@effect/platform`: list a directory, upload a file, download a file up to a limit, remove a file. It is private to this repository, and the scripting package consumes it as source.

It was written from the source of `@bunny.net/storage-sdk` 0.3.1 (`dist/lib.js`) and from nothing else. No session with a storage host was recorded, so what the hosts answer is known only as far as that source says it. "What is assumed and not known" lists the rest.

It is meant to be swapped for a published Effect client for storage when there is one. For that reason it imports nothing of the workspace, in its tests too: its dependencies are `effect` and `@effect/platform`. One file outside the package is built on it, `packages/scripting/src/storage/adapters/http-stored-assets.ts`, and the swap is a change to that file. The adapter of a zone's marker beside it (`http-zone-marker.ts`) imports no client: it is built on the read and the write that file exports. `packages/cli/src/core/effect/boundary.test.ts` holds both: `storageClientRule` reads this package, and `storageClientImporterRule` reads every `.ts` file under `packages/` and `scripts/`, a build's output apart, for who imports it. That rule allows three paths: the adapter, the adapter's test, and `packages/scripting/src/testing/storage.ts`, which imports the testing entry.

## Using it

```typescript
import { baseOf, make } from "@bunny.net/storage-client-effect";
import { Effect, Option, Redacted, Stream } from "effect";

const program = (password: Redacted.Redacted<string>, sha256: string) =>
  Effect.gen(function* () {
    const base = yield* baseOf("de"); // none for a region that is not in the table
    const client = yield* make({ base, zone: "my-zone", accessKey: password });
    yield* client.upload("img/logo.png", Stream.make(new Uint8Array([137, 80])), { sha256 });
    return yield* client.list(Option.some("img"));
  });
// An `HttpClient` layer is provided beside it.
```

Unlike a generated client, the credential is an argument of `make` and is not read from context: which zone, and so which password, is known only at run time. `make` requires `HttpClient.HttpClient` and sends every request through it. Of `base` it uses the origin and nothing else.

## Exports

From `@bunny.net/storage-client-effect`:

- `make(options)`, with `StorageClientOptions` (`base`, `zone`, `accessKey`) and the `StorageClient` it gives (`list`, `upload`, `download`, `remove`).
- `Accepted`, the answer of an upload and of a removal, and `StorageEntry`, one entry of a listing.
- `LISTING_LIMIT`, how much of a listing's body is read: 16 MiB.
- `regions`, the table of storage hosts by region code in lower case, frozen, and `baseOf(region)`, which answers the host as a `URL` or none. The table is written from `regions.addr` of the SDK. No other source file of the Effect stack writes it: the scripting package hands it on as `STORAGE_REGIONS`. Two tests write the nine hosts out again to compare with (`regions.test.ts` here, `adapters/base-for.test.ts` in the scripting package), and `packages/cli/src/commands/scripts/storage-regions.test.ts` compares the table entry by entry with the SDK's own exports, and fails when either side has a region the other lacks. The commands of `bunny storage` do not read it.
- `segmentRefusal(name)` and `segmentsOf(path)`, the rule of what one segment of a path may be, with `SegmentRefusal` (`"empty"`, `"dot"`, `"separator"`, `"invisible-character"`, `"ill-formed"`).
- The failures, below, and their unions per operation: `ListFailure`, `UploadFailure`, `DownloadFailure`, `RemoveFailure`, `StorageClientFailure`.

From `@bunny.net/storage-client-effect/testing`: `guardedHttp`, `isLoopback` and `NotLoopback`, the loopback guard of "Tests" below.

## The requests

Every request carries the header `AccessKey: <the zone's password>`. That header is the one place the password is revealed, in `client.ts`.

No tracing span is made for a request (`HttpClient.withTracerDisabledWhen`). The platform records every request header on its `http.client` span and redacts only a fixed few names, and `AccessKey` is not one of them, so a span would hold the password in clear. `client.test.ts` ("the tracing span") holds it with a recording tracer: the four operations make no span, and the control, the same header sent through the platform's client directly, records the password.

Each answer is tied to a scope (`HttpClient.withScope`) that ends with the operation. An answer whose body is not read, as for an upload, a removal, and a listing or a download answered with an error status or given up on, is closed then and not when memory is collected. `client.test.ts` holds it: a removal answered 500 with a body that never ends is `StorageClientRejected`, and the listener sees the body cancelled once the operation has ended.

| Operation                        | Request                                                                                                                | What is taken from the answer                                                                                 |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `list(directory)`                | `GET <base>/<zone>/<directory>/`, with `Accept: application/json`; `Option.none()` is the root, `GET <base>/<zone>/`   | on a 2xx, a JSON array; of each entry `ObjectName`, `IsDirectory`, `Length` and `Checksum` (a string or null) |
| `upload(path, body, { sha256 })` | `PUT <base>/<zone>/<path>`, `Content-Type: application/octet-stream`, `Checksum: <sha256>` as given, the body a stream | that it was a 2xx: `Accepted`                                                                                 |
| `download(path, { limit })`      | `GET <base>/<zone>/<path>`, with no header but the password                                                            | on a 2xx, the body's bytes when they are at most `limit`                                                      |
| `remove(path)`                   | `DELETE <base>/<zone>/<path>`                                                                                          | that it was a 2xx: `Accepted`                                                                                 |

- Every segment of a path, the zone's name included, is percent-encoded with `encodeURIComponent`. The SDK does not encode a name itself: it appends the path to the URL's `pathname`, and only what the URL parser escapes is escaped.
- Refused before any request, with `StorageClientPathRefused`: an empty path, an empty segment (`a//b`), a leading or trailing `/`, a segment that is `.` or `..`, a backslash, a character that is not seen (a control character, a line or paragraph separator, a mark that sets the direction of text, a zero-width character, a tag), and a name that is not well-formed text (a lone surrogate, reason `ill-formed`), which cannot be encoded into a URL. The zone's name is held to the rule of one segment.
- A path never ends with `/`, so the directory form of a deletion cannot be sent: `remove("a/")` is refused.
- What else an entry of a listing holds is not decoded, so it cannot fail the read.
- A listing's body is read up to `LISTING_LIMIT`, and the read stops at the first chunk that passes it: a longer one is `StorageClientAnswerUnread`, and the client stops reading it. `client.test.ts` holds a valid JSON listing one byte over the limit as unread and one byte under as read, and a listing that never ends as given up on and closed.
- A download's body is read the same way, up to the `limit` its caller gives, in bytes: a body of exactly the limit is read, and a longer one is `StorageClientAnswerUnread`, of which nothing is kept. A limit that is not a number reads nothing. `client.test.ts` holds a body one byte under the limit, at it and one byte over it, and a body that never ends as given up on and closed. A download is for a small file whose size its caller bounds (the marker of a zone): it answers the bytes whole and is no stream.
- A file that is not there is `StorageClientNotFound`, the failure a 404 is on every operation, and not an absent value: `download` answers as `list` and `remove` do, and its caller decides what a missing file means.

## Accepted is not done

An upload or a removal that succeeds answers `Accepted`: the host answered with a 2xx. Which 2xx it was and what its body said are not read, since the SDK's source gives nothing to read them against. Whoever needs to know that a file is in the zone lists it and compares.

## The failures

| Failure                               | When                                                                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StorageClientUnauthorized`           | The host answered 401                                                                                                                                   |
| `StorageClientNotFound`               | The host answered 404                                                                                                                                   |
| `StorageClientRejected { status }`    | Any other status that is not a 2xx. Nothing of the body is read                                                                                         |
| `StorageClientUnreachable { code }`   | No answer was had: the host could not be reached, a redirect could not be followed, or redirects went round                                             |
| `StorageClientAnswerUnread`           | `list`: a 2xx whose body is not a JSON array of entries, or is longer than `LISTING_LIMIT`. `download`: a 2xx whose body is longer than the limit given |
| `StorageClientPathRefused { reason }` | The path or the zone's name is not one the client sends. Nothing was sent                                                                               |

- **None keeps a cause**, a header, a URL or a body. A transport error holds the request it failed on, and `JSON.stringify` of one prints the `AccessKey` header. `client.test.ts` serialises and inspects every failure and counts the password in it, with a control: an object shaped as a failure that kept the transport's cause, the header in it, is counted.
- `code` is the system's or the runtime's code when it is a word of capitals, digits and underscores of at most 40 characters, and `UNKNOWN` otherwise. It is looked for on the transport's cause and up to three causes below it. `client.test.ts` holds the rule in a table, on a transport that fails with a cause the test makes. Redirects that go round end with the code `UNKNOWN`: the runtime's name for them, `TooManyRedirects`, is not a word of capitals. That was measured, and the test of the loop asserts the failure's tag alone.
- The failures are typed per operation: `upload` and `remove` cannot answer `StorageClientAnswerUnread`. A test at the level of types in `client.test.ts` holds that only `list` and `download` can, and that a download's failures are the listing's.
- `upload` is typed over its body's error, `E`. A body that fails while it is being sent is the upload's failure, as it failed, and never a storage failure. A body that dies is a defect of the upload, and not `StorageClientUnreachable`. A host that answers without reading the body has answered, and its answer stands: a 401 sent at once is `StorageClientUnauthorized`, whatever the body would have done later.

## Redirects

The client adds and removes nothing for a redirect: the transport follows, as the SDK does, and the zone's password goes with every hop. What that comes to was measured on loopback through the platform's fetch client, and `redirect.test.ts` holds each row:

- A streamed upload answered 301, 302, 307 or 308 fails with `StorageClientUnreachable`. By then the first host has received the password and the whole body. The second host receives nothing.
- A streamed upload answered 303 becomes a `GET` to the second host, with the password, and that host's 2xx comes back as `Accepted`. Nothing was uploaded.
- A listing answered 301, 302, 303, 307 or 308 is followed, with the password.
- A download answered 301, 302, 303, 307 or 308 is followed as a `GET`, with the password, and the second host's body is the answer, held to the same limit.
- A removal answered 301, 302, 307 or 308 is sent again as a `DELETE` to the second host, with the password. Only 303 turns it into a `GET`.
- Redirects that go round end as `StorageClientUnreachable`, after a bounded number of requests that each carried the password.

These are facts about the platform's fetch client under Bun, not choices of this package. A change of either shows in that test.

## What is assumed and not known

- The wire is one reading of the SDK's source. The fake storage host of the scripting package (`packages/scripting/src/testing/fake-api/storage.ts`) was written from the same reading, so the two agree by construction and neither checks the other against a real host.
- Which 2xx an upload or a removal answers, and with what body.
- Whether the host enforces the `Checksum` header. The client sends it and relies on nothing.
- The letter case of a checksum, sent and listed. The client sends what it is given and hands back what is listed.
- What a removal of nothing answers. The SDK reads only whether a deletion's answer is a 2xx. A 404 is `StorageClientNotFound` here, on every operation.
- Whether the host folds names by case or by Unicode form.
- Whether the host decodes a percent-encoded name as the client means it. The SDK does not encode a name itself: only what the URL parser escapes is escaped.
- An upload's body is sent chunked, with no `Content-Length`: the platform removes the header for a stream. Measured once, on 2026-12-03 (Bun 1.4.4, `@effect/platform` 0.97.2), and held by no test.
- What a download answers for a file that is not there. The SDK's `download` throws on any status that is not a 2xx; a 404 is taken as "not there" here, and nothing was recorded that says so.
- `LISTING_LIMIT` and a download's `limit` bound what the client reads. A transport that reads a body before the client does, as the CLI's trace does under `--verbose`, is bounded by neither. The scripting package's adapter makes its listings and the marker's download under the kit's `untracedBodies`, so the CLI's trace reads neither.

## Tests

No test sends a request to a storage host. The two files that send requests, `client.test.ts` and `redirect.test.ts`, start listeners of their own on `127.0.0.1` and build their transport with `guardedHttp` from `src/testing/guarded.ts`: the platform's fetch client behind a `fetch` that fails with `NotLoopback` when the host of a request is not `127.0.0.1` or `[::1]`. `regions.test.ts` sends nothing. The table of hosts is production's, so a test that forgot to hand `make` a loopback base would otherwise send a password out.

The guard sees a request's first hop. A redirect is followed inside the native `fetch`, so the redirect rows name loopback addresses in their `Location` themselves. `guarded.test.ts` is the guard's own test.

`storageClientRule` fails a test of this package that calls `make` without importing the guard, and one that names `FetchHttpClient` itself; the guard's own test is the one file it does not read for either.
