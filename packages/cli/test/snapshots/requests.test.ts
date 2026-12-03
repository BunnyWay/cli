import { expect, setDefaultTimeout, test } from "bun:test";
import { runScenario } from "./harness/run.ts";
import { SCENARIOS } from "./scenarios/index.ts";

/**
 * What a snapshot cannot hold: how many times a command reads. A feature
 * snapshot keeps reads as a set, so a read sent twice looks like one. Here
 * a scenario is run and its requests are counted in the order they were sent.
 */

// A test here spawns the CLI up to three times; the default of five seconds leaves no margin on a busy machine.
setDefaultTimeout(120_000);

const requestsOf = async (id: string): Promise<string[]> => {
  const scenario = SCENARIOS.find((candidate) => candidate.id === id);
  if (scenario === undefined) throw new Error(`no scenario ${id}`);
  const run = await runScenario(scenario);
  return run.fake.log.map((request) => `${request.method} ${request.path}`);
};

test("env remove reads the script once and its secrets once, then deletes", async () => {
  // Before the move the script was read twice: once to select it, once for its entries.
  expect(await requestsOf("env-remove/variable-force")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "DELETE /compute/script/1001/variables/4001",
  ]);
});

test("delete reads the script once, then deletes it", async () => {
  expect(await requestsOf("delete/force")).toEqual([
    "GET /compute/script/1003",
    "DELETE /compute/script/1003",
  ]);
});

test("link by id and env pull each send one read and nothing else", async () => {
  expect(await requestsOf("link/by-id")).toEqual(["GET /compute/script/1001"]);
  expect(await requestsOf("env-pull/by-id")).toEqual([
    "GET /compute/script/1001",
  ]);
});

test("env set reads the script once and its secrets once, then sends one upsert", async () => {
  // Before the move the script was read twice: once to select it, once for the conflict check.
  expect(await requestsOf("env-set/variable")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
  ]);
  expect(await requestsOf("env-set/secret")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/secrets",
  ]);
});

test("env set refused for a name the other kind holds sends no write", async () => {
  expect(await requestsOf("env-set/variable-held-by-secret")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
  ]);
});

test("env push reads the script once and its secrets once, then one upsert per entry, in the file's order", async () => {
  // Before the move the script was read twice here too.
  expect(await requestsOf("env-push/all")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
    "PUT /compute/script/1001/variables",
    "PUT /compute/script/1001/secrets",
    "PUT /compute/script/1001/variables",
  ]);
});

test("a push with nothing picked, and one whose picker is cancelled, read the script and nothing more", async () => {
  for (const id of [
    "env-push/picked-nothing",
    "env-push/entries-cancelled",
    "env-push/secrets-cancelled",
  ]) {
    expect(await requestsOf(id)).toEqual(["GET /compute/script/1003"]);
  }
});

test("deploy uploads, publishes, then reads the script and its pull zone, in that order; under JSON it stops at the publish", async () => {
  expect(await requestsOf("deploy/publish")).toEqual([
    "POST /compute/script/1001/code",
    "POST /compute/script/1001/publish",
    "GET /compute/script/1001",
    "GET /pullzone/2001",
  ]);
  expect(await requestsOf("deploy/publish-json")).toEqual([
    "POST /compute/script/1001/code",
    "POST /compute/script/1001/publish",
  ]);
  expect(await requestsOf("deploy/skip-publish")).toEqual([
    "POST /compute/script/1001/code",
  ]);
});

test("a deploy whose upload fails sends no publish", async () => {
  expect(await requestsOf("deploy/upload-fails")).toEqual([
    "POST /compute/script/1001/code",
  ]);
});

test("deployments publish reads the script once, searches once, publishes, then reads the pull zone", async () => {
  expect(await requestsOf("deployments-publish/force")).toEqual([
    "GET /compute/script/1001",
    "GET /compute/script/1001/releases",
    "POST /compute/script/1001/publish/release-uuid-3004",
    "GET /pullzone/2001",
  ]);
});

