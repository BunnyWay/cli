# `bunny apps`

> **Preview**: `bunny apps` is in public preview; commands and flags may still change.
>
> **Experimental**: the `bunny.jsonc` format is extremely experimental and can change at any time, including in patch releases.

Manage apps (Magic Containers). Apps are multi-container deployments where all containers share a localhost network. The live app is the source of truth. A committed `bunny.jsonc` describes how to create the app and build its images, and is optional once the app exists; the link to the app lives in `.bunny/app.json`. On an existing app, `deploy` only changes container images, so nothing in `bunny.jsonc` can overwrite a running app's settings or env. Each setting has its own command (`scale`, `regions set`, `endpoints`, `volumes`, `env`) that changes only that setting. The JSONC format supports a `$schema` property for editor autocompletion.

```bash
# Deploy a pre-built image (first run walks through setup)
bunny apps deploy ghcr.io/myorg/api:v1.2

# Build the local Dockerfile and deploy
bunny apps deploy --dockerfile

# Re-deploy whatever is in bunny.jsonc
bunny apps deploy

# Change one setting on the live app
bunny apps scale --min 1 --max 3
bunny apps regions set DE UK

# Write the live app's settings to bunny.jsonc
bunny apps pull
```

## `bunny apps deploy`

Deploy an app. Three modes, chosen by what you pass:

| You pass…             | What happens                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| `<image>` positional  | Skip build. Resolve a registry record for the image hostname (prompting if needed) and deploy the ref.         |
| `--dockerfile [path]` | Build from the Dockerfile (defaults to `./Dockerfile`), push to a registry, then deploy.                       |
| Neither               | Consult `bunny.jsonc`. If `dockerfile` is set on the container, build; otherwise re-deploy the pinned `image`. |

`<image>` and `--dockerfile` are mutually exclusive.

If no `bunny.jsonc` exists, the first run launches a walkthrough that:

1. Asks where the image comes from: build from local source (a detected `Dockerfile`, or a generated one for a detected app; see below), pick an image and tag from a connected registry, or enter an image ref by URL.
2. Resolves the registry. Public ghcr.io and docker.io images use the public records bunny.net provides; other new hostnames prompt for credentials.
3. Calls bunny.net's image-suggestions endpoint to pre-fill app name, endpoints, and required environment variables for known public images.
4. Prompts for a single region. Multi-region apps can be configured by editing the resulting `bunny.jsonc`: the schema accepts an array, the walkthrough just keeps the initial setup focused.
5. Writes `bunny.jsonc`, creates the app, and deploys.

After a successful deploy that replaced a running image, the CLI prints the previous image reference and a one-line rollback command:

```
Previous image: ghcr.io/me/api:abc-123
To rollback:    bunny apps deploy ghcr.io/me/api:abc-123
```

On an app that already exists, `deploy` builds or resolves each image, points the matching container at it, and deploys. Scaling, regions, endpoints, volumes, probes, command and env stay exactly as they are on the app, whatever `bunny.jsonc` says; change them with their own commands or in the dashboard. A container in `bunny.jsonc` that the app doesn't have yet is added, with its env resolved from `.env`. Containers are matched by name, or by the container ID `.bunny/app.json` recorded for that name. Containers on the app but not in `bunny.jsonc` are left alone. When both sides have a container the other lacks, that usually means a rename, and adding the new name would run a second copy next to the old one, so deploy stops; put the old name back, or pass `--add-alongside` to add it anyway. When `scaling`, `regions` or a container's `env` keys in `bunny.jsonc` differ from the app, deploy prints the differences and leaves the app's values in place. Deploying an unchanged image ref resolves its tag again, so a moving tag like `latest` picks up the newest build.

A linked directory needs no `bunny.jsonc`: `bunny apps deploy <image>` or `bunny apps deploy --dockerfile` updates the app's container (pass `--container` when it has more than one) and writes no config file.

### Generating a Dockerfile

