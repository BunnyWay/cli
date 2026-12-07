# @bunny.net/effect-kit

What a command family on Effect v3 needs below the CLI: the failures of an API call, a client accessor, the HTTP transport, the account a key belongs to, the services a headless use case needs from its host (the program that embeds the kit: here, the CLI), and the helpers to test all of it. It names no family and no command, and it is private to this repository: the CLI consumes it as source.

Its entry points:

## `@bunny.net/effect-kit/api`

```typescript
import { apiClient, withApiFailures } from "@bunny.net/effect-kit/api";

const widgetsLayer = Layer.effect(
  Widgets,
  Effect.gen(function* () {
    const example = yield* apiClient(ExampleApi, access);
    return {
      get: (id) =>
        Effect.flatMap(example, (api) => withApiFailures(api.getWidget({ path: { id } }))).pipe(
          Effect.map((response) => response.value),
        ),
    };
  }),
);
```

- `apiClient(Client, access)` is yielded once, where the layer is built, and gives the client as an effect to run at each call. `access` yields the credential and the base URL together; it runs when the client is first used, and its result is kept, through `settledOnce`.
- `settledOnce(effect)` gives an effect that runs `effect` when it is first used and keeps its success or its failure for every use after that. Concurrent first uses run it once between them. A first use interrupted from outside (a timeout, Ctrl-C) keeps nothing, and the next use runs it again; `Effect.cached` would keep the interruption and fail every later use with it. It takes an effect with no requirements, so the caller provides them first. It is for what is asked once per run: `apiClient` keeps a credential with it, and the storage layer of `@bunny.net/scripting/storage` keeps where storage is reached.
- `withApiFailures(effect)` maps what a generated operation fails with to `ApiRejected`, `ApiDrift`, `ApiGarbled`, `ApiUnreachable` or `ApiInputRejected`. `NotLoggedIn` and `ProfileNotFound` are the failures of an `access` with no credential to give.
- `doneOnAnySuccess(effect)` is for a write whose answer is not read: any 2xx whose body is empty or JSON is done, whatever status the spec declares, and a 2xx carrying text stays the failure it is.
- `undeclaredSuccessBody(failure)` is for a write whose answer is read (a creation's): the JSON body sent under a success status the spec does not declare, undecoded, for the adapter to read with its own schema; none for anything else.
- `bunnyHttpClient({ userAgent, trace?, withhold? })` is the `HttpClient` layer every client is given. `trace` receives each request and response, redacted, and never a header. `withhold` lists property names a host leaves out of traced bodies besides the secret-named ones, by whole name without regard to case. It is for content that is not a credential and still should not be logged, such as a script's source. Each call builds its own copy of the platform's fetch client, so two transports merged in one layer build keep their own `fetch`, `trace` and `withhold`; a `FetchHttpClient.layer` written bare is still the platform's one shared value, and two of those in one build send through the first one's fetch.
- `untracedBodies(effect)` and `withoutAnswerBodies(effect)` are for an operation whose answer holds what redaction by name cannot be trusted with, such as a whole zone with its passwords, origin and rules. An adapter over the account's API applies both to the same operation; an adapter whose failures keep nothing of an answer, as the scripting package's storage adapter, applies `untracedBodies` alone. `untracedBodies` covers the trace: for the requests `effect` sends, `trace` receives the request line and the status line, and a `body-not-shown` event for each side that has a body. Neither body is cloned or read for it, so an answer that never ends is bounded by whoever reads it. Whether an answer has a body is told without reading it: none at all, or a `Content-Length` of 0, is no body. The mark travels as the platform's per-request `FetchHttpClient.RequestInit` service under a symbol key private to the transport, added to the options already in context. It is never a request header, it ends with `effect`, and it does not reach a request in flight beside it. A `RequestInit` provided inside `effect` replaces the mark, as the platform replaces any service. `withoutAnswerBodies` covers the failures: an `ApiDrift` has its cause replaced by the description `describeKnownCause` gives of it (the operation, the status, field paths), so `describeCause` prints no body afterwards and the failure holds none, and an `ApiGarbled` has an empty `excerpt`. It is applied last, after `withApiFailures` and after `doneOnAnySuccess` or `undeclaredSuccessBody`, which read what it removes; applied before them, a write answered with an undeclared 2xx stays a failure. It leaves `ApiRejected` as it is: the message, the field and the validation errors of a refusal are read from one of the API's error shapes and are shown, and nothing else of an error body was ever kept.
- `Account` is the account the run's key belongs to: `id` gives its `AccountId`, an opaque text that is not empty. `accountLayer(access)` is the live layer: `GET /user`, an operation declared by hand in the kit because the API's specification does not have the route, sent through `apiClient` and so with the credential, the host and the transport of every other call. Nothing is asked until `id` is first run, and the result is then kept with `settledOnce`, a failure included: one request per run at most. `id` fails with the failures of any call, and with `AccountIdMissing` when the answer's `AccountId` is left out, `null` or empty (`accountIdFrom` is that rule). The answer also holds a name and an email address, so the request is made under `untracedBodies` and its failures go through `withoutAnswerBodies`. Its contract (`src/api/account.contract.ts`) runs in the kit on the live layer over a loopback listener and on `fixedAccount`.
- `describeCause(cause)` describes a failure's cause. For a decode or an input failure, whose own message quotes the response or the request, it uses field paths and what the schema expected, never the value found. For an undeclared status it shows the body, redacted by name, and for any other error the first line of the message, capped and redacted: both are a best effort, for `--verbose`. `describeKnownCause` describes only the causes whose structure it knows, from the operation, the status, the request line and field paths, with no body and no message, or gives nothing.
- `redactBody` and `redactText` are the redaction the transport and `describeCause` use. A property is redacted by its name: one that names a key, a password, a secret, a token, credentials, an authorization, a cookie or a certificate. The exception is a name that ends in `type` (`CertificateKeyType`, `token_type`): it says of what sort a secret is and holds none, so its value is kept. Both take, as does `describeCause`, a set of withheld names built by `withheldNames([...])`, which lower-cases them. Withheld names are applied to JSON, parsed or as text; a `Name: value` line in plain text is redacted for secret names only, since a withheld name is an ordinary word there (`Error code: 502`). A host gives the same list to its transport and to its failure descriptions, so that what it withholds is withheld in both.

## `@bunny.net/effect-kit`

Host services, as `Context.Tag`s with typed failures. Each has a contract.

| Service            | Does                                                                                                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ProjectDirectory` | Finds a project root by its manifest; reads, writes and removes files under `.bunny/`, owner-only; reads and removes a file there without following a link                            |
| `ProcessRunner`    | Runs a command from an argument array, without the host's credentials, killed if its fiber is interrupted                                                                             |
| `Progress`         | Shows a labelled step until its scope closes                                                                                                                                          |
| `EnvFile`          | Finds a dotenv file and returns its entries                                                                                                                                           |
| `ProjectConfig`    | Finds the nearest `bunny.jsonc` upward, or the working directory's own, and returns its text and its path; says where the search starts and which directory a file is in; rewrites it |

`ProjectDirectory.write` fails with `UnsafeProjectPath` when a symbolic link would take the write out of the project, or when the name given is not one file name. `read` and `write` fail with `ProjectFileUnavailable` when the system refuses the file: a directory in its place, no permission, or a link to itself. `readPlain` and `remove` fail with it only for what the system refuses once their own checks have passed (no permission); what is not a plain file is `ProjectFileNotPlain`, below. A file where the state directory should be fails a `write` with `ProjectFileUnavailable` too, and is an absence for `read` and `remove`. The failure carries the path, the operation and the system's code, never its message. A file that does not exist is still an absence, not a failure.

`ProjectDirectory.readPlain(root, name)` is the read of a caller that goes on to act on the file (write what it holds elsewhere, then remove it), and so needs it to be the file it seems to be. It answers none when the file, or the state directory, is not there. It fails with `ProjectFileNotPlain { path, why }` and reads nothing when the state directory is a symbolic link (`directory-link`), the name is one (`link`), the name is a directory or anything else that is not a file (`not-file`), or the file is longer than `PLAIN_FILE_LIMIT` bytes, 65536 (`too-long`). No link is followed: the live implementation checks the name with `lstat`, opens it without following a link and without blocking, and judges the opened descriptor again before it reads. `read` is unchanged and follows links: it is for a caller that only reads.

`ProjectDirectory.remove(root, name)` removes the name itself, never what a link there leads to, and resolves with whether it existed. It refuses the same things as `readPlain`, with `ProjectFileNotPlain` and nothing removed, apart from the length. Two limits are recorded and not closed. The check and the removal (and the check and the open) are separate calls on a path, since the runtime has no removal relative to an open directory: someone who can write in the project and swaps `.bunny` for a link between the two has a file of that name read or removed elsewhere. And where the system has no open-without-following (Windows), the `lstat` check is all there is.

`ProjectConfig.read` knows no section of the file and parses nothing. The nearest `bunny.jsonc` that is there and cannot be read fails with `ProjectFileUnavailable` and is never passed over for one further up; who the file belongs to is not asked. `readHere()` is the same read of one name: the `bunny.jsonc` of the working directory itself, or none when nothing there has that name. It looks in no directory above, fails as `read` does for a file that is there and cannot be read, and answers the service's own object, which `directoryOf`, `writable` and `rewrite` take as they take `read`'s. `directory` is where the search starts. `directoryOf(file)` is the directory of the name a `read` or a `readHere` found the file at, which is where a caller looks for what is beside the file; for a `bunny.jsonc` that is a symbolic link it is the directory of the link's name, not of where it leads, and a file the service did not hand out is a defect, as for `rewrite`. `serialiseEnvEntries` gives the text of a dotenv file; writing it is the job of whoever owns the destination. The live implementations are the host's: this package uses no `Bun` API outside `testing`.

`ProjectConfig.rewrite(file, change)` changes the text of the file a `read` or a `readHere` answered: `change` is handed the text as it is now and answers the new text or a refusal. The file is opened once, read and written through that one opening with the length set last, never created, and followed through a link (unlike `ProjectDirectory.write`). `writable(file)` asks the system first. Both take the very object that read answered: each service remembers the path of what it handed out (`handedOut`, a registry that never reads the object's fields) and a copy or another service's object is a defect. Every failure is a `ProjectFileUnavailable` with `operation: "write"`.

## `@bunny.net/effect-kit/testing`

```typescript
import { effectTest, fakeApi, runContract } from "@bunny.net/effect-kit/testing";

effectTest("reads a widget", () =>
  Effect.gen(function* () {
    const mount = yield* fakeApi(handler).inMemory;
    // provide mount.http, point the client at mount.baseUrl
  }),
);
```

- `effectTest(name, () => effect)` is `test` for an effect. A failure and a defect both fail the test; flip the effect to assert on an expected failure. `effectTest.clocked` runs under `TestClock`.
- `defineContract(port, cases)` states a port's behaviour once, and `runContract(contract, implementations)` runs it against each implementation, with a fresh subject per case.
- `fakeApi(handler)` mounts one `(Request) => Response` handler two ways, `inMemory` and `served` (a loopback socket), both behind `bunnyHttpClient`.
- In-memory host services: `memoryProjectDirectory`, `memoryProcessRunner`, `memoryEnvFile`, `memoryProjectConfig`, `recordingProgress`, and `MemoryFiles`, a file tree with symbolic links. `memoryProjectDirectory(files, refusals)` takes a `MemoryDirectoryRefusals` (`{ read?, remove? }`): set a system code on it and the next reads or removals of a file that is there fail with `ProjectFileUnavailable` and that code, for the refusals a tree in memory cannot stand for by its shape. A test sets and clears them as it goes. A file of `memoryProjectConfig` (`MemoryConfigFile`) is a text, with `unwritable` set to a system code when no write is to be taken, or `unwritableAfter: { writes, code }` for a file that takes that many rewrites and then refuses every write with the code, which is how a test fails the second of two rewrites and not the first; or `unreadable`, a code, for a file that cannot be read.
- `fixedAccount(answered)` is `Account` with no request: it reads `answered` by the live layer's rule, so a text is the id and `null` or an empty text is `AccountIdMissing`. `failingAccount(failure)` fails every use with `failure`.
- The host services' contracts (`projectDirectoryContract` and the others), for a host to run against its live implementations.
- `ExampleApi` and `exampleFake`: a small client built on the same runtime as the generated ones, and its stateful fake, for testing what is built on clients without a generated package.
