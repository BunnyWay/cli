# Conformance: tying the fake API to the real one

The snapshot tests run `bunny scripts` against a hand-written fake of the bunny.net API (`packages/scripting/src/testing/fake-api/handler.ts`). A fake that answers 200 where the API answers an empty 204 keeps every test green while the command is broken. This directory checks the fake against recorded answers from the real API.

Three things are committed here: the tools, the sanitised fixtures in `fixtures/`, and the tests. Raw recordings are never committed.

| File                  | What it does                                                                                | Runs in `bun test` |
| --------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| `record-session.ts`   | Records one session against the real API. Run by the repository owner, by hand.             | no                 |
| `sessions.ts`         | The three sessions: which requests, in which order, and what is removed afterwards.         | against the fake   |
| `sanitise.ts`         | Builds the committed fixture and its findings from a raw capture.                           | its functions      |
| `scan.ts`             | Fails on anything in a fixture or a snapshot that looks like a credential or a host.        | yes                |
| `literal-search.ts`   | Counts the session's known literals in the fixtures and the snapshots.                      | its functions      |
| `conformance.test.ts` | Runs each session against the fake and compares its answers with the fixtures.              | yes                |
| `replay.ts`           | The comparison of a fixture with the fake, and the route report.                            | yes                |
| `shape.ts`            | What is compared: status, media type, key set, the kind of each value, the format of dates. | yes                |

## What stays outside the repository

- The API key. It is read from `BUNNY_RECORD_API_KEY` and from nowhere else: not from `BUNNYNET_API_KEY`, not from a profile, not from a flag. It is not printed, recorded or written. The recorder checks the key's shape before it builds a request (printable ASCII, no space, 16 characters or more), never prints an error it did not write itself, and passes every line it prints and the capture it writes through a last filter that replaces the key and the fake secret values with `[removed]`, in plain, JSON-escaped, URL-encoded and base64 form.
- The raw captures. `--out` is required and is refused when it is inside this repository (found by its layout, so an export with no `.git` counts) or inside any git work tree. Captures are written with mode `600` in a directory created with mode `700`. The directory is created, and a file written in it, before the first request.
- The list of literals for `literal-search.ts`, for the same reason. The tool refuses a list inside a work tree.

Request headers are not recorded at all, so a capture holds no key. The capture passes through the same last filter as the terminal, so the three fake secret values the session sent read `[removed]` in the raw capture, in request bodies included; that is intended, and the requests themselves carried the values. It does hold everything the API answered: script code, the deployment key, pull-zone settings, DNS zone names. Delete the captures once the fixtures are committed.

## Recording

You need a key for an account you can create and delete an Edge Script on. The `creation` session also creates and deletes one pull zone, its own. The `pullzone` session needs a pull zone and a hostname you control.

Print the plan first. A dry run sends nothing and needs no key:

```sh
bun packages/cli/test/snapshots/conformance/record-session.ts script --out ~/bunny-captures --dry-run
```

The recorder refuses to run while a variable that exposes request headers is set: any `BUN_CONFIG_VERBOSE_*` (Bun prints every header, the key included), `HTTP_PROXY`, `HTTPS_PROXY` or `ALL_PROXY` in either case, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` or `SSL_CERT_DIR` (an added certificate authority), and `NODE_TLS_REJECT_UNAUTHORIZED=0`. Unset them first.

Without `--yes` the tool prints the same plan and stops. With it, it records:

```sh
export BUNNY_RECORD_API_KEY=...

bun packages/cli/test/snapshots/conformance/record-session.ts script --out ~/bunny-captures --yes

bun packages/cli/test/snapshots/conformance/record-session.ts creation --out ~/bunny-captures --yes

bun packages/cli/test/snapshots/conformance/record-session.ts pullzone \
  --pull-zone <id> --domain <hostname> --out ~/bunny-captures --yes
```

### Recording against a staging deployment

By default a recording goes to `https://api.bunny.net`. To record against another deployment of the API, two things are needed together: `BUNNY_RECORD_API_URL` set to its base URL (an origin, or an origin with a plain path prefix), and the same host given again on the command line:

```sh
export BUNNY_RECORD_API_URL=https://<staging host>[/<prefix>]

bun packages/cli/test/snapshots/conformance/record-session.ts script --out ~/bunny-captures --api-host <staging host> --yes
```