When the project has no Dockerfile, the walkthrough looks at the project root and offers to write one. Generation covers common setups, not every build a buildpack would: when a generated Dockerfile doesn't fit, edit it, or connect the GitHub repository in the bunny.net dashboard, the more reliable way to deploy without any config. A failed build of a generated Dockerfile says the same. A single file is enough: a lone `index.php`, `main.go`, `main.py` or `index.ts` deploys as-is.

| Stack                                                | Detected from                                                                                          | Runs                                                     | Port              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | ----------------- |
| PHP, Laravel, Symfony                                | `index.php` or `public/index.php` (framework from `composer.json`)                                     | FrankenPHP, serving `public/` or the root                | 8080              |
| Rails, Sinatra, Rack                                 | `Gemfile` with `rails`, or `config.ru` with `puma` or `rackup` in the Gemfile                          | `bin/rails server`, or Puma / `rackup`                   | 3000 / 9292       |
| Django, FastAPI, Flask, Python                       | `requirements.txt` / `pyproject.toml`, or a lone `main.py` / `app.py` / `server.py` (from its imports) | gunicorn, uvicorn, or `python <file>`                    | 8000              |
| Go                                                   | `go.mod` or a root `package main`; builds the root or the first `cmd/<name>/main.go`                   | the static binary on distroless                          | 8080              |
| Rust                                                 | `Cargo.toml` with a `[package]`                                                                        | the release binary                                       | 8080              |
| ASP.NET Core                                         | a root `.csproj` on `Microsoft.NET.Sdk.Web`                                                            | `dotnet <assembly>.dll` on the ASP.NET runtime image     | 8080              |
| Spring Boot                                          | `pom.xml` or `build.gradle(.kts)` using Spring Boot (wrapper when present)                             | `java -jar` on a JRE image                               | 8080              |
| Deno                                                 | `deno.json` with a `main.ts` / `main.js`                                                               | `deno run --allow-all`                                   | 8000              |
| Next.js, Nuxt, SvelteKit, Astro, Remix, NestJS, Node | `package.json` (SvelteKit and Astro need their Node adapter)                                           | the framework's server, the `start` script, or the entry | 3000 (Astro 4321) |
| Bun                                                  | a lone `index.ts` / `server.ts` / `index.js` with no `package.json` or `index.html`                    | `bun <file>`; imports install on first start             | 3000              |

Versions come from the project's own files (`.nvmrc`, `.python-version`, `.ruby-version`, `go.mod`, the `.csproj` target framework, `composer.json`'s `php` constraint (8.2 or later), the Java toolchain). For Node, Python, Ruby, Go and .NET, dependencies install before the source is copied so they cache between deploys. A lone Python script gets FastAPI or Flask installed when it imports them; other packages need a `requirements.txt`. Frameworks are started on `0.0.0.0` and the port shown, and `--port` changes it in the generated file and the endpoint. Go, Rust, Deno and plain scripts get `PORT` set and must listen on it.

Manifest-led stacks win over a `package.json` next to them, since PHP, Ruby and Python apps often carry one for frontend assets; Laravel and Symfony apps with a `build` script get a Node stage that builds into `public/build`. Set `APP_KEY` (Laravel), `APP_SECRET` (Symfony) or `SECRET_KEY_BASE` / `RAILS_MASTER_KEY` (Rails) with `bunny apps env`. Rails 7.1+ apps already ship a Dockerfile, which the walkthrough uses as-is.

A site with no server to run (a lone `index.html`, Vite, Create React App, a Next.js static export, Astro or SvelteKit without the Node adapter, Hugo, Jekyll, Blazor WebAssembly) is not offered a Dockerfile: the walkthrough points you at `bunny sites deploy` instead.

The Dockerfile and a `.dockerignore` (unless you have one) are written to the project root. They are yours from then on: deploys build the file as-is, and the generator never runs again. `--dry-run` prints the Dockerfile instead of writing it. The `.dockerignore` keeps `.env` files and `bunny.jsonc` out of the image; set env vars with `bunny apps env` instead. Django static files aren't collected: serve them with WhiteNoise or a CDN.

