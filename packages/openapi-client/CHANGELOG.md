# @bunny.net/openapi-client

## 0.4.0

### Minor Changes

- [#312](https://github.com/BunnyWay/cli/pull/312) [`71ec716`](https://github.com/BunnyWay/cli/commit/71ec716e9645a191727c7470d85ddcb09705838d) Thanks [@twogood](https://github.com/twogood)! - fix: `BUNNYNET_API_URL` no longer breaks the `db`, `apps` and `sandbox` commands

- [#324](https://github.com/BunnyWay/cli/pull/324) [`2183c4f`](https://github.com/BunnyWay/cli/commit/2183c4fad58bdbf840aa533664b3dd5240bb2341) Thanks [@NathanZBunny](https://github.com/NathanZBunny)! - feat(stream): add `videos storage` for a video's storage breakdown (each rendition, original, MP4 fallback, thumbnails, previews). The Stream spec is refreshed to the current public version.

### Patch Changes

- [`713aff3`](https://github.com/BunnyWay/cli/commit/713aff3da0d66cc087304b9bb17031b53427fc50) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - `storage zones` handles FTP and SFTP access, which is off on new zones: `zones list --ftp`/`--sftp` filters by it, `zones update` can change it, and connection details only appear with `--connection ftp`.

## 0.3.3

### Patch Changes

- [#310](https://github.com/BunnyWay/cli/pull/310) [`498da20`](https://github.com/BunnyWay/cli/commit/498da2047eae92de2e8e064c411f900989c38682) Thanks [@amir-at-bunny](https://github.com/amir-at-bunny)! - Export `NOT_FOUND_MESSAGE`, the message an `ApiError` carries for a 404 with no error body, so callers can tell a missing route from a missing resource without hard-coding the text.

## 0.3.2

### Patch Changes

- [#288](https://github.com/BunnyWay/cli/pull/288) [`6124501`](https://github.com/BunnyWay/cli/commit/61245012e85a87711b62f0b7162013eac08d3e1e) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - feat(apps): list `bunny apps` in help as a Public Preview command, deploy from local source, a connected registry, or an image URL, connect GitHub, Docker Hub, or any OCI registry, and fix rollback, paging, multi-container redeploys, and endpoint and volume sync across the apps commands

- [#290](https://github.com/BunnyWay/cli/pull/290) [`b60fab8`](https://github.com/BunnyWay/cli/commit/b60fab8b5ca0cc6d0fe8948c73e78f3ca0167a6b) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - fix(apps): update the Magic Containers spec and page through every app and region in `apps list`, `apps link`, `apps regions list`, and the deploy walkthrough

## 0.3.1

### Patch Changes

- [#203](https://github.com/BunnyWay/cli/pull/203) [`7814b1f`](https://github.com/BunnyWay/cli/commit/7814b1f6ade634182245acf3146588f59c97f698) Thanks [@amir-at-bunny](https://github.com/amir-at-bunny)! - `bunny stream import` moves a video library into Bunny Stream from Vimeo, AWS S3, Wistia, Mux, Cloudflare Stream, JW Player, or Brightcove: it hands every video to Bunny and returns, `--wait` stays for encoding, `bunny stream import status` shows Bunny's progress, and `bunny stream import list` browses the source; with a dry run, resumable state, and de-duplication. The engine ships as `@bunny.net/stream-import` and each source adapter as `@bunny.net/stream-import-<source>`; `@bunny.net/openapi-client` verbose logs now redact the Authorization header and URL query strings, skip binary bodies, and surface Stream error messages.

## 0.3.0

### Minor Changes

- [#157](https://github.com/BunnyWay/cli/pull/157) [`cdb130a`](https://github.com/BunnyWay/cli/commit/cdb130ad869c96eee4bee8eef610e360f51b4958) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - Standalone-library DX improvements: export `authMiddleware` so custom `openapi-fetch` clients can reuse the shared auth/error-normalization middleware; add per-API subpath entrypoints (`@bunny.net/openapi-client/core`, `/compute`, `/database`, `/magic-containers`, `/origin-errors`, `/shield`, `/storage`, `/stream`) that bundle each client factory with its generated spec types (the `generated/*` paths remain for backwards compatibility); and fill in npm metadata — license (MIT, with a bundled LICENSE file), description, repository, homepage, bugs, keywords, `sideEffects: false`, and an `engines` field (Node ≥ 18).

### Patch Changes

- [#156](https://github.com/BunnyWay/cli/pull/156) [`3dff411`](https://github.com/BunnyWay/cli/commit/3dff411468a9bf3602dfd66f0bdc0a9f2cbf851e) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - refresh OpenAPI specs from the sources listed at https://bunny.net/docs/openapi

## 0.2.0

### Minor Changes

- [#100](https://github.com/BunnyWay/cli/pull/100) [`8b8adb4`](https://github.com/BunnyWay/cli/commit/8b8adb486046513c5921daa06ee6befe9c221334) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - add bunny.net container registry support

## 0.1.2

### Patch Changes

- [#107](https://github.com/BunnyWay/cli/pull/107) [`18645ed`](https://github.com/BunnyWay/cli/commit/18645edc7736eb5d88f1a8ec038993cc7d2deb12) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - feat(dns): import a domain's existing records when moving to bunny: new `dns records scan [domain]` (server-side record scan, multiselect, bulk-write) and `dns zones add --import` offer the same migration right after creating the zone; a bad record is reported rather than stranding the batch, and CAA flags/tag survive via corrected `DnsDiscoveredRecord` types in `@bunny.net/openapi-client`

## 0.1.1

### Patch Changes

- [#91](https://github.com/BunnyWay/cli/pull/91) [`73cb7a7`](https://github.com/BunnyWay/cli/commit/73cb7a74741898144dbc80e4b8554f102d7c8f03) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - fix: let legitimate non-JSON 200 responses pass the proxy-interception guard

## 0.1.0

### Minor Changes

- [#74](https://github.com/BunnyWay/cli/pull/74) [`ca6cc9b`](https://github.com/BunnyWay/cli/commit/ca6cc9bce501002c03d4348f7dc38c60cea0b7f5) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - Add four new clients: `createStorageClient` (Edge Storage), `createStreamClient` (Stream), `createShieldClient` (Shield WAF/DDoS), and `createOriginErrorsClient` (CDN origin error logs)

## 0.0.1

### Patch Changes

- [#63](https://github.com/BunnyWay/cli/pull/63) [`4be3c3d`](https://github.com/BunnyWay/cli/commit/4be3c3d6841a9e4679fb216e8ee083df873c9224) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - Internal: rename `@bunny.net/api` workspace package to `@bunny.net/openapi-client` for clarity. No user-facing CLI changes.

- [#65](https://github.com/BunnyWay/cli/pull/65) [`aa2f707`](https://github.com/BunnyWay/cli/commit/aa2f70729b1aba5dc781d762a160c52adbac4628) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - Update OpenAPI specs and align CLI with new enum casing.
  - `database` spec bumped to `0.0.130`: adds `size_max_bytes` / `current_size_bytes`, deprecates the string `size_max` / `current_size`.
  - `magic-containers` spec bumped to `v1.9.19.0`: adds `/apps/{appId}/summary` and `/nodes/plain` endpoints, `DeleteApplication` is now async, and several enums (`ApplicationStatus`, `ApplicationRuntimeType`, `AddRegistryStatus`, `RemoveRegistryStatus`, `AnycastIpProtocolVersion`) switched to lowercase / camelCase values.
  - `core` spec: adds External DNS certificate request/complete endpoints and new Stream Video Library / Storage Zone operations; pull-zone and storage-zone list operation IDs renamed (`Index` → `IndexAll`).
  - `bunny apps list` now correctly maps the lowercase `ApplicationStatus` values (`active`, `progressing`, etc.) to display labels; previously a recent API change caused the column to fall through to the raw status string.
