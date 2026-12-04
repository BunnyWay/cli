---
"@bunny.net/cli": patch
---

`storage zones create` now highlights DE as the main region and preselects NY and LA as replication regions when it prompts, matching Stream libraries. Edge (SSD) zones preselect NY and MI instead, or NY alone with S3, since MI has no S3. `storage zones create`, `storage zones update` and `sites create` also no longer suggest SG in their help examples and region hints.
