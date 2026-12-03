# @bunny.net/scripting

The Edge Scripting model behind `bunny scripts`: what a script, its releases, its environment, its statistics and a project link are, the ports that reach the account, and the use cases over them. It also houses a second, separate context: pull zones and their hostnames, behind an entry point of its own. It is headless: no prompt, no printing, no `yargs`, no `Bun` API. It is private to this repository, and the CLI consumes it as source.

It grows one command at a time, as `bunny scripts` moves to Effect. It holds what the commands that have moved need, and nothing for the ones that have not.

## Layout

Edge Scripting is one bounded context, in modules. Each module is laid out by layer:

| Layer       | Holds                                                          | Imports                                                |
| ----------- | -------------------------------------------------------------- | ------------------------------------------------------ |
| `domain/`   | Values, their rules and the domain's errors                    | `effect`, other `domain/` files                        |
| `ports/`    | What the model needs from the world, as `Context.Tag` services | the domain, the kit                                    |
| `usecases/` | What a command does, over ports                                | the domain, ports, the kit                             |
| `adapters/` | The ports over the bunny.net API                               | all of the above, the generated client and its runtime |

| Module         | Owns                                                                                                                                                                  |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `script/`      | A script as a listing shows it and as it is read on its own: id, kind, dates, hostnames, linked pull zones, integration, monthly usage, variables; `ScriptRepository` |
| `release/`     | A release, live or archived, how many to read at most, and whether a script is serving one; `ReleaseRepository`                                                       |
| `environment/` | A script's environment as one list of variables and secrets; `EnvironmentRepository`                                                                                  |
| `statistics/`  | What to ask the statistics for, the report, and the dates `--from` and `--to` accept; `StatisticsRepository`                                                          |
| `project/`     | The link between a directory and a script (`.bunny/script.json`), and which script a command means                                                                    |

`pullzone/` is not a module of that context. It is the pull-zone context, laid out by the same layers; see below.

`packages/cli/src/core/effect/boundary.test.ts` holds part of that table, and reading holds the rest. It fails when a `domain/` file imports anything but `effect` and domain files; when a `ports/` or `usecases/` file imports a generated client, `@effect/platform`, a built-in module, an adapter, or a file of the package outside the three model layers; and it counts type-only imports. It also fails when a file under `pullzone/` imports another module of the package or the package's main entry, and when a model or adapter file of the scripting modules imports `pullzone/`, by a relative path or as `@bunny.net/scripting/pullzone`. It does not stop a port from importing a use case.

The package's entry file does not name the pull-zone context: that context has an entry of its own, `@bunny.net/scripting/pullzone`, and the boundary test fails an entry file that re-exports from it.

## Using it

```typescript
import { listEnvironment, ScriptId, ScriptRepository, scriptingLayer } from "@bunny.net/scripting";
import { Effect } from "effect";

const environmentOfScript = (id: ScriptId) =>
  Effect.gen(function* () {
    const scripts = yield* ScriptRepository;
    const script = yield* scripts.get(id); // fails with ScriptNotFound
    return yield* listEnvironment(script); // variables and secrets, by name
  });

// `access` yields the account's credential and host; an `HttpClient` layer is provided beside it.
const run = (id: ScriptId) => environmentOfScript(id).pipe(Effect.provide(scriptingLayer(access)));
```

