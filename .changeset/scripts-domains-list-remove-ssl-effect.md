---
"@bunny.net/cli": minor
---

feat(scripts): `scripts domains list`, `scripts domains remove` and `scripts domains ssl` move to the new Effect foundations.

Their flags are unchanged, and so are the requests a successful run sends. `scripts domains add` has not moved. What changes:

- `scripts domains list --output json` prints the hostname entries `scripts show` prints: `Id`, `Hostname`, `System`, `Managed`, `Ssl`, `ForceSSL`, `CertificateProvisionType` and `CertificateKeyType` as words. It printed the API's own keys (`Id`, `Value`, `ForceSSL`, …) with the certificate types as numbers.
- A script ID that is not a positive whole number (`0`, `-5`, `1.5`) is refused before any request. `scripts domains list 0` in a linked directory listed the linked script's domains, and `scripts domains remove <domain> 0` removed from it; both are now refused.
- A pull zone that no longer exists is reported as `Pull zone <id> not found.`, and a script that does not exist as `Edge Script <id> not found.`, where the API's own sentence was printed. The JSON error document keeps `Status: 404` and the API's `Field`.
- A script or a pull zone the CLI cannot read in full is an error with exit code 1, and nothing is removed or issued then. A hostname the API sends without an id or a name is such a case: it was listed, removed or given a certificate all the same.
- A removal, a certificate request or a force-SSL change answered with a success status and a body that is not the API's (a proxy's page, or JSON cut short) is an error with exit code 1 that reads `The API answered <operation> with HTTP 200 in a form this version of the CLI does not expect.`; its JSON document has a `Hint` and no `Status`. A page was an error before too, quoted in the message. JSON cut short was an unexpected error with exit code 2 on a removal, and on `scripts domains ssl` it was reworded as `Couldn't issue a certificate for <domain>: …`.
- A script sent as JSON that does not parse, or a pull zone on `list` and `remove`, is an error with exit code 1 (`API returned a 200 response that is not valid JSON.`, with `Status`), where it was an unexpected error with exit code 2. On `scripts domains ssl` the pull zone's case is reworded, see below, and has no `Status`. A refusal whose JSON body does not parse reads `API returned a <status> response that is not valid JSON.`, where it read `API request failed (<status>).`; its `Status` is kept. A refusal whose body is not JSON at all reads `API returned a non-JSON <status> response …`, naming the content type and the start of the body, where it read `API request failed (<status>).`.
- `scripts domains ssl` still rewords an API that cannot be reached, or a pull zone sent as JSON that does not parse, as `Couldn't issue a certificate for <domain>: …` with exit code 1; the reason after the colon is now the CLI's own sentence, not the runtime's.
- A hostname whose certificate type the CLI does not know makes its pull zone unreadable, so `scripts domains remove` and `scripts domains ssl` refuse every domain of that zone until the CLI is updated.
- At a terminal a progress line shows while the script is read (`Fetching Edge Script...`). Under `--verbose`, a hostname's `Certificate` and `CertificateKey` print as `[redacted]`, where they were printed as sent.