### Deploy flags

| Flag                    | Description                                                                                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<image>`               | Container image reference to deploy (e.g. `ghcr.io/me/api:v1.2`). Skips build.                                                                        |
| `--name`                | App name. Used during the first-run walkthrough; skips the interactive prompt.                                                                        |
| `--region`              | Region ID for a new app. Skips the region prompt; required without a terminal.                                                                        |
| `--dockerfile`          | Build from a Dockerfile, then deploy. Pass a path or use the bare flag for `./Dockerfile`, which is generated when there is none (see below).         |
| `--context`             | Docker build context directory. Defaults to the directory of the Dockerfile.                                                                          |
| `--tag`                 | Override the auto-generated `<sha>-<timestamp>` image tag.                                                                                            |
| `--registry`            | Registry ID to push to, or `bunny` for the bunny.net registry (`registry.bunny.net`, override with `BUNNYNET_REGISTRY_URL`). Overrides `bunny.jsonc`. |
| `--container`           | Name of the container to update. Required when `bunny.jsonc` has multiple containers and you pass `<image>`/`--dockerfile`.                           |
| `--port`                | Override the container port. Retargets any endpoints written to `bunny.jsonc`.                                                                        |
| `--command`             | Override the container `CMD`. Passed as a single string, split on whitespace.                                                                         |
| `--config`              | Use this file as the app config instead of cwd's `bunny.jsonc`. Useful in CI / agent flows.                                                           |
| `--dry-run`             | Run the walkthrough and print the would-be `bunny.jsonc` without writing anything or contacting the API.                                              |
| `--no-push`             | Build only. Skip pushing the image and skip the deploy.                                                                                               |
| `--allow-split-volumes` | Deploy an app that mounts a volume in more than one region or instance (see [Volumes](#volumes-regions-and-scaling)).                                 |
| `--add-alongside`       | Add a container from `bunny.jsonc` even though the app has containers `bunny.jsonc` doesn't list (see below).                                         |

```bash
# Deploy a pre-built image
bunny apps deploy ghcr.io/myorg/api:v1.2

# Build ./Dockerfile and deploy
bunny apps deploy --dockerfile

# Build a Dockerfile in a subdirectory with explicit context
bunny apps deploy --dockerfile apps/api/Dockerfile --context apps/api

# Tag the build explicitly (CI workflow with $GITHUB_SHA)
bunny apps deploy --dockerfile --tag ${GITHUB_SHA}

# Build locally for verification but don't push or deploy
bunny apps deploy --dockerfile --no-push

# Preview the would-be config without writing or deploying
bunny apps deploy --dry-run

# Override the container port and start command
bunny apps deploy --port 8000 --command "uvicorn app:app --host 0.0.0.0 --port 8000"

# CI / agent flow: use a config file outside the repo
bunny apps deploy --config /tmp/agent-task-abc.jsonc --output json
```

### Deploying from an agent

Without a terminal (a coding agent, or `--output json`), the walkthrough never prompts. Every question with a default takes it: the bunny.net registry, the suggested app name, the suggested endpoints and the env keys found in `.env` / `.env.example`. The two questions with no default need flags: what to deploy (`--dockerfile` or an image) and `--region`. A missing one fails straight away with a hint naming the flag and, for the region, the IDs to choose from.

`--dockerfile` with no `./Dockerfile` on disk generates one for the detected app, so a single command takes a project with no Docker setup to a running app:

```bash
bunny apps deploy --dockerfile --region DE --output json
```

### Using `--config <path>` for CI and agent workflows

When `--config <path>` is set, that file is treated as the source of truth instead of walking up from cwd looking for `bunny.jsonc`. Semantics:

- **Path exists** → load it (no walkthrough). `app.id` and any other changes are persisted back to the same file.
- **Path doesn't exist** → run the walkthrough as usual, but write the result to the given path instead of `./bunny.jsonc`.
- **`--config` not set + `bunny.jsonc` not detected in cwd** → run the walkthrough and write `./bunny.jsonc` (current behaviour).
- **`--config` not set + `bunny.jsonc` detected in cwd** → use it (current behaviour).

This avoids the "agent has to create a file in cwd" problem for CI environments and ephemeral agent runs. Common pattern:

```bash
# Generate the config at runtime (e.g. with jq, envsubst, or echo)
echo "$CONFIG_JSON" > /tmp/agent-task.jsonc