The variable alone is refused. Bun fills the environment from `.env`, `.env.local` and `.env.development` in the directory it starts in, so a line in such a file, which can arrive in a commit, would otherwise send the key to a host nobody chose. The flag has to come from the person at the keyboard.

The URL must be HTTPS, with no user, no query and no fragment, since the key is sent there; a prefix is one or more plain path segments. `BUNNYNET_API_URL`, which the CLI reads, does not move a recording. No request follows a redirect. The plan the tool prints names the host and says that it is not the production API. The capture records each route without the prefix. A fixture made from such a recording describes that deployment: say so in the commit that adds it, and record again against production before relying on it for a release.

### The `script` session

It creates one standalone Edge Script named `cli-conformance-<date>-<random>`, with no linked pull zone, and deletes it at the end. On that script it uploads code, publishes three times, rolls back, lists releases with and without paging, asks for statistics with each form of the date query, sets and deletes variables and secrets, and tries the refusals: publishing with nothing to publish, a name held by the other kind in both directions, an unknown release, a second delete. It also reads the script list, once with a fake key to record what a refused key gets, and one script id that does not exist.

Secret and variable values are the fixed strings in `SESSION_FAKES` (`sessions.ts`). None is a credential.

### The `creation` session

It creates one standalone Edge Script named `cli-conformance-<date>-<random>-pz` **with a linked pull zone**, which is what `scripts create` asks for by default. It reads the script and its pull zone, tries to create a second script under the same name, deletes the script, and reads the pull zone again to see whether the API removed it with the script. It needs no pull zone or domain of yours.

The pull zone is the one thing a session removes that you could miss, so its removal is fenced:

- The zone's id comes only from the session's own script: the answer to its creation, or a read of that script. An answer counts only when it carries the id that was asked for and the session's own script name. The tool never lists or searches pull zones.
- Before the delete, the tool reads the zone and deletes it only if it is the session's own: the zone names the session's script as its script (`EdgeScriptId`), it carries the id and name the script reported, and it answers to no hostname the script does not report (one system hostname, and beside it only hostnames the API manages). A zone that has gained a hostname, changed its name or belongs to another script is left, and named under `NOT REMOVED`.
- That check is made twice. Deleting a script leaves its pull zone, with its `EdgeScriptId` set to `-1` (recorded on staging and on production, 2026-11-24), so the zone is first read **while its script exists**, when it names the script; if it is not the session's own then, the session stops. After the script is gone the zone is read again, and a zone that names no script is deleted only if it was seen to name the session's script before, and nothing else about it has changed.
- The read and the delete of the zone happen in the cleanup and are not recorded: no command of the CLI deletes a pull zone.
- If the API refuses the creation, the tool cannot know whether a pull zone was made before the refusal. It says so, names the script the zone would have been made for, and deletes nothing: it does not look for a script under the name either.
- While a script of the session may still exist, its pull zone is left: when a script cannot be removed, and when the scripts of the session's name cannot be listed. Both are named.
- The API accepts the second script (201 on staging, both runs of 2026-11-24, and on production the same day). It is created without a pull zone and deleted with the first, by its own id. If the answer to either creation is not a script of the session's name, the tool does not know what was made: it says so, with the id the answer carries, and deletes nothing for it.

The plan the tool prints lists the pull zone on its own line. Read it in a dry run first.

**`fixtures/creation.json` is production's**, recorded by the owner on 2026-11-24, after two runs on staging the same day (the first left its pull zone; the second was clean, and its fixture was in the tree for a few hours). The fake's creation of a script was aligned to staging's and needed no change for production: a name already taken is accepted, the script reports its hostnames with a scheme, its zone has two managed hostnames and names the script. The findings of the two deployments differ in one line: on production one of the two creations answered its date with six fractional digits and the other with seven, so the comparison counts two fractions of different lengths as one format (`sameFraction` in `shape.ts`).

### The `pullzone` session