- `scriptingLayer(access)` provides the ports over the API. `access` yields the account's credential and host; it runs when a port is first used, so a command that reads nothing needs no login.
- A port fails with a domain error where the domain has a name for the refusal (`ScriptNotFound`), and otherwise with one of the kit's failures (`ApiRejected`, `ApiDrift`, `NotLoggedIn`, ...). No use case looks inside one of those.
- No generated type leaves an adapter, the fake API under `testing/` aside: it plays the API, so its answers are typed by the generated schemas (see "`@bunny.net/scripting/testing`" below), and no domain, port or use case imports from it. The spec marks every field of a script optional; an adapter reads an answer into the model with its own schema, and an answer that lacks what the model needs (a script without an id or a name) is `ApiDrift`, except for a creation's, which is `ScriptCreationUnread` (below).
- `ScriptRepository.list` holds scripts of the kinds this family creates, in order of name. It is one page of the API's listing: on an account with more scripts than a page holds, some are missing, and not necessarily the last by name.
- A secret has no value in the model: nothing can read one back. A variable's value is an `Option`: declared without a value is not the same as an empty one.
- `ReleaseRepository.list(script, limit)` returns releases in the API's order, newest first, and never a deleted one. With no limit it is the start of the history, as many as the API hands over at once. With a limit it reads on until it holds that many or the history ends. The API says when there is more, and the adapter does not take its word for ever: reading also stops at an empty page, at a page that brings no release not seen before, and after `MAX_PAGES` pages. A history longer than the cap is cut there, and nothing reports it.
- `ReleaseRepository.find(script, release)` searches the history for one release, a thousand at a time, and never finds a deleted one. It stops when the API says the history has ended, at an empty page, and after `MAX_PAGES` pages; in the last case it fails with `ReleaseSearchIncomplete`, which says how many releases were looked at, and does not answer "none", since the release may be further on. `findPublishable(script, number)` is the use case over it: a number no release can have is not found without a search, and a release with no uuid is `ReleaseNotPublishable`. A uuid is text that is not empty (`ReleaseUuid`): the API's empty one is none.
- `publishLatest(script)` makes a release of the code the script holds and serves it, every time, changed code or not. `publishRelease(script, release)` serves a past release again. `ScriptCode.upload` replaces the code a script holds; no port reads code back, so nothing here can say what a script holds.
- `servesARelease(listed, current)` says whether a script is serving a release, from a listing of its releases and the release the script itself names as current. A listed release that is live settles it. Otherwise the script's word counts only for a release the listing does not hold, since a listing cut by a limit, or to a first page, may not reach it; a current release that is listed and not live is not served.
- `StatisticsRepository.query(script, query)` sends a start, an end and a grouping only when the query has them: the server owns every default. `statisticsInstant` reads a start or an end as typed: a date (`2026-05-01`, midnight UTC), or a date and time with optional seconds, fraction and zone, UTC unless it carries a zone. Any other form, and a date that does not exist, is `InvalidStatisticsDate`.
- `EnvironmentRepository.setVariable` and `setSecret` create an entry or give a new value to the one of that exact spelling, and answer nothing: which of the two happened is not said. A secret's value is a `Redacted` and is unwrapped in one place, the request that sends it. The API tells `Foo` from `FOO` and lets a variable and a secret hold one name; the rules that do not are the commands', and they live in `environment/domain/`: `envName` (a name is written in upper case), `heldByOtherKind` (setting one name is refused when any entry of the other kind holds it), `guessSecrets` (which entries are secrets before anyone is asked) and, inside `pushToScript`, the plan of a push (each entry is decided by the first entry of that name in the environment's order). The refusal of a set and the plan of a push disagree on a script that holds a variable and a secret of one name; both are kept as the commands had them.
- `setScriptEntry(script, entry)` and `pushToScript(script, entries, secretKeys)` take a script already read, fetch its secrets, and check or plan before they write. A secret's value is wrapped from the moment it is one (`EntryToSet`), in a plan too. A push writes one entry after the other and does not stop at one that fails: its outcome carries the failure, and the rest are still sent. "Created" and "updated" come from what was read before, not from the API's answer: for a name stored in another spelling the report says updated and the API creates a second entry. Each takes one more argument, optional, to be told when a write starts: an effect for a set, a function of the entry's name for a push. That is how a host labels its progress.
- A date in an answer is an `Option<Date>`: a date the API writes without a zone is UTC, and the API's zero date (year 1) is no date.
- The model holds no deployment key, no release code and no certificate: the adapters do not read them.

## `@bunny.net/scripting/pullzone`

Pull zones and their hostnames are not Edge Scripting concepts, so they are a context of their own, housed here until another family needs it. It imports nothing from the scripting model, and the scripting model imports nothing from it. A command joins the two: it takes the ids of a script's linked pull zones and asks this context for their hostnames.

```typescript
import { hostnamesOfZones, liveAddresses, type PullZoneId } from "@bunny.net/scripting/pullzone";
import { Effect } from "effect";

const addresses = (zones: ReadonlyArray<PullZoneId>) =>
  Effect.map(hostnamesOfZones(zones), ({ hostnames, unreadable }) => ({
    live: liveAddresses(hostnames), // the primary address, then the others
    unreadable, // each zone that could not be read, with its failure
  }));
```

- `pullZoneLayer(access)` provides the context's port, `PullZoneHostnames`, over the core API. It takes the same `access` as `scriptingLayer`.
- `PullZoneHostnames.list(zone)` returns a zone's hostnames, the system hostname first and then by name. It fails with `PullZoneNotFound` or one of the kit's failures.
- The port's four writes: `add(zone, name)`, `remove(hostname)`, `setForceSsl(hostname, on)` and `issueCertificate(hostname)`. A `DomainName` is made by `domainNameFrom` from what someone typed and keeps their spelling, which is what the API is sent. `remove` takes a `RemovableHostname` and the other two an `AttachedHostname`: a name found on a zone that was just read, which only the use cases hand out (`findAttached`, `addHostname`); `removable(attached)` turns one into a `RemovableHostname`, or fails with `SystemHostnameNotRemovable`, so a system hostname cannot be removed and a certificate cannot be asked for a name that was never on the zone. `issueCertificate` fails with `CertificateNotIssued` when the API accepts the request and the zone then shows no certificate; a zone that cannot be read after the request does not fail it.
- What the writes do not promise is listed on the port: a write for a hostname removed since it was read, an add of a name a zone already holds or to a zone that is not there, and force SSL turned on without a certificate. Over the API each is the API's refusal as sent; the in-memory adapter dies on each, so a test cannot pass on a write the API would refuse.
- `addHostname`, `enableSsl`, `findAttached` and `removeHostname` are the use cases. `addHostname` fails with `HostnameAddedZoneUnread` when the add worked and the zone could not be read afterwards: the name is on the zone, and the read's failure is its `cause`. `listedUrl` is the URL rule of a listing of domains, and `cnameTargetOf` the name a custom hostname is pointed at.
- A pull zone is read for its hostnames only: whatever else the zone carries is not decoded, so a zone with a property the spec does not describe is still read (see "Workarounds for the spec"). A hostname needs an id and a name. Its flags and its certificate types may be left out or `null`: a flag is then off, and a certificate type the first of its list. A hostname without an id or a name, or with a certificate type outside the two lists, is `ApiDrift`, and its zone is not read.
- `hostnamesOfZones(zones)` reads several zones side by side and never fails: a zone that cannot be read is handed back in `unreadable`, for the caller to say so.
- `ZoneHostname` says whether a hostname has a certificate and of what sort. It holds no certificate and no key: the answer is declared without them, so they are not decoded.
- `hostnameUrl` and `liveAddresses` say where a hostname answers and which address is the primary one. A hostname's URL is `https://` only when it has a certificate; forcing SSL does not make it so.

## Workarounds for the spec

Two operations of the core client are declared again, each a copy of a generated descriptor, because the client does not export it, with one named difference and nothing else: the pull-zone read and the certificate request. One rule of the adapters is about the API and not the spec: a write whose answer is not read is done on any 2xx whose body is JSON or absent, since the generated client reports a success status the spec does not declare as an answer it does not expect, after the write has happened (`doneOnAnySuccess`, in the kit's `api` entry).

The writes are `ScriptRepository.create` and `delete`, `ScriptCode.upload`, `publishLatest` and `publish` on `ReleaseRepository`, and, on `EnvironmentRepository`, `setVariable`, `setSecret`, `removeVariable` and `removeSecret`. A remove promises nothing for an entry the script does not hold. Nor does `publish` for a release the script does not hold: the API refuses it with a 400 and no body, and that refusal is handed on. No write whose answer is not read fails on the body of its success: an upsert that creates answers 200 with the entry, which nothing here reads, and one that updates answers an empty 204; a 200 body that does not fit the spec is still a write done. The creation is the one write whose answer is read, since it holds the new script's id: `ScriptRepository.create(NewScript)` gives the script, read under any success status, and fails with `ScriptCreationUnread` when the API said yes and what it sent is no script (a body that does not fit, a page of text, JSON cut short): the script may exist, and creating again may make a second one. A `NewScript` is a name, a kind this family creates and an optional pull zone; `pullZoneNamed(name)` makes the zone's part, an empty name being no name. A name in use is not refused when no pull zone is asked for; with one, what the API does is not recorded and nothing is promised.

Before a script exists, a project's link file may still say something: `rememberedKind(text)` is the kind `init` wrote there, and `linkedElsewhere(text, script)` what to call the script the file already links when it is another one; `linkFileText` reads the file. Both read it loosely: the file need only be a JSON object, an id counts in any form, and a kind counts only as the API's number for it. `CREATABLE_KINDS` lists the kinds this family creates (`standalone`, `middleware`), and `codeOfKind` gives the API's number for a kind, as a link file holds it.

### Dates need none

The API writes the dates of a script and a release (`LastModified`, `DateReleased`, `DatePublished`) without a zone and means UTC (on staging, 2026-11-18, and on production, 2026-11-23). The generated compute client reads them so since 1.3. Before that it read them in the machine's zone, and `script/adapters/compute-api.ts` declared three operations again to take the dates as text. That file is now the generated operations this package calls, under the names the adapters use.

`script/adapters/wire-instant.ts` reads the API's zero date (year 1) and a date left out as no date. A zero date written with an offset is no date either. A date sent as `null` is drift: the spec has none there and no recording shows one. The generated schema hands any text but the zone-less ISO form to `new Date`, so a form the API does not write (a date alone, a space for the `T`) is read, the second in the machine's zone; words are drift. The block "a date without a zone" in `http-adapters.test.ts` reads one under three zones.

A script that was never released carries `CurrentReleaseId: -1` (on staging, 2026-11-18, and on production, 2026-11-23). That needs no workaround: `script/adapters/wire.ts` reads any number that is not a positive whole number as no release.

### The core client: the pull-zone read and the certificate request

`pullzone/adapters/core-api.ts` declares again the read of a pull zone, with its answer as `Hostnames` and nothing else; three of the port's writes (`add`, `remove`, `setForceSsl`) are the generated operations, and the fourth, the certificate request, is declared again below. The generated operation decodes the whole pull zone and refuses all of it when one property is outside its list in the spec, and with it the hostnames, which are all this context reads. A real zone carried such a property (`EdgeScriptExecutionPhase: 3`, seen on staging by a read-only probe, 2026-11-18), and the client accepts that value since core 1.4. A pull-zone session is recorded since 2026-11-25 (staging, then production), on one zone each, and its fixture keeps shapes and not values, so it does not say that every zone's values are in the spec's lists, so nothing says it was the only one. The rest of the descriptor is the generated one.

The same file declares the certificate request again, with the body of its 200 read as text. The generated operation declares that answer empty and does not look at the body, and it is the one success status of the four writes that can carry one: a proxy answers 200 with a page of its own for a request that never reached the API, and unread it would count as the API's yes. The adapter takes an empty body or JSON as accepted and anything else as `ApiDrift`. `core-api.test.ts` holds both copies to the generated operations.

`core-api.test.ts` holds the copy to the generated operation: its input and failures by type, and the request by sending the same input through both. Its block "the workaround's reason" shows what the narrowing is for: the generated client refuses whole a zone with one value outside a list. The read's copy goes when a recorded pull-zone session shows that real zones decode whole: then `readPullZone` is the generated `pullZonePublicIndex` again. The certificate request's copy goes when the generated client reads the body of that 200. `core-api.ts` and its test are deleted when both are gone.

## `@bunny.net/scripting/testing`

- The in-memory adapters of one `memoryScripting` layer share one account (`MemoryStore`), so a write through one port is read through another, as with the ports of one API. The store holds the pull zones too: `memoryStore(account, zones)` makes one, and `memoryPullZoneHostnames(store)` gives the hostnames port over it (`memoryPullZones(store)` gives the same port as `.hostnames`, with its faults and its call log), so a script created with a pull zone has a zone that port reads.
- `createFakeApi()` is a stateful fake of the bunny.net routes `bunny scripts` calls, as a plain request handler. The snapshots of the CLI and this package's contracts run against the same one. Its routes answer as recordings of the API did, and the CLI's conformance test holds them to it; a route still written from the OpenAPI spec would be listed in `FROM_SPEC`, which is empty since the pull-zone session was recorded on 2026-11-25, on staging and then production. Answers no session asked for are written by inference, and the handler's header lists them. It also serves `DELETE /pullzone/{id}`, which no command sends: the CLI's recorder uses it to remove the pull zone its own session creates.
- The fake's answers are typed by the generated clients, Compute and Core. `testing/fake-api/wire.ts` derives what the fake holds from the generated schemas and names where it differs. Each success answer with a body is written against the schema of its operation and status, and `spec.test.ts` decodes every one of them with that schema, refusing unknown keys, over a session that reaches every route of the fake. No value disagrees today; one that did on purpose would be named there. This holds the fake to the spec: when a client upgrade changes a schema, the answer that no longer fits fails there. What holds the fake to the API is the conformance test in the CLI's snapshots. A key left out of an answer is not caught this way, since the spec makes every key optional; `fake-api.test.ts` holds each answer's content. Of a pull zone, a storage zone and a DNS zone the fake holds a few keys of the many the spec lists, each typed by the spec. Error answers are not typed (the spec leaves them open).
- `scriptingOverFake(mount)` gives the ports of both contexts over that fake, through the real transport, in memory or over a loopback socket.
- `seededAccount()` is the account the fake starts with, written as the model reads it: its scripts, their releases and their statistics. `memoryScripting(account)` gives the scripting ports over an account held in memory.
- `seededPullZones()` is the same for the pull zones the fake starts with, and `memoryPullZoneHostnames(zones)` is the pull-zone port over them.
- The in-memory adapters are fixtures: they live under `testing/`, not `adapters/`.

Each port has a `<port>.contract.ts` beside it, run by a `*.contract.test.ts` against the in-memory adapter and against the HTTP adapter on both mounts.