# Deploy reads + persists to that path
bunny apps deploy --config /tmp/agent-task.jsonc --output json

# ... do work via Tailscale / your container's own endpoints ...

# Clean up
bunny apps delete --force --id $(jq -r .app.id /tmp/agent-task.jsonc)
rm /tmp/agent-task.jsonc
```

### Registries during deploy

Every container on Magic Containers is tied to a registry record on bunny.net, even for public images. When you pass `<image>` for the first time, the CLI parses the hostname and tries to match it to an existing registry on your account:

- **Match found** → uses it and saves the registry ID to `bunny.jsonc`. When several registries share the hostname, the one whose username matches the image namespace wins.
- **No match** → prompts for a username and token, then adds the registry: `gitHub` for ghcr.io, `dockerHub` for docker.io, and `oci` for any other host.

When the walkthrough asks where to push a build, it lists the bunny.net registry, your connected registries, and options to add a GitHub, Docker Hub, or other OCI registry.

Credentials entered during this flow are also passed through to `docker login` (for the build path) so the very next `docker push` succeeds without a separate manual login step.

### Docker login pre-flight

Before building, the CLI checks `~/.docker/config.json` for a credential entry for the registry hostname. When Docker is logged in as a different user than the registry's username, it offers to log in again as that user, so a build never ends in a push to a namespace Docker can't write to. If no entry is found:

- **`ghcr.io`**: if the `gh` CLI is installed and authenticated, you'll be offered a one-click login. The CLI runs `gh api user` + `gh auth token` and pipes them through `docker login` for you.
- **Any other host**: you'll be prompted for a username and token, then logged in.

Either path persists in `~/.docker/config.json`, so subsequent deploys skip this step.

## `bunny apps init`

Scaffold a new `bunny.jsonc` without deploying. Runs exactly the same walkthrough as `deploy` (local source, a connected registry, or an image URL). It just stops at "config written" instead of continuing on to build/push/deploy. Use this when you want to inspect or edit the generated config before the first deploy.

```bash
bunny apps init
bunny apps init ghcr.io/me/api:v1
bunny apps init --dockerfile --port 8080
```

| Flag           | Description                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------- |
| `<image>`      | Pre-built image reference. Skips the build-vs-image prompt.                                                 |
| `--name`       | App name (skips the interactive name prompt).                                                               |
| `--region`     | Region ID (skips the region prompt; required without a terminal).                                           |
| `--dockerfile` | Build from a Dockerfile. Pass a path or use the bare flag for `./Dockerfile`, generated when there is none. |
| `--registry`   | bunny.net registry ID to push to.                                                                           |
| `--port`       | Override the container port (affects the generated Dockerfile and the CDN endpoint).                        |
| `--command`    | Override the container CMD (passed as a single string, split on whitespace).                                |
| `--config`     | Write the config to this path instead of `./bunny.jsonc`.                                                   |

Most users can skip `init` entirely and run `bunny apps deploy` straight away. Both share the same walkthrough.

In a directory linked to an existing app (`bunny apps link`) but with no `bunny.jsonc`, `init` stops instead of running the walkthrough. Run `bunny apps pull` to write `bunny.jsonc` from the app, or `bunny apps unlink` to start a new one.

## `bunny apps list`

List all apps.

```bash
bunny apps list
bunny apps ls --output json
```

## `bunny apps show`

Show app details including status, regions, scaling, cost, and containers.

```bash
bunny apps show
bunny apps show --id <app-id>
```

`bunny apps push` was removed: it applied the whole of `bunny.jsonc` to a running app. Running it now changes nothing and points to the per-setting commands.

## `bunny apps pull`

Write the live app's settings to `bunny.jsonc`. It only reads from the app, never changes it.

```bash
bunny apps pull
bunny apps pull --force
```

`pull` writes to the `bunny.jsonc` it finds (walking up from the current directory). It never writes the app's env values, which are often secrets, into the file; it keeps the local `env` block, the `sites` block, and each container's `dockerfile` and `context`. Public IP endpoints can't be described in `bunny.jsonc`, so `pull` leaves them out.

## `bunny apps scale`

Set the minimum and maximum instances, each from 1 to 1000. A bound you leave out keeps its current value.

```bash
bunny apps scale --min 1 --max 3
bunny apps scale --max 5
```

## `bunny apps console`

Open an interactive shell in a running container. It uses the app this directory is linked to; with no `--id` and no linked app, it lists your account's apps to pick from. Without `--pod` or `--container`, it lists the app's pods and the pod's containers to pick from; when there is only one, it picks it for you. Everything you type goes to the container, Ctrl-C included. Press Ctrl-] to disconnect from this side.

Put a command after `--` to run just that instead of opening a shell. Its output streams to stdout and the CLI exits with the command's exit code, so it works in scripts and doesn't need a terminal (pass `--pod` and `--container` there when there's more than one). The arguments reach the container as given, without being expanded by its shell; for pipes, redirects, or variables, use `sh -c '...'`. The command runs in a remote terminal: its stderr arrives mixed into stdout, and tools that color their output keep doing so when you pipe it. Nothing is sent to its input, so a command that reads input or prompts (a bare `cat`, `apt install` without `-y`) waits until you press Ctrl-C; in scripts, pass flags that skip prompts or use `sh -c '... </dev/null'`. Ctrl-C sends Ctrl-C to it, prints what arrives in the next second, and exits 130. The command is typed into the container's shell as one line, so it can't contain newlines or other control characters (join lines with `;`) and is limited to about 1 KB; longer scripts belong in a file in the image.

```bash
bunny apps console
bunny apps console --pod <pod> --container api
bunny apps console --id <app-id> --container worker