**`fixtures/pullzone.json` is production's**, recorded by the owner on 2026-11-25 without `--issue`, on a pull zone made for the run and a domain nothing points at, after one run on staging the same day (whose fixture was in the tree for a few hours). Both answered alike, exchange for exchange: status, body kind, error code and kept sentence. Their findings differ only in what each account holds, and in one fact: staging's account had a DNS zone for a parent of the domain and the search for the domain returned none; production's had no such zone, so that fact is staging's alone, and `fake-api.test.ts` holds it. Its error sentences are kept where they are on the sanitiser's list (six joined it that day, read by the owner); the sentence of a refused certificate names the domain and is replaced, so the fake's copy of it is held by nothing; nor are the `Field` values (one word is never kept) and the code `pullZone.not_found` (its capital), which the fake also carries by hand. `sanitise.test.ts` compares its findings (status and kind of every answer, the error text kept, what the session settles) with the fake's own run.

It adds `--domain` to the pull zone, reads the zone, tries a duplicate and an invalid hostname, sets Force SSL on and off, requests a certificate, removes the hostname, and reads the zone again. It lists DNS zones and searches them for the domain. It stops before changing anything if the domain is already on the zone: it only removes what it added.

Force SSL is only set on the hostname the session added, and ends on the value that hostname started with.

What it may leave on your zone is decided by reading the zone, never by what a request answered:

- The first read must be a readable pull zone of the id you gave, with its list of hostnames. If it is not, the session stops before writing anything. Every hostname in that list is yours, and the session never removes one of them.
- At the end the zone is read again. A hostname that is there now and was not at the start is new. If the session added it, or may have (an add that was not answered, or was answered with an error), it is removed, and the zone is read once more to see that it is gone. If the session's add was refused, or the name is one the session never sent, it is **left and named** under `NOT REMOVED`: someone else may have put it there.
- If the zone cannot be read at the end, the run says so and lists the names to look for. It does not conclude that nothing is left. A read that no longer lists a hostname the zone had at the start counts as unreadable, and so does an empty list on a zone that had hostnames.
- If a hostname is not listed at the end but every answer to removing it was a refusal or an error, the run says so: the list may be behind.
- If an add was not answered, or was answered with anything that is neither a success nor a refusal (a 5xx, say), the session cannot know whether it was applied or is still on its way. It waits two seconds, reads the zone, and removes the name if it is there. Either way it tells you under "The session cannot vouch for everything", and the run fails: an add that lands later than the pause is not seen, and a name removed this way could have been added by someone else at that moment. Read the zone yourself afterwards.
- One answer is the exception: a **500 to the add of the invalid hostname**, which is what staging was recorded to answer. It is taken for the API's way of refusing that name, so there is no pause and no notice, and the run is clean when the name is not on the zone. If the name is on the zone all the same it is removed, and the run says so and fails. It is recognised by its status and its body together: a 500 whose JSON body holds the sentence "An error has occurred." under `Message` and nothing else, which is what staging and production were recorded answering (a body counts as JSON only when its content type says so). Any other status for that name, a 500 of another shape or with another sentence (a gateway's page, an empty body, a gateway's own JSON), and a 500 for any other name, are treated as the bullet above says. One limit remains: if the API answered that way and still applied the add later than the session's last read, the run would end on the all-clear with the name on the zone. This is why you read the zone yourself after the run, and look for the invalid name too.
- The first read must list at least one hostname: a pull zone always has its system hostname.
- If either certificate request that should be refused is **granted**, the session stops and says so. The capture may then hold what a zone answers once it has a certificate: delete it, do not sanitise it.

The certificate step depends on `--issue`:

- **Without `--issue`** the domain must not point at the pull zone. The session requests a certificate for it to record the refusal. If the domain does point at the zone, a certificate is issued.
- **With `--issue`** the domain must already point at the pull zone (a CNAME to the zone's system hostname). The session issues a real certificate for it. To record the refusal it also adds a second hostname, `cli-conformance-unpointed-<suffix>.<domain>`, requests a certificate for that, and removes it. If a wildcard DNS record covers that name, a certificate is issued for it too.

In both cases the session also requests a certificate for `cli-conformance-unregistered-<suffix>.<domain>`, a name it never adds to a zone, to record that refusal. If a wildcard hostname on any of your pull zones covers that name, a certificate is issued for it.

### If a session stops early

Everything a session creates is registered before the request that creates it, and removed in a `finally`: on an error, on a lost reply, on Ctrl-C, on a kill (SIGTERM) and when the terminal closes (SIGHUP). A script whose creation reply was lost is found by its name. If a removal fails, the tool prints what is left under `NOT REMOVED`, and exits 1.

A session that stopped early writes a capture marked incomplete. The sanitiser refuses it; record again.

## Sanitising

```sh
bun packages/cli/test/snapshots/conformance/sanitise.ts ~/bunny-captures/script.json --literals ~/bunny-captures/literals.txt
bun packages/cli/test/snapshots/conformance/sanitise.ts ~/bunny-captures/creation.json --literals ~/bunny-captures/literals.txt
bun packages/cli/test/snapshots/conformance/sanitise.ts ~/bunny-captures/pullzone.json --literals ~/bunny-captures/literals.txt
```

This writes `fixtures/<session>.json` and `fixtures/<session>.findings.txt`.

The fixture is built by allowlist. Nothing is kept because it looked harmless; every value is replaced by a fake of the same kind, and what survives is listed here in full:

- object keys that are property names in the Compute or Core OpenAPI document (any other key is replaced by `key-1`, `key-2`: a key the spec does not name may be a dictionary's key, which is a zone's name or a person's);
- booleans and `null`;
- for a number, whether it is an integer (`1`) or has a fraction (`1.5`);
- for a date-like string, its format class only: zoned with `Z`, zoned with an offset, zone-less, date only, the zero date `0001-01-01T00:00:00`, and the count of fractional digits (the fixture keeps the count; the comparison below only asks whether there is a fraction);
- the value of `ScriptType`, `Status`, `CertificateProvisionType` and `CertificateKeyType`, when it is an integer from 0 to 255;
- `ErrorKey` and `Field` at the top level of an error body, when they are a code: at least two words joined by `.` or `_`, 64 characters at most, every word either a word of the spec's property names or on the short list `ERROR_CODE_WORDS` in `sanitise.ts`, nothing the session sent and nothing the scan stops on. A single word is always replaced (so `Field: "Hostname"` becomes `"string"`): one word could be a zone's name or a person's;
- `Message` at the top level of an error body, only when it is word for word on the list `KEPT_ERROR_MESSAGES` in `sanitise.ts`. Every other message is replaced. The list holds ten fixed sentences: four Compute sends for something that is not there and for a refused key, and six Core sent in the pull-zone session (a refused key, a pull zone or a hostname that is not there, a hostname already registered, one that does not support SSL, and the sentence of its 500). A message is free text and can name a zone, a script or a person: read it in the raw capture, and add it to the list only if it names nothing;
- query values of `type`, `page`, `perPage`, `hourly` and `includeLinkedPullzones`;
- the status, and the content type when it is a plain media type with an optional charset.

A path is replaced by its route template, so no id reaches the fixture. An array keeps one element per distinct shape. A dictionary keyed by dates (the statistics charts) keeps one entry per kind of key and value. A body that is not JSON is replaced whole.

Before writing anything, the sanitiser scans its own output and searches it for everything the session sent. If either finds something, nothing is written. It starts no other process and lays the JSON out itself, so nothing inherits the shell's environment.

The spec is used as a list of property names only. Nothing is compared through it, and a key it does not name shows in the findings ("Keys the spec does not name") and fails conformance as a key the fake lacks, which is how an undocumented field gets noticed.

**Read the fixture before committing it.** The scan and the literal search know shapes and the values you list. They do not know your account. Read every kept `ErrorKey` and `Field`, and the findings file, for a name that is yours.

The findings file states what the recording settles, as derived facts only: the status and body kind of each write, the date format of each field, which fields were `null`, the order of releases, whether the two forms of the `stats` date query return the same buckets, how a mixed-case name is stored. Paste it into the review brief.

## Scanning and searching, before committing

```sh
bun test packages/cli/test/snapshots/conformance
bun packages/cli/test/snapshots/conformance/literal-search.ts ~/bunny-captures/literals.txt
```

`scan.test.ts` stays in the gate. It fails when any file under `fixtures/`, `../__snapshots__/` or `../targets/__snapshots__/` holds:

- a PEM marker;
- a UUID;
- 32 or more hexadecimal characters in a row;
- 40 or more base64 characters in a row, in both cases;
- a key-shaped token in any case: 24 or more letters and digits in a row with a digit among them, 44 or more letters in a row, or a run of 32 or more characters of words and separators in which a word mixes letters and digits over more than 6 characters or is a number of more than 12 digits (joined UUIDs, hexadecimal with dashes, base32, base36);
- an e-mail address or a hostname outside the reserved test domains;
- an IP address outside loopback and the documentation ranges.

A path or a slug is not key-shaped because its words are plain: letters only, or a short number. The scan reports the file, the place and the length, never the text.

A hostname the CLI prints itself goes in `ALLOWED_HOSTNAMES` in `scan.ts`; a file ending that is not a top-level domain goes in `FILE_EXTENSIONS` (it holds `css`, `html`, `png` and `svg` for the files a deploy with assets syncs); a file name whose ending is one (`README.md`) goes in `ALLOWED_FILE_NAMES`, by its full name. Two lists let exact values of the fake account through, and nothing of their shape: `DERIVED_ZONE_NAMES`, the storage zone names derived from the fake's fixed account id and a script's name (`sz-<8 hex>-<name>`), each taken out of a run only where it stands whole between two slashes or at an end of the run; and `SEEDED_RULE_GUIDS`, the `Guid`s of the two edge rules the scenarios seed, which a deploy that updates a rule sends back. A test of `scan.test.ts` computes each derived name from the account id and holds that another name or UUID of the same shape still stops the scan. If a snapshot trips the scan, fix the record or add the exact name or value. Do not widen a rule.

`literal-search.ts` takes a file with one literal per line. Put in it:

- the API key;
- the account's e-mail address;
- the domain given to `--domain`;
- the throwaway scripts' deployment keys (`DeploymentKey` in the `script/create` exchange of the `script` capture, and in `creation/with-pull-zone`, `creation/get` and `creation/name-taken` of the `creation` capture);
- the three secret values from `SESSION_FAKES`;
- any name on the account you would not want published: other pull zones, scripts, team members.

It searches the fixtures, every snapshot, the fake API's `seed.ts` and `handler.ts`, and `../scenarios/` (the places a recorded value gets written back by hand). Each literal is searched plain, JSON-escaped, URL-encoded once and twice, hex-encoded, and base64-encoded at every alignment. It prints one count per literal, named by its line number and length, and exits 1 unless every count is 0. Those counts go in the review brief.

Then commit `fixtures/`. Remove from `FROM_SPEC` in `packages/scripting/src/testing/fake-api/handler.ts` the routes the conformance report lists as tied: the conformance test fails while one is left. Eight routes stay on that list whatever is recorded, by the owner's ruling of 2026-12-03 (see "What the fake holds beyond the recording"); a session that came to record one of them would take it off, and the count in `conformance.test.ts` would move with it. Add the new fixture and its findings to the list in `scan.test.ts` that holds which files the scan reads, and the fixture to the two lists in `sanitise.test.ts` (the rule on every text of a committed fixture, and the kept messages each fixture must carry); give its findings a test there that compares them with the fake's own run.

## What the conformance test does with a fixture

For each fixture it runs the same session, with the same code, against a fresh fake API. The fake is therefore asked what the real API was asked, in the same order, on the state the session's earlier requests built. Each exchange is matched to the fake's by its label and compared on:

- the request (method, route, query, shape of the body), so a session edited after the recording fails until it is recorded again;
- the status;
- the content type, by media type;
- whether the body is empty, JSON or text;
- the key set, recursively, and the kind of every value;
- the format class of every date: its zone, whether it is the zero date, and whether it has a fraction. Two fractions of different lengths are one class, since the API prints a fraction without its trailing zeros (six digits and seven on one route, in production's `creation` recording);
- the text of an error's `ErrorKey`, `Field` and `Message`, when the fixture kept it.

It does not go through the generated schemas: they would share the spec's mistakes.

The fake serves a subset of a pull zone's properties and of a DNS zone's. The exchanges listed in `SUBSET_LABELS` (`replay.ts`) are compared one way: every key the fake sends must be recorded with the same kind, and the count of recorded keys the fake omits is printed.

A listing of scripts holds what the recorded account held, not what the API can send. The exchanges listed in `ACCOUNT_LABELS` (`replay.ts`) are compared one way too: every script the fake lists must match a recorded one, and the count of recorded shapes the fake does not send is printed.

The test prints a report by route: how many of the fake's routes are tied to at least one recorded exchange, and which are still written from the spec. With no fixture committed, every route is from the spec. The test that the sessions reach every route expects every route of the fake but those of `FROM_SPEC`, both ways: a route no session reaches must be on that list, and a route on it must be reached by none. It also holds the length of the list.

## What the fake holds beyond the recording

The replay starts on the seeded account without its scripts (`replayState()`), so every script it compares was written by the handler. The seeded scripts are test data and are not compared. They hold forms the recorded API did not send, so that whoever reads an answer is tried on them:

- for pull zones, answers no session asked for: a write to a zone that is not there (answered like the recorded read of one), the removal of a system hostname (an invented code), a hostname another zone holds (answered like a duplicate on the same zone), a malformed name other than the one recorded (answered 500 like it), a rejected key on `/dnszone` (answered like the recorded one on a pull-zone read), a DNS zone search that matches any part of a zone's domain, and everything a certificate changes: the six steps of a run with `--issue` have no exchange in the fixture;
- dates with a zone, with a fraction, and as the zero date, where the API sent every date it read back with no zone and no fraction;
- a script whose answer carries the nested `Integration` object (the recorded listing ties a script to a repository by `IntegrationId` and `RepositoryId` alone, with `Integration: null`), and a variable with no default value;
- a statistics answer with no bucket at all (`gamma`), where the API sent a zero for each step of the window. A script seeded without statistics (`beta`) gets the API's answer;
- pull zones whose system hostname is not managed and that name no script, and scripts whose hostnames are not the hostnames of their zones. A script the fake creates has the recorded forms whole (two managed hostnames on its zone, `EdgeScriptId`, the script's hostnames being the zone's). Since 2026-11-25 the seeded scripts report their hostnames with a scheme, as the API does (`https://<host>`); nothing else about them was aligned.

Eight routes are tied to no recording and stay in `FROM_SPEC`: `GET /storagezone`, `POST /storagezone`, `GET /storagezone/{id}`, `GET /pullzone`, `POST /pullzone`, `POST /pullzone/{id}`, `POST /pullzone/{id}/edgerules/addOrUpdate` and `GET /user`. The owner ruled on 2026-12-03 that nothing is recorded for them: the wire comes from the generated core client. No session of `sessions.ts` sends one, so no fixture holds them and the comparison above says nothing about them. The first seven are written from the generated client's schemas, and the spec test of the scripting package decodes their success answers with those schemas. `GET /user` is not in the spec: its answer is typed by hand, the fake lists it in `HAND_TYPED` as well, and what holds it is a test that sends the kit's `Account` through the route. The spec types no error body for the first seven, so each refusal the fake gives on them is an assumption, and so are three answers that are no refusal: what it answers for a storage zone marked deleted, the two 201s with no body, and which storage zone lists a pull zone that was repointed. `ZONE_INFERENCES`, beside the handler, has a line for each (among the refusals: a rejected key answered like the recorded one on a pull-zone read, a name in use, a name or a region left out, a storage zone, a pull zone or a rule that is not there, a read-only rule), and `fake-api.test.ts` of the scripting package fails when a line has no test of its own. `GET /user` is not on that list: a key the fake does not accept is answered 401 there as on the other routes, and `over-fake.test.ts` of the scripting package holds it. The two storage-zone reads were served before this, for the snapshots of commands outside `bunny scripts`, which still read them.

The fake storage host is in no list, and no fixture ties it. `packages/scripting/src/testing/fake-api/storage.ts` is a second request handler, on a listener of its own: the four requests the storage client sends (a listing, an upload, a download, a deletion), answered over the storage zones of the seeded account. When the fake API is made with this host's store, a storage zone created through `POST /storagezone` is put there too, under its name and with its password. It was written from the source of `@bunny.net/storage-sdk` 0.3.1 and from nothing else, on the owner's ruling of 2026-12-03 that no session with a storage host is recorded for now. So the conformance test has nothing to compare it with, the route report does not name its routes, and no session of the recorder sends a request to a storage host. The spec test of the scripting package (`testing/fake-api/spec.test.ts`) does not see it either: no generated client describes those routes, so there is no schema to decode its answers with. The fake accepts a new zone's password at once, where a real storage host was seen refusing it at first (2026-12-07). What holds it is its own test (`fake-api/storage.test.ts`) and the list `STORAGE_INFERENCES` beside the handler: each line names something the fake does that the SDK's source does not say (what a deletion of nothing answers, what a `GET` of a directory's name with no slash after it answers, what a missing directory lists as, that an upload creates the directories on the way, what a wrong password or a missing zone answers, that names are percent-decoded), and that test fails when a line has no test of its own. The snapshot harness starts this listener for a scenario that asks for it (`storage` on the scenario), on a second loopback socket and over the same account as the fake API, with `BUNNYNET_STORAGE_URL` naming it; the scenario may declare faults on it, and its feature snapshot gains a storage section. The snapshots README says how to ask and how to read the section. The scenarios of `scenarios/deploy-assets.ts` ask for it. A scenario that does is tied to no recording for its storage requests: what it pins is the command against this fake.

One route of the fake is in no list: `DELETE /pullzone/{id}`. No command sends it and no session records it; it exists for the cleanup of the `creation` session, so the route report does not name it.

One switch of the fake is outside the recording as well. `state.pagedReleases` cuts the release listing into pages as the OpenAPI spec describes. The recorded API returns the whole history from the asked page on, whatever `perPage` says, and never says there is more; that is the fake's default. The release adapter and the old `deployments publish` still ask for further pages, so the tests and scenarios that hold that turn the switch on, and say so. Production (2026-11-23) answered as staging did on a history of five releases: the whole history from the asked page on, never a word of more. Whether the API pages a long history is not known, so the switch stays until the owner decides the adapter's paging.

`env set` and `env push` (moved on 2026-11-23) stand on answers the recording does not hold. An upsert on a script that does not exist: the fake answers the 404 of a missing script, as the recorded second delete does, and `ScriptNotFound` on a set rests on that. An upsert with no name, or a secret with no value: the fake's own 400s. What the API answers to a write it refuses for its content is not known.

`deploy` and `deployments publish` (moved on 2026-11-23) stand on these, which the recording does not hold: an upload or a publish on a script that does not exist (the fake answers the 404 of a missing script); what a publish by uuid does to the history (the listing recorded after one keeps shapes and no values; the fake makes that release the live one and changes nothing else); and paging of a long history, on which the search for a release rests.

Not recorded either: the offset of a release page asked without `perPage`; the publishing of a deleted release (answered like an unknown one); a secret's name in another case (stored as another secret, as the API was seen to do for a variable); and the order of releases made within one second (the fake lists the newest first, and the recording shows no order of id among them).

The comparison sees status, content type, key sets, kinds and date forms. It does not see a value, a count, a flag or an order, and of an error's text only a kept `Message`. `sanitise.test.ts` covers counts, flags and order: the findings of a session on the fake must be the lines of the committed findings file, a few named lines aside. An error's `Message` is compared word for word when the fixture kept it, which it does for the sentences on the list of kept messages: the fake's 401 and 404 sentences are held that way. The error keys and the `Field` value of those bodies are placeholders in the fixture, so what the fake sends there was copied from the raw capture by hand and is compared with nothing.

## What cannot be recorded

Written from the spec, by hand, as an exchange with `"source": "spec"` in the fixture. The sanitiser keeps such exchanges when a session is recorded again, the conformance test compares them like any other, and the route report does not count them as tied.

- **A script whose answer carries the `Integration` object.** The session creates a plain script, and the listing of the recorded account sends `Integration: null` even for a script tied to a repository.
- **A release that was never published.** The API has no call the commands use that makes one: every publish makes a release, with or without an upload before it, and an upload alone makes none. The findings say whether a release is listed between the first upload and the publish that follows it (on staging it was: the publish sent before the upload had made it), and which forms of `DatePublished` were seen.
- **"Issued, but the zone shows no certificate"**: the API answers 200 and the hostname has no certificate afterwards. It needs an overlapping wildcard hostname on another pull zone.
- **The Bunny DNS branch.** The commands find a domain's zone by listing every zone and taking the longest parent (`core/hostnames/bunny-dns.ts`), and the listing is recorded. They send `GET /dnszone?search=` once, for the id of a zone they have just created; no session creates a zone, and both recorded searches returned none, so a search that returns a zone is in no fixture. The findings say whether `dnszone/search` returned a zone.
- **The default page size of releases.** The spec says 1000; the session makes a handful of releases, so it shows the order and that they fit in one answer, and no more.
- **Statistics values.** The throwaway script serves no traffic, so the charts hold zeros or nothing, and `stats` needs a recording on a script with traffic to show a non-zero bucket.
- **A server error** (5xx) other than the one the API gave by itself: the pull-zone fixture holds the 500 the API answered to an invalid hostname, on staging and on production alike. And a 401 for a missing key as opposed to a wrong one.
