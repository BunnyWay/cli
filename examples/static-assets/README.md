# Static assets on Edge Storage

A folder of files served from Edge Storage through a pull zone on your own domain.

It shows:

- a storage zone with replicas in New York and Singapore
- a pull zone that serves the storage zone, with a custom domain
- a staging environment with its own zone and domain, and no replicas

## Deploy it

```sh
cd examples/static-assets

bunny deploy                                # the storage zone, then the pull zone serving it
bunny storage files upload --dir public     # the files, into the storage zone bunny.jsonc links
```

`bunny deploy` adds `docs.example.com` to the pull zone, so change it to a domain you own first and point a CNAME at the pull zone's hostname. Add `--dry-run` to see every request before anything is made.

For staging, deploy with `--env staging` and upload into its zone by name:

```sh
bunny deploy --env staging
bunny storage files upload --dir public --zone docs-files-staging
```

A zone's region and tier are fixed once it exists, and its replicas can only grow. `bunny deploy` refuses those changes in its plan, before it sends anything.
