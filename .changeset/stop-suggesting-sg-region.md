---
"@bunny.net/cli": patch
---

`stream libraries create` and `storage zones create` no longer suggest SG as a replication region. Stream preselects NY and LA. Storage now highlights DE as the main region and preselects NY and LA on Standard (HDD), NY and MI on Edge (SSD), and NY alone on Edge (SSD) with S3, since MI has no S3. Help examples and region hints for `storage zones create`, `storage zones update`, `sites create` and `stream libraries create` no longer use SG. SG is still available everywhere.
