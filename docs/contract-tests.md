# Contract tests

Scenario tests answer from a fake API, and a fake only knows the shapes a test invents. The spec can be wrong in ways no fake will show: `POST /pullzone` documents no body on 201, and the API sends one. Contract tests close that gap. They record real answers once, then check every run that the generated clients still accept them.

```mermaid
flowchart LR
  api["api.bunny.net<br/>your account"] -->|"GETs only"| rec["pnpm record"]
  rec --> scrub["Scrub<br/>secrets, people, names, the key"]
  scrub --> check{"Anything<br/>left?"}
  check -->|"yes"| none["Write nothing,<br/>name the field"]
  check -->|"no"| cassettes[("test/recordings/*.json")]
  cassettes --> contract["contract.test.ts<br/>decode with the generated Schemas"]
  contract -->|"doesn't fit"| drift["Drift: fix the spec, or<br/>allowlist with a reason"]
  cassettes --> replay["Scenario tests<br/>replay as the API"]
```

## Recording

```sh
pnpm record
```

The recorder (`packages/catalogue/scripts/record.ts`) sends a fixed list of GETs across the specs: regions, pull zones, storage zones, DNS zones and records, Edge Scripts with their secrets and releases, video libraries, load balancers and databases. Each list's first item feeds the matching `get`, and the script and library recorded are the ones `scripts status` and `stream libraries security tokens status` need.

It only ever sends GETs. Every step names a GET command, and the transport refuses any other method before it leaves the machine.

The key comes from `BUNNYNET_API_KEY`, or `profiles.default.api_key` in `~/.config/bunnynet.json`. It's never printed or written.

Each request becomes one cassette in `packages/catalogue/test/recordings/`, named after the command and the ids in its path (`pullzones.get-5203173.json`). A cassette holds the command, the operation id, the request path and query, the status and the body. Lists are cut to their first three items, and the cassette says how many there were.

Recording replaces every file in the folder. Run `pnpm check` afterwards: snapshots of replayed scenarios change when the data does, so read the diff before updating them with `vitest run -u`.

## Recorded sessions

`pnpm record` only sends GETs, so writes are covered by three sessions recorded by hand on production in November 2026, in `packages/catalogue/test/sessions/`: an Edge Script's life (`script`), one made with a pull zone (`creation`), and a pull zone's hostnames (`pullzone`). They hold shapes, not values: every id is `1`, every name `string`. `contract.test.ts` checks that each success, the empty 204s included, decodes as its command's answer. What they showed about the API is in [platform-traps.md](platform-traps.md).

## Scrubbing

Nothing is written until the whole set is scrubbed and checked (`packages/catalogue/src/testing/scrub.ts`):

1. **Secrets.** Fields the catalogue lists in `secretFields` or `withheldFields`, and any key containing `password`, `secret` or `token` or ending in `key`, become `<scrubbed>`.
2. **People.** Emails become `user@example.com`. Author, user name, full name, phone and address fields become `<scrubbed>`. A script's variable values are scrubbed too.
3. **The account.** Names of pull zones, storage zones, scripts, libraries and databases become `pullzone-1`, `storage-1` and so on. Custom hostnames become `host-1.example.com`, DNS zones `zone-1.example`, IPv4 addresses `192.0.2.1`, and user, account and GUID fields the zero UUID. The first label of a `b-cdn.net`, `bunny.run` or `bunnydb.net` hostname is replaced too.
4. **The key itself.** The API key's value is replaced wherever it appears, whatever the field.

Replacement covers the whole set at once, so a pull zone called `shop` is `pullzone-1` in its own answer, in the storage zone that links to it and inside `pullzone-1.b-cdn.net`.

After scrubbing, the recorder looks again for the key's value, any secret-like field still holding a value, any UUID under a key-like name, and any email. If it finds one, it writes nothing and names the command and field. The contract test runs the same check on the committed files.

Before committing new recordings, check by hand as well:

```sh
KEY=$(node -e 'process.stdout.write(require(require("os").homedir()+"/.config/bunnynet.json").profiles.default.api_key)')
grep -rlF "$KEY" packages/catalogue/test/recordings; unset KEY
```

No output means no hits.

## Reading a drift failure

`pnpm check` runs `packages/catalogue/src/contract.test.ts`. Each cassette is decoded with the generated client's Schema for its operation and status, as a real call would be. A failure looks like this:

```
pullzones.get (PullZonePublic_Index, GET /pullzone/5203173 → 200) doesn't match the spec:
  Hostnames[].Value: Expected string | null | undefined, got number
Fix the spec upstream, or add each field to packages/catalogue/test/drift-allowlist.json with a reason.
```

The first line is the command, the operation id in the spec, and the request. Each line after it is a field path and what the spec expected against the JSON type the API sent. `[]` stands for any item of an array. `(body)` means the whole answer: an undeclared status, or a body where the spec declares none.

Run `pnpm contract` to see the full report, including undeclared fields.

## Undeclared fields

Fields the API sends that the spec doesn't mention aren't failures, since the client drops them quietly. They are still worth knowing about: a command can't show a field the spec doesn't declare. `pnpm contract` prints them per command. The latest recording found:

- `storage.zones.get` and `storage.zones.list`: `FtpEnabled`, `SftpEnabled`
- `stream.libraries.get` and `stream.libraries.list`: `EnableLive`, `ExposeMP4Fallbacks`, `Live`, `MonthlyChargesLiveEncoding`, `PlaybackStatisticsModes`, `WebhookSigningSecret`

`WebhookSigningSecret` is a secret the spec doesn't declare. The scrubber catches it by name, and the client drops it, but the spec should declare it so the catalogue can mark it secret.

## The allowlist

`packages/catalogue/test/drift-allowlist.json` lists drift that's known and tolerated. An entry looks like this (an example, not a real one):

```json
[
  {
    "command": "pullzones.get",
    "path": "Hostnames[].Value",
    "reason": "The API sends a number here. Reported upstream: <link to the issue>"
  }
]
```

The rules:

- Every entry needs a reason, ideally with a link to the upstream report.
- An entry covers one command and one field path, never a whole operation.
- When the API or the spec is fixed and the drift stops, the test fails until the entry is removed. Old drift stays visible and the list doesn't rot.
- New drift fails CI. Fix the spec upstream or patch it in the overlay first. Allowlist it only when neither can happen yet.

The list is empty today: every recorded GET decodes. Known drift on writes no session covers, such as the `POST /pullzone` body, can't be recorded under the GET-only rule. The overlay handles it (`undeclaredBody`), and the checker's own tests cover the case.

## Replaying recordings in tests

`@bunny.net/catalogue/testing` serves cassettes to anything that talks to the API:

- `replayTransport(cassettes)`: an HTTP transport. A request with no cassette is a defect, never a network call.
- `apiReplay(cassettes)`: the `Api` port over the generated clients and that transport, for business-object tests.
- `runCli(args, { recordings })` in the CLI harness: requests a route doesn't answer come from the recordings. A route still wins, so a test can make one call fail.

These scenarios replay recordings: `scripts status`, `storage zones status` and `stream libraries security tokens status`. They pick their ids from the recordings, so they keep working after a new recording.
