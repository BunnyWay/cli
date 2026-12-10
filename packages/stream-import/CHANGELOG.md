# @bunny.net/stream-import

## 0.2.2

### Patch Changes

- Updated dependencies [[`71ec716`](https://github.com/BunnyWay/cli/commit/71ec716e9645a191727c7470d85ddcb09705838d), [`713aff3`](https://github.com/BunnyWay/cli/commit/713aff3da0d66cc087304b9bb17031b53427fc50), [`2183c4f`](https://github.com/BunnyWay/cli/commit/2183c4fad58bdbf840aa533664b3dd5240bb2341)]:
  - @bunny.net/openapi-client@0.4.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`498da20`](https://github.com/BunnyWay/cli/commit/498da2047eae92de2e8e064c411f900989c38682)]:
  - @bunny.net/openapi-client@0.3.3

## 0.2.0

### Minor Changes

- [#316](https://github.com/BunnyWay/cli/pull/316) [`be1f590`](https://github.com/BunnyWay/cli/commit/be1f590051fc7d81a27f404857fdf4d45617d0c3) Thanks [@NathanZBunny](https://github.com/NathanZBunny)! - fix(stream import): pace large Vimeo imports and slow down after failed fetches. An import of more than 500 Vimeo videos now runs with `--concurrency 2 --delay 10 --request-timeout 120` unless those flags are passed, and says so with an estimate of the hand-off time. A fetch Bunny fails with HTTP 422 or 503 now reads "Import failed, try slowing down the import using delay or concurrency", the run widens the gap between videos by itself once that happens, and the summary and retry offer resume more slowly. Adds `--delay`, the engine's `fetchIntervalMs` option, `SourceRejectedError`, and a `largeLibrary` profile on source plugins.

### Patch Changes

- [#318](https://github.com/BunnyWay/cli/pull/318) [`b0ba261`](https://github.com/BunnyWay/cli/commit/b0ba261f4c1ce570e984c16c258a9ce54104782d) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - Require zod 4.6.6 or later to pick up the fix for GHSA-mrhx-c7xc-m3w5

## 0.1.2

### Patch Changes

- Updated dependencies [[`6124501`](https://github.com/BunnyWay/cli/commit/61245012e85a87711b62f0b7162013eac08d3e1e), [`b60fab8`](https://github.com/BunnyWay/cli/commit/b60fab8b5ca0cc6d0fe8948c73e78f3ca0167a6b)]:
  - @bunny.net/openapi-client@0.3.2

## 0.1.1

### Patch Changes

- [#259](https://github.com/BunnyWay/cli/pull/259) [`93b3749`](https://github.com/BunnyWay/cli/commit/93b3749c0e71dfbdd9ab7f16d60f1ad68b358c7e) Thanks [@jamie-at-bunny](https://github.com/jamie-at-bunny)! - fix(stream): stop suggesting --clean-failed alone for videos the source no longer lists, and name the 10,000-video cap in `stream import list`

## 0.1.0

### Minor Changes

- [#203](https://github.com/BunnyWay/cli/pull/203) [`7814b1f`](https://github.com/BunnyWay/cli/commit/7814b1f6ade634182245acf3146588f59c97f698) Thanks [@amir-at-bunny](https://github.com/amir-at-bunny)! - `bunny stream import` moves a video library into Bunny Stream from Vimeo, AWS S3, Wistia, Mux, Cloudflare Stream, JW Player, or Brightcove: it hands every video to Bunny and returns, `--wait` stays for encoding, `bunny stream import status` shows Bunny's progress, and `bunny stream import list` browses the source; with a dry run, resumable state, and de-duplication. The engine ships as `@bunny.net/stream-import` and each source adapter as `@bunny.net/stream-import-<source>`; `@bunny.net/openapi-client` verbose logs now redact the Authorization header and URL query strings, skip binary bodies, and surface Stream error messages.

### Patch Changes

- Updated dependencies [[`7814b1f`](https://github.com/BunnyWay/cli/commit/7814b1f6ade634182245acf3146588f59c97f698)]:
  - @bunny.net/openapi-client@0.3.1