test("a release id no release can have is answered without a search, and a search that hits its cap sends fifty requests and no publish", async () => {
  expect(await requestsOf("deployments-publish/release-zero")).toEqual([
    "GET /compute/script/1001",
  ]);
  const capped = await requestsOf("deployments-publish/past-the-page-cap");
  expect(capped).toHaveLength(51);
  expect(capped.filter((request) => request.startsWith("POST"))).toEqual([]);
});

test("`domains ssl` reads the zone before and after the certificate request, and `domains remove` reads it once before the delete", async () => {
  expect(await requestsOf("domains-ssl/json")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
    "GET /pullzone/loadFreeCertificate",
    "GET /pullzone/2001",
    "POST /pullzone/2001/setForceSSL",
  ]);
  expect(await requestsOf("domains-remove/force")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
    "DELETE /pullzone/2001/removeHostname",
  ]);
  expect(await requestsOf("domains-list/json")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
  ]);
});

test("`domains ssl` sends nothing after a certificate that does not land, and nothing at all for a hostname the zone does not have", async () => {
  expect(await requestsOf("domains-ssl/no-certificate")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
    "GET /pullzone/loadFreeCertificate",
    "GET /pullzone/2001",
  ]);
  expect(await requestsOf("domains-ssl/on-another-zone-json")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
  ]);
  expect(await requestsOf("domains-remove/system-hostname")).toEqual([
    "GET /compute/script/1001",
    "GET /pullzone/2001",
  ]);
});

test("`domains add` reads the zone once after the add, once more for a certificate, and once in all when the add is refused for a name already there", async () => {
  expect(await requestsOf("domains-add/json")).toEqual([
    "GET /compute/script/1001",
    "POST /pullzone/2001/addHostname",
    "GET /pullzone/2001",
  ]);
  // The listing after the add is where the name is looked up: no read before the certificate request, one after it.
  expect(await requestsOf("domains-add/ssl-json")).toEqual([
    "GET /compute/script/1001",
    "POST /pullzone/2001/addHostname",
    "GET /pullzone/2001",
    "GET /pullzone/loadFreeCertificate",
    "GET /pullzone/2001",
    "POST /pullzone/2001/setForceSSL",
  ]);
  // The read made after the refused add is reused for the CNAME target.
  expect(await requestsOf("domains-add/already-attached-json")).toEqual([
    "GET /compute/script/1001",
    "POST /pullzone/2001/addHostname",
    "GET /pullzone/2001",
  ]);
});

test("`domains add` sends no certificate request for a name its listing does not show, and nothing after a refused certificate", async () => {
  expect(await requestsOf("domains-add/listing-lacks-name-ssl-json")).toEqual([
    "GET /compute/script/1001",
    "POST /pullzone/2001/addHostname",
    "GET /pullzone/2001",
  ]);
  expect(await requestsOf("domains-add/ssl-refused-json")).toEqual([
    "GET /compute/script/1001",
    "POST /pullzone/2001/addHostname",
    "GET /pullzone/2001",
    "GET /pullzone/loadFreeCertificate",
  ]);
});

test("`create --domain` creates the script, then adds the name and reads the new zone once", async () => {
  expect(await requestsOf("create/domain-json")).toEqual([
    "POST /compute/script",
    "POST /pullzone/9002/addHostname",
    "GET /pullzone/9002",
  ]);
  // Without a domain the creation is the one request: the script is not read back.
  expect(await requestsOf("create/standalone-json")).toEqual([
    "POST /compute/script",
  ]);
  // An answer that cannot be read is not followed by a second creation, nor by anything else.
  expect(await requestsOf("create/answer-drift-json")).toEqual([
    "POST /compute/script",
  ]);
});

test("`init --deploy` sends one creation and nothing else: the script is not read back, and a failed creation is not sent again", async () => {
  expect(await requestsOf("init/deploy-json")).toEqual([
    "POST /compute/script",
  ]);
  expect(await requestsOf("init/deploy-fails-json")).toEqual([
    "POST /compute/script",
  ]);
  expect(await requestsOf("init/deploy-answer-unread")).toEqual([
    "POST /compute/script",
  ]);
  // Without `--deploy` nothing is asked of the API, logged in or not.
  expect(await requestsOf("init/defaults-json")).toEqual([]);
});
