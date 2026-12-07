# @bunny.net/effect-kit

What a command family on Effect v3 needs below the CLI: the failures of an API call, a client accessor, the HTTP transport, the services a headless use case needs from its host (the program that embeds the kit: here, the CLI), and the helpers to test all of it. It names no family and no command, and it is private to this repository: the CLI consumes it as source.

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

- `apiClient(Client, access)` is yielded once, where the layer is built, and gives the client as an effect to run at each call. `access` yields the credential and the base URL together; it runs when the client is first used, and its result is kept.
- `withApiFailures(effect)` maps what a generated operation fails with to `ApiRejected`, `ApiDrift`, `ApiGarbled`, `ApiUnreachable` or `ApiInputRejected`. `NotLoggedIn` and `ProfileNotFound` are the failures of an `access` with no credential to give.
- `doneOnAnySuccess(effect)` is for a write whose answer is not read: any 2xx whose body is empty or JSON is done, whatever status the spec declares, and a 2xx carrying text stays the failure it is.
- `undeclaredSuccessBody(failure)` is for a write whose answer is read (a creation's): the JSON body sent under a success status the spec does not declare, undecoded, for the adapter to read with its own schema; none for anything else.
- `bunnyHttpClient({ userAgent, trace?, withhold? })` is the `HttpClient` layer every client is given. `trace` receives each request and response, redacted, and never a header. `withhold` lists property names a host leaves out of traced bodies besides the secret-named ones, by whole name without regard to case. It is for content that is not a credential and still should not be logged, such as a script's source.
- `describeCause(cause)` describes a failure's cause. For a decode or an input failure, whose own message quotes the response or the request, it uses field paths and what the schema expected, never the value found. For an undeclared status it shows the body, redacted by name, and for any other error the first line of the message, capped and redacted: both are a best effort, for `--verbose`. `describeKnownCause` describes only the causes whose structure it knows, from the operation, the status, the request line and field paths, with no body and no message, or gives nothing.
- `redactBody` and `redactText` are the redaction the transport and `describeCause` use. A property is redacted by its name: one that names a key, a password, a secret, a token, credentials, an authorization, a cookie or a certificate. The exception is a name that ends in `type` (`CertificateKeyType`, `token_type`): it says of what sort a secret is and holds none, so its value is kept. Both take, as does `describeCause`, a set of withheld names built by `withheldNames([...])`, which lower-cases them. Withheld names are applied to JSON, parsed or as text; a `Name: value` line in plain text is redacted for secret names only, since a withheld name is an ordinary word there (`Error code: 502`). A host gives the same list to its transport and to its failure descriptions, so that what it withholds is withheld in both.

## `@bunny.net/effect-kit`

Host services, as `Context.Tag`s with typed failures. Each has a contract.

| Service            | Does                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `ProjectDirectory` | Finds a project root by its manifest; reads, writes and removes files under `.bunny/`, owner-only                                  |
| `ProcessRunner`    | Runs a command from an argument array, without the host's credentials, killed if its fiber is interrupted                          |
| `Progress`         | Shows a labelled step until its scope closes                                                                                       |
| `EnvFile`          | Finds a dotenv file and returns its entries                                                                                        |
| `ProjectConfig`    | Finds the nearest `bunny.jsonc` upward and returns its text and its path; says where the search starts; rewrites the file it found |

`ProjectDirectory.write` fails with `UnsafeProjectPath` when a symbolic link would take the write out of the project, or when the name given is not one file name. `read`, `write` and `remove` fail with `ProjectFileUnavailable` when the system refuses the file: a directory in its place, no permission, or a link to itself. A file where the state directory should be fails a `write` the same way, and is an absence for `read` and `remove`. The failure carries the path, the operation and the system's code, never its message. A file that does not exist is still an absence, not a failure. `ProjectConfig.read` knows no section of the file and parses nothing. The nearest `bunny.jsonc` that is there and cannot be read fails with `ProjectFileUnavailable` and is never passed over for one further up; who the file belongs to is not asked. `directory` is where the search starts. `serialiseEnvEntries` gives the text of a dotenv file; writing it is the job of whoever owns the destination. The live implementations are the host's: this package uses no `Bun` API outside `testing`.

`ProjectConfig.rewrite(file, change)` changes the text of the file a `read` answered: `change` is handed the text as it is now and answers the new text or a refusal. The file is opened once, read and written through that one opening with the length set last, never created, and followed through a link (unlike `ProjectDirectory.write`). `writable(file)` asks the system first. Both take the very object `read` answered: each service remembers the path of what it handed out (`handedOut`, a registry that never reads the object's fields) and a copy or another service's object is a defect. Every failure is a `ProjectFileUnavailable` with `operation: "write"`.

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
- In-memory host services: `memoryProjectDirectory`, `memoryProcessRunner`, `memoryEnvFile`, `memoryProjectConfig`, `recordingProgress`, and `MemoryFiles`, a file tree with symbolic links.
- The host services' contracts (`projectDirectoryContract` and the others), for a host to run against its live implementations.
- `ExampleApi` and `exampleFake`: a small client built on the same runtime as the generated ones, and its stateful fake, for testing what is built on clients without a generated package.