# Run one command instead of opening a shell
bunny apps console -- whoami
bunny apps console --container api -- sh -c 'ls /app | head'
bunny apps console --pod <pod> --container api --output json -- cat /etc/os-release

# Print the session's WebSocket URL instead of connecting
bunny apps console --pod <pod> --container api --output json
```

| Flag          | Description                                            |
| ------------- | ------------------------------------------------------ |
| `--id`        | App ID (defaults to the linked app; prompts when none) |
| `--pod`       | Pod (instance) name; prompts when left out             |
| `--container` | Container name or ID; prompts when left out            |

Without a command, `console` needs an interactive terminal on both stdin and stdout, so piping a shell session (`bunny apps console | tee log`) fails early. With a command and `--output json`, it prints `{ app, pod, container, command, exitCode, output }` once the command finishes. With `--output json` and no command, it prints the session instead of connecting: its `token` grants a shell in the container, so treat it like a credential. Connect to `url` and send the token as the first text frame. In that mode it never prompts, so pass `--id` when the directory isn't linked, and `--pod` and `--container` when there's more than one; a missing one fails with the names to choose from. A session that closes with an error code exits non-zero; exiting the remote shell, or a dropped connection, counts as a normal end. The console has to be enabled for your account.

## `bunny apps env`

Manage environment variables per container.

```bash
# List vars (primary container)
bunny apps env list

# Set a single variable
bunny apps env set DATABASE_URL postgres://localhost:5432/mydb --container postgres

# Remove a variable
bunny apps env remove OLD_VAR

# Pull remote vars to .env
bunny apps env pull

# Push (bulk import) variables from a .env file. Default file is ./.env.
bunny apps env push
bunny apps env push .env.prod

