# Platform traps

Facts about bunny.net's APIs and edge that the v0.x CLI learned the hard way. They aren't in the specs and you can't infer them from the code, so check this list before changing how a business object talks to one of these products.

## Edge and CDN

- **At the edge, `ctx.request.url` is origin-facing** (`http://<edge-ip>:9000/...`), not the requested host. The client hostname must come from the `CDN-Host`/`Host` headers. Hostname routing on `url.hostname` never fires.
- **The pull zone delivery layer rewrites `Cache-Control`** from the zone's cache settings. Origin- or script-set values reach browsers only when both `CacheControlMaxAgeOverride` and `CacheControlPublicMaxAgeOverride` are `-1`, and a `no-cache` the CDN respects also stops it storing the object.
- **A storage-origin edge rule always beats an Override Origin URL rule matching the same request**, whatever the creation order or `OrderIndex` (verified live). Routing a path around a site means excluding it from the rewrite rule's trigger.
- **Sites route deploys with the edge rule `OriginStorage` action.** Its parameters are storage-zone ID, storage-zone name and the origin path prefix (`/deploys/<id>/`). A `Change Origin URL` self-hop leaks that prefix into root-relative HTML links; pointing at the Storage API instead loses index handling, and its injected `AccessKey` isn't reliable at the edge. `BlockRequest` runs pre-cache, so it applies to cache hits too.
- **Sites' edge rules are identified by their `Description` strings**, so treat those as frozen: they're shared with the v0.x CLI's sites.
- **Wildcard hostnames can shadow deeper names** at the edge: check the certificate the edge actually answers with before saying a hostname is live.

## SSL and DNS

- **SSL can't be pre-issued.** Certificate validation resolves through DNS pointing at bunny, so issue as soon as DNS points there, not before.
- **`loadFreeCertificate` can return 200 without issuing.** Check that `HasCertificate` landed on the exact hostname afterwards, and don't turn on Force SSL when it didn't.
- **A certificate request for a hostname that doesn't point at bunny.net is a 400**, for one on no pull zone a 404. Force SSL on a hostname without a certificate is a 400.
- **Adding an invalid hostname to a pull zone answers 500**, not a validation error, so check it before the call.
- **Trust live DNS over bunny's `NameserversDetected` flag**, which defaults to true on a fresh zone. Read the parent zone's NS referral rather than a recursive answer a child host could spoof.
- **Never add or repoint a DNS record without asking.** Detection is silent; only a genuine no-op skips the confirmation.
- **Bulk record writes are per record.** One bad record mustn't strand the batch: collect what applied and what failed, and report both.

## Storage

- **The `/storagezone/regions` endpoint isn't reliable.** The available regions depend on tier and S3 support: Edge (SSD) zones can only be primaried in DE, and the create API silently rewrites any other region rather than erroring, so reject a conflicting region before the call.
- **Tier and S3 support are create-time only.** The update API takes neither.
- **Replication is irreversible.** There's no API to remove a replication region, so treat it as additive and confirm before adding one.
- **Several pull zones can share one storage origin**, so a zone's CDN URL is only unambiguous when exactly one pull zone fronts it.

## Edge Scripting

- **Variables and secrets can't be converted into each other.** Pushing a name that exists as the other type has to skip it.
- **The API doesn't refuse a clash of names.** It keeps a variable and a secret of one name side by side, and names are case-sensitive: setting `Foo` where `FOO` exists adds a second variable.
- **Script names aren't unique.** Creating a second script with a taken name succeeds.
- **Deleting a script leaves its pull zone**, with `EdgeScriptId` set to `-1`, unless the delete asks for linked pull zones too.
- **Setting a variable or secret answers 200 with a body when it's new, and an empty 204 when it exists.**
- **Publishing with nothing new still succeeds** (204). Publishing an unknown release is a 400 with an empty body.

## Stream

- **A failed upload's video is deleted only when it never received bytes.** An unreadable status keeps it, since a lost response isn't a rejection.
- **The cleanup dry run returns only a status**, so the list of what would go has to be worked out locally from the video's resolutions.
- **The videos list runs behind.** A new video takes about 5 seconds to be listed, and can show no tags until it's encoded; reading it by id is always right. An import checks unfinished, untagged videos by id, and ends only once what it handed over is listed.
- **Stream gives no signal when a fetch dies silently.** Flag long-running fetches as stalled by elapsed time.

## Magic Containers

- **Images must be `linux/amd64`.** Build with `--platform linux/amd64`; an arm64 image (the default on Apple Silicon) breaks the pull.

## Database

- **`db create` must check the name's length (16) before the call:** longer names make the backend return a 500 instead of a validation error.

## This machine

- **Never remove or overwrite `.env` values without asking**, even when they look stale.
