---
"@bunny.net/sandbox": minor
"@bunny.net/openapi-client": patch
"@bunny.net/cli": patch
---

feat(sandbox): default to the nearest region with capacity instead of `AMS`.

Without a `region`, `Sandbox.create` now looks up the closest Magic Containers region that has capacity (preferring the caller's country) before provisioning: three extra API requests, up to 5 seconds. When it cannot be determined it throws the new `RegionLookupError` instead of falling back to `AMS`. `Sandbox.nearestRegion()` runs the lookup on its own. The package now declares Node `>=20.3`.

`bunny sandbox create` without `--region` asks for a region when the lookup fails, or fails with a `--region` hint when it cannot prompt; its output now shows the region.
