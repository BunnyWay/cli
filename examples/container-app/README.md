# Guestbook: a Dockerfile app with a Bunny Database

A small Node.js server on Magic Containers that keeps its entries in a Bunny Database. `GET /` lists the latest 20, and `POST /` with a `name` field adds one.

It shows:

- an app built from a `Dockerfile`, with scaling and a port served over HTTPS
- a database with a read replica
- container variables that point at the database, filled in by `bunny deploy`, including a token it mints

You need Docker running, and either bunny.net's registry (in preview) or a registry you can push to. For the second, set `registry` to its id from `bunny apps registries list`.

## Deploy it

```sh
cd examples/container-app

# Build, push and make the app. Its database variables wait for the database.
bunny apps init --deploy --name web

# Make the database and set the app's variables to its URL and a new token.
bunny deploy
```

Both write the new ids back into `bunny.jsonc`. Add `--dry-run` to either to see what it would do first. Run in the other order, `bunny deploy` stops before making anything: it can't make an app from a Dockerfile, only from an image.

Try it:

```sh
curl -d name=Jamie https://<the app's address>/
curl https://<the app's address>/
```

## Ship a change

```sh
bunny apps deploy
```

It builds and pushes a new image, rolls it out and waits until every instance runs it. `bunny deploy` is for changes to `bunny.jsonc` itself, like another region or a higher `scaling.max`.
