# @bunny.net/catalogue

The resource layer: every API operation as a command, generated from the specs (core, Compute, Database, Stream, Magic Containers) and run through the bunnynet-typescript Effect clients (or the generic executor for APIs without one, like Stream).

| File                     | Holds                                                                                                                                                    |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalogue.ts`           | The commands, models and enums, read from the IR                                                                                                         |
| `codec.ts`, `input.ts`   | Each command's input codec: flags and tool arguments to a request (enum names, dates, lists)                                                             |
| `operation.ts`           | `execute`: decode, send, shape; errors as one of five failures (`failures.ts`)                                                                           |
| `api.ts`                 | The `Api` port business objects reach the API through, with `apiLive`, `apiFake`, `apiInMemory`                                                          |
| `resilience.ts`          | Retries (idempotent requests, on no answer, 429, 502-504, honouring `Retry-After`) and the per-request timeout, around every client `clientLayer` builds |
| `plan.ts`                | `apiPlanning`: reads through, writes recorded, for dry runs                                                                                              |
| `files.ts`               | The `Files` port for Edge Storage (get, put, list, remove), which takes each zone's password, with live, planning and in-memory adapters                 |
| `generic.ts`             | Commands for an API with no generated client, built from the IR                                                                                          |
| `raw.ts`                 | `sendRaw` for `bunny api`: any path on the API, through the same runtime executor and credential, failing as any command does                            |
| `shape.ts`               | Default fields, secrets withheld, empties stripped, lists capped for agents                                                                              |
| `search.ts`, `schema.ts` | Ranking for search, and a command's input JSON Schema                                                                                                    |
| `ids.ts`                 | Id brands (`PullZoneId`) and `idFrom`                                                                                                                    |
| `generated/`             | `operations.ts` (typed client calls), `ids.ts`, `responses.ts` (typed answers). Never edit.                                                              |

`@bunny.net/catalogue/testing` has the contract-test tools: cassettes, `apiReplay`, `replayTransport` and the scrubber. See [docs/contract-tests.md](../../docs/contract-tests.md).
