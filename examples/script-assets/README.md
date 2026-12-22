# An Edge Script with static assets

A script and a folder of static files, served together from one pull zone: the files from Edge Storage, and the script for every path no file answers, and for every `POST`.

It shows:

- `assets.directory` on a `scripts` entry: synced into a storage zone on every deploy
- the script's own pull zone serving the storage zone, with two edge rules that run the script on a 404 and on `POST`
- the same storage zone, marker and rules as the released CLI's `scripts.assets`, so either CLI can deploy the project

## Deploy it

```sh
cd examples/script-assets

bunny deploy --dry-run      # the plan: the script, then the assets (synced on every deploy)
bunny deploy                # create the script, sync public/, publish index.js
bunny scripts deploy        # later: the code and the assets, without the rest of bunny.jsonc
```

The storage zone is named `sz-<8 hex of your account>-<script name>` unless `assets.binding` names one. It holds `.bunny/assets.json`, which says which script it belongs to: a zone that names another script is never synced into.

`bunny scripts deploy` stops before making the storage zone, pointing the pull zone at it, or taking an edge rule over from another script, and says so; `--force` goes ahead. `bunny deploy` asks once for the whole plan, so `--force` there covers the assets too.