# Replace all remote variables with the file's contents.
bunny apps env push .env.prod --replace

# Preview the diff without writing.
bunny apps env push --dry-run
```

| Flag          | Description                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `--container` | Target container (default: primary)                                                                    |
| `--replace`   | (`push` only) Drop remote variables that aren't in the file. Default is merge (file overrides remote). |
| `--dry-run`   | (`push` only) Print the diff (`+ added`, `~ changed`, `- removed`) without writing.                    |

`bunny apps env` is the only way to change a running container's variables; `deploy` and `pull` never touch them. An `env` block in `bunny.jsonc` is only used when a container is created, where a value naming a key in `.env` (`"API_KEY": "API_KEY"`) is replaced with that key's value.

## `bunny apps endpoints`

Manage endpoints (CDN or Anycast) per container.

```bash
bunny apps endpoints list
bunny apps endpoints add --type cdn --ssl --container-port 3000 --public-port 443
bunny apps endpoints add --type anycast --name tcp-api --container-port 5432 --public-port 5432
bunny apps endpoints remove <endpoint-id>
```

Endpoint names are unique per app; `--name` defaults to the type, numbered (`cdn-2`) when taken.

## `bunny apps volumes`

Manage persistent volumes.

```bash
bunny apps volumes list
bunny apps volumes remove <volume-id> --force
```

## `bunny apps registries`

Manage the container registries bunny.net pulls private images from. Running `bunny apps registries` without a subcommand lists them.

```bash
bunny apps registries
bunny apps registries list
bunny apps registries add --name "GitHub" --server ghcr.io --username myorg --password $TOKEN
bunny apps registries add --name "Docker Hub" --type dockerHub --username myorg --password $TOKEN
bunny apps registries update <registry-id> --name "GitHub (myorg)"
bunny apps registries update <registry-id> --username myorg --password $TOKEN   # rotate credentials
bunny apps registries remove <registry-id>
```

`--server` derives the type: `gitHub` for ghcr.io, `dockerHub` for docker.io, and `oci` for any other host (e.g. `registry.example.com:5000`). Pass `--type gitHub|dockerHub|oci` to set it directly; `oci` needs `--server`. `--output json` returns the normalized registry (`id`, `name`, `hostname`, `username`, `createdAt`, `lastUpdatedAt`) rather than the raw API model.

The `Source` column says where a registry comes from:

- **Connected** is one you added, with your own credentials.
- **Public** is a shared credential-free pull-through that bunny.net offers for `docker.io` and `ghcr.io`.
- **bunny.net** is the platform's own registry (`registry.bunny.net`), available to every account. It is what `bunny registry push` pushes to. It cannot be updated or removed, and needs no credentials of yours.

## `bunny apps regions`

View available regions, and view or set where an app runs.

```bash
bunny apps regions list
bunny apps regions show

# Always run in DE and UK
bunny apps regions set DE UK

