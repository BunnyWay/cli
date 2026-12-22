# Two containers in one app

A Magic Containers app made from two public images: nginx, served over HTTPS, and Redis beside it as a cache. There's nothing to build, so `bunny deploy` makes the whole app.

It shows:

- several containers in one app, by name
- a container's command replaced from `bunny.jsonc`
- an app that always runs in two regions and scales to four instances
- a staging environment that runs smaller

## Deploy it

```sh
cd examples/multi-container

bunny deploy --dry-run   # the app it would make, with both containers
bunny deploy             # makes it, then writes its id into bunny.jsonc
bunny apps show          # where it runs, and its address
```

Images are pulled through the registry connected for their host, Docker Hub here. Set `registry` on a container to the id of another one from `bunny apps registries list`.

Change an image tag, a region or `scaling.max` and run `bunny deploy` again: it changes only what differs, then rolls the app out once. A container's `port` can't change after it's added.
