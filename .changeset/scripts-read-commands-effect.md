---
"@bunny.net/cli": minor
---

feat(scripts): `scripts list`, `show`, `stats` and `deployments list` move to the new Effect foundations, and their `--output json` documents change.

**Breaking for scripts that read the JSON output.** These four commands printed the API's own body. They now print documents the CLI defines: PascalCase keys, as the API's own, with names the CLI chooses, dates as UTC instants (`2026-03-04T05:06:07.891Z`), words where the API has numbers, and `null` for a missing value. `packages/cli/README.md` shows each one.

- `scripts list`: `Id` and `Name` keep their names, `ScriptType` (1, 2) is `Type` (`standalone`, `middleware`), `LinkedPullZones` is `PullZones` (`Id`, `Name`, `Hostname`), `MonthlyRequestCount` and `MonthlyCpuTime` are `MonthlyRequests` and `MonthlyCpuTimeMs`, `MonthlyCost` keeps its name, and `IntegrationId`, `RepositoryId` and `Integration` are one `Integration` object. `DeploymentKey`, `Deleted` and `EdgeScriptVariables` are no longer printed.
- `scripts show`: the same script, plus `Variables` (`Id`, `Name`, `DefaultValue`, `Required`) and `Hostnames` (`Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType` and `CertificateKeyType` as words). `DeploymentKey` is no longer printed.
- `scripts deployments list`: `Id`, `Uuid`, `Status` (`live`, `archived`), `Author`, `AuthorEmail`, `Note`, `CommitSha`, `ReleasedAt`, `PublishedAt`. `Code` and `Deleted` are no longer printed, and a release that was never published has `PublishedAt: null`.
- `scripts stats`: `From`, `To`, `Hourly`, `TotalRequests`, `TotalCpuTimeMs`, `AverageCpuTimeMs`, `TotalMonthlyCost`, and `Buckets`, which merges the three charts into one array (`Time`, `Requests`, `AverageCpuTimeMs`, `TotalCpuTimeMs`).

What else changes:

- `scripts stats --from` and `--to` are read as UTC and sent as full instants. They take `YYYY-MM-DD`, or an ISO 8601 date and time with an optional zone. Forms that were passed through as typed (`2026/05/01`, `May 1 2026`, `2026-05-01 10:00`) and dates that do not exist are now refused before any request.
- `scripts deployments list` gains `--limit <n>`: it shows at most `n` deployments, newest first. A bare `--limit`, or one given more than once, is an error. "Live at" is printed when a listed deployment is live, or when the script names a current deployment the listing does not show.
- Dates in text output are read as UTC when the API sends them without a zone, and shown in local time. `deployments list` showed such a date as if it were already local. A release that was never published shows `—`.
- `scripts show` prints `Last Modified` like the other dates, where it printed the API's text.
- A script that was never released shows `—` as its current release, and `CurrentReleaseId: null` in the documents, where the API's own `-1` was printed.
- When the hostnames of a linked pull zone cannot be read, `show` prints a warning on stderr in every format (under `--output json` the document is still printed on stdout), and `deployments list` prints it in text mode, the only mode in which it reads the hostnames. They said nothing before, and still succeed. A pull zone cannot be read when the API refuses the request or answers with an error (a 404, a 500), when the API cannot be reached, or when the answer cannot be used: one of the zone's hostnames has no name or no ID, or a certificate type the CLI has no word for.
- A hostname's URL is `https://` only when it has a certificate. When the API does not say whether a hostname has one, it was shown as `https://` if it forces SSL, and is now `http://`.
- An answer from the API that the CLI cannot read in full (a release whose date is not one, a script without a name) is an error naming the operation, with exit code 1.
- A script that does not exist is reported as `Edge Script <id> not found.`
- An answer sent as JSON that does not parse is an error with exit code 1, where it was an unexpected error with exit code 2.
- Under `--verbose`, the certificate a pull zone sends with a hostname is redacted in the logged body. Its two certificate types (`CertificateKeyType`, `CertificateProvisionType`) are shown.