# Allow three regions, always run in DE
bunny apps regions set DE UK NY --required DE
```

`--required` defaults to every allowed region and must be a subset of them.

## `bunny.jsonc` schema

The config carries a `version` field so we can detect and reject older shapes when they no longer match what the CLI expects. Versions are ISO date strings; the CLI throws a clear error if `version` is missing and asks you to regenerate the file via `bunny apps pull`.

A single-container app:

```jsonc
{
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "app": {
    "id": "app_xxx", // written by the CLI on first deploy
    "name": "my-api",
    "regions": ["LA", "UK"], // simple array
    "scaling": { "min": 1, "max": 3 },
    "containers": {
      "api": {
        "image": "ghcr.io/me/api:v1", // last deployed; rewritten each deploy
        "registry": "12345", // bunny registry id
        "dockerfile": "Dockerfile", // optional — enables the build path
        "context": ".", // optional — Docker build context
        "env": { "PORT": "3000" },
        "endpoints": [
          { "type": "cdn", "ssl": true, "ports": [{ "public": 443, "container": 3000 }] },
        ],
      },
    },
  },
}
```

A multi-container app — every container is its own entry in `app.containers`. `bunny apps deploy <image>` and `bunny apps deploy --dockerfile` require `--container <name>` to disambiguate which one to update; `bunny apps deploy` with no args builds or resolves every container's image and deploys them all.

```jsonc
{
  "version": "2026-05-11",
  "app": {
    "name": "my-stack",
    "regions": ["LA"],
    "containers": {
      "api": {
        "image": "ghcr.io/me/api:v1",
        "registry": "12345",
        "env": { "DB_URL": "postgres://db:5432/app" },
      },
      "db": {
        "image": "postgres:16",
        "env": { "POSTGRES_PASSWORD": "..." },
      },
    },
  },
}
```

### Regions: simple form vs advanced

Most users want a single list of regions that the app should run in:

```jsonc
"regions": ["LA", "UK"]
```

For the rare case where you need to distinguish "regions bunny.net is allowed to use" from "regions bunny.net must always have running", use the object form:

```jsonc
"regions": {
  "allowed": ["LA", "UK", "NY"],
  "required": ["LA"]
}
```

The array form sets both `allowed` and `required` to the same list under the hood.

### Health checks

Each container takes up to three probes. They differ in when they run and what a failure does:

| Probe       | Asks                          | Runs                              | After `failureThreshold` failures |
| ----------- | ----------------------------- | --------------------------------- | --------------------------------- |
| `startup`   | Has the app finished booting? | Until it first passes             | Restarts the container            |
| `readiness` | Can it serve requests now?    | Continuously, once startup passes | Stops sending it traffic          |
| `liveness`  | Is it still working?          | Continuously, once startup passes | Restarts the container            |

Give a slow boot (migrations, cache warm-up) a generous `startup` probe instead of a lenient `liveness` one, so a hang after boot is still caught quickly. Use `readiness` for problems a restart won't fix, like a lost database connection.

```jsonc
"probes": {
  // allow up to 2 minutes to boot: 24 checks, 5 seconds apart
  "startup": { "type": "http", "path": "/health", "periodSeconds": 5, "failureThreshold": 24 },
  "readiness": { "type": "http", "path": "/health" },
  "liveness": { "type": "tcp", "port": 3000 }
}
```

| Field                 | Default                             |
| --------------------- | ----------------------------------- |
| `type`                | Required: `http`, `tcp`, or `grpc`  |
| `path`                | `/` (`http` only)                   |
| `port`                | The container's first endpoint port |
| `initialDelaySeconds` | 10                                  |
| `periodSeconds`       | 10                                  |
| `timeoutSeconds`      | 7                                   |
| `failureThreshold`    | 3                                   |
| `successThreshold`    | 1                                   |

A probe on a container with no endpoints must set `port`, or the deploy fails.

`bunny apps pull` writes probes set in the dashboard into `bunny.jsonc`. A container with no `probes` block keeps whatever probes it already has; one with a `probes` block replaces them. The expected status code of an `http` probe and the service name of a `grpc` probe can't be set from `bunny.jsonc`. Probes in `bunny.jsonc` only apply when a container is created.

### Volumes, regions and scaling

Volumes are never shared: every region an app runs in, and every instance within a region, gets its own empty volume, and nothing syncs between them. A database in three regions, or scaled to three instances, is three unrelated databases. So `bunny apps deploy` refuses to create an app from a config where any container mounts a volume and either `regions` (or `regions.allowed`) lists more than one region or `scaling.max` is above 1. On an existing app, deploy checks the live app instead when it adds a container that mounts a new volume. It creates the volume first, sending the app's volumes list back with every existing volume unchanged, so their data is kept. If another volume on the app is being resized, that request fails; wait for the resize to finish and deploy again. Likewise `bunny apps scale` and `bunny apps regions set` refuse to scale or spread an app that has a volume. Keep one region and a maximum of 1, or pass `--allow-split-volumes` when separate data per copy is what you want (a cache, say).
