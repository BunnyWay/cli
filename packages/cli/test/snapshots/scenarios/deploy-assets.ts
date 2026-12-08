import {
  type FakeApi,
  type FakePullZone,
  type FakeStorage,
  type Fault,
  IDS,
  type StorageFault,
  sha256Of,
  zonePasswordOf,
} from "@bunny.net/scripting/testing";
import type { ProjectFile } from "../harness/sandbox.ts";
import type { Scenario } from "../harness/scenario.ts";
import { atTerminal, BETA, GAMMA, spawned } from "./helpers.ts";

/**
 * `scripts deploy` in a project whose `bunny.jsonc` has `scripts.assets`:
 * what it asks, what it creates and changes on the API and on the storage
 * host, what it writes back to the file, and what each failure leaves.
 *
 * Every scenario that reaches storage asks the harness for the fake storage
 * host, and seeds what it needs in both fakes: a storage zone is the
 * account's (the fake API lists it) and holds files (the storage host
 * serves them).
 *
 * The fake storage host accepts a new zone's password at once; a real one
 * was seen refusing it at first (2026-12-07). The scenarios that stand for
 * that refusal make it with a fault on the marker's read.
 *
 * Left out, and why:
 *
 * - **Files that differ only by case or Unicode form.** The warning for
 *   them needs two such names in one directory, which a file system that
 *   folds names cannot hold, so the snapshot would not be the same on
 *   every machine. Held in process, in `commands/scripts/deploy.test.ts`
 *   ("what the sync warns of once the files are up"), on a tree in memory
 *   that keeps cases apart.
 * - **A `bunny.jsonc` that may not be written.** The harness has no skip
 *   for root, for whom every file is writable. The refusal is pinned here
 *   with a text the entry cannot be placed in; the read-only file is held
 *   in process.
 * - **A sync cut short with several uploads under way.** Whether a cut
 *   request reached the listener is not the command's to decide: the
 *   scenarios that fail an upload have one file to upload.
 * - **More than twenty failed uploads, or uploads not verified.** The bound
 *   of a list is staged for failed removals; for these two lists it is
 *   held in process, in the same file ("more than twenty uploads fail,
 *   and more than twenty are not verified").
 * - **A zone this deploy created whose password is refused at every
 *   attempt.** The waits run out after 31 s of real waiting, which does not
 *   belong in this suite. Held in process under the test clock, in the
 *   same file ("refused at every attempt").
 */

type Files = Record<string, string | ProjectFile>;

const BUILD: Files = { "dist/index.js": "export default { fetch() {} };\n" };

/** The text of a `bunny.jsonc` whose `scripts` section has these keys, each on its line. */
const sectionText = (...keys: string[]): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": {\n    ${keys.join(",\n    ")}\n  }\n}\n`;
const section = (...keys: string[]): Files => ({
  "bunny.jsonc": sectionText(...keys),
});

const ID = `"id": ${IDS.alpha}`;
/** A script to create: a name, no id. */
const NAME = '"name": "my-script"';
const MAIN = '"main": "dist/index.js"';
/** Assets with no storage zone named: its name is derived from the account's id and the script's name. */
const DERIVED = '"assets": { "directory": "./public" }';
/** Assets in the storage zone the file names. */
const BOUND = '"assets": { "directory": "./public", "binding": "site-assets" }';
const listed = (...entries: string[]): string =>
  `"pullZones": [${entries.join(", ")}]`;
const STRAY = `{ "id": ${IDS.strayZone} }`;

/** The one page of a site. */
const INDEX = "<h1>site</h1>\n";
const PAGE: Files = { "public/index.html": INDEX };

/** A change to the two fakes before the run. */
interface Arranged {
  readonly api?: (fake: FakeApi) => void;
  readonly storage?: (storage: FakeStorage) => void;
}

/** Several changes as the two fields a scenario takes. The storage host is always asked for. */
const arranged = (
  ...parts: Arranged[]
): Required<Pick<Scenario, "api" | "storage">> => ({
  api: (fake) => {
    for (const part of parts) part.api?.(fake);
  },
  storage: (storage) => {
    for (const part of parts) part.storage?.(storage);
  },
});

const apiFault = (...faults: Fault[]): Arranged => ({
  api: (fake) => {
    fake.faults.push(...faults);
  },
});

const storageFault = (...faults: StorageFault[]): Arranged => ({
  storage: (storage) => {
    storage.faults.push(...faults);
  },
});

const INTERNAL_ERROR = { Message: "Internal error" };

/** The id of a storage zone that was in the account before any deploy. */
const OLD_ZONE = 7101;
/** The storage zone a deploy derives for the script `my-script` of the seeded account, which `NAME` creates. */
const CREATED_ZONE = "sz-222e0734-my-script";
/** The ids a first deploy of the seeded account gives the storage zone and the pull zone it creates. */
const FIRST_ZONE = 9001;
const FIRST_PULL_ZONE = 9002;

/**
 * A storage zone of the account, in both fakes: listed by the API, and on
 * the storage host with its files. `marker` is the script the zone is
 * marked for, or the marker file's own text.
 */
const storageZone = (given: {
  readonly name?: string;
  readonly id?: number;
  readonly files?: Readonly<Record<string, string>>;
  readonly marker?: number | string;
  readonly deleted?: boolean;
}): Arranged => {
  const { name = "site-assets", id = OLD_ZONE, deleted = false } = given;
  const password = zonePasswordOf(id);
  const files: Record<string, string> = {
    ...(given.marker === undefined
      ? {}
      : {
          ".bunny/assets.json":
            typeof given.marker === "number"
              ? `{"version":1,"script":${given.marker}}\n`
              : given.marker,
        }),
    ...given.files,
  };
  return {
    api: (fake) => {
      fake.state.storageZones.push({
        Id: id,
        Name: name,
        Region: "DE",
        Password: password,
        Deleted: deleted,
        PullZones: [],
      });
      // What the API creates next gets the id after it, as on an account where this zone was created.
      fake.state.nextId = Math.max(fake.state.nextId, id + 1);
    },
    storage: (storage) => {
      storage.state.zones.set(name, {
        id,
        password,
        region: "DE",
        deleted,
        files: new Map(
          Object.entries(files).map(([path, content]) => {
            const bytes = new TextEncoder().encode(content);
            return [path, { bytes, checksum: sha256Of(bytes) }];
          }),
        ),
        directories: new Set(),
      });
    },
  };
};

type EdgeRule = NonNullable<FakePullZone["EdgeRules"]>[number];

const ALPHA_SCRIPT = { id: IDS.alpha, name: "alpha-standalone" };
const BETA_SCRIPT = { id: IDS.beta, name: "beta-middleware" };

/** The `Guid`s of the two seeded rules, in the fake's form. The scan of the snapshots lets exactly these through. */
const RULE_GUID = {
  "404": "00000000-0000-4000-8000-000000008001",
  POST: "00000000-0000-4000-8000-000000008002",
} as const;

/** An edge rule as a deploy puts it for a script: written out here, not taken from the command. */
const rule = (
  kind: "404" | "POST",
  script: { readonly id: number; readonly name: string },
): EdgeRule => ({
  Guid: RULE_GUID[kind],
  ActionType: 21,
  ActionParameter1: String(script.id),
  ActionParameter2: script.name,
  Triggers: [
    {
      Type: kind === "404" ? 8 : 9,
      PatternMatches: [kind],
      PatternMatchingType: 0,
    },
  ],
  ExtraActions: [{ ActionType: 24 }],
  TriggerMatchingType: 0,
  Description: "",
  Enabled: true,
});

const RULES_FOR_ALPHA = [rule("404", ALPHA_SCRIPT), rule("POST", ALPHA_SCRIPT)];

/** A pull zone of the account made to serve from a storage zone, with these edge rules. */
const serving = (
  pullZone: number,
  storageZoneId: number,
  rules: ReadonlyArray<EdgeRule> = RULES_FOR_ALPHA,
): Arranged => ({
  api: (fake) => {
    const zone = fake.state.pullZones.get(pullZone);
    if (zone === undefined) {
      throw new Error(`deploy-assets: no pull zone ${pullZone} to arrange`);
    }
    zone.OriginType = 2;
    zone.StorageZoneId = storageZoneId;
    zone.EdgeRules = [...rules];
    for (const storage of fake.state.storageZones) {
      const others = storage.PullZones.filter((one) => one.Id !== pullZone);
      storage.PullZones =
        storage.Id === storageZoneId
          ? [...others, { Id: pullZone, Name: zone.Name }]
          : others;
    }
  },
});

/** A pull zone as `POST /pullzone` makes one, in the account before the run. */
const pullZone = (id: number, name: string): Arranged => ({
  api: (fake) => {
    fake.state.pullZones.set(id, {
      Id: id,
      Name: name,
      OriginUrl: "",
      Enabled: true,
      Hostnames: [
        {
          Id: id + 1,
          Value: `${name}.b-cdn.test`,
          ForceSSL: false,
          IsSystemHostname: true,
          IsManagedHostname: false,
          HasCertificate: true,
          Certificate: null,
          CertificateKey: null,
          CertificateKeyType: 0,
          CertificateProvisionType: 4,
        },
      ],
    });
    fake.state.nextId = Math.max(fake.state.nextId, id + 2);
  },
});

/**
 * The account as a first deploy with assets left it: the storage zone
 * with its marker and the page, and the pull zone it created serving
 * from it with both rules. `zone` is the storage zone's name.
 */
const deployed = (zone = "site-assets", page = INDEX): Arranged[] => [
  storageZone({
    name: zone,
    id: FIRST_ZONE,
    marker: IDS.alpha,
    files: { "index.html": page },
  }),
  pullZone(FIRST_PULL_ZONE, "alpha-standalone"),
  serving(FIRST_PULL_ZONE, FIRST_ZONE),
];
/** The project as that first deploy left it: the created zone's id is in the file. */
const DEPLOYED_PROJECT: Files = {
  ...BUILD,
  ...PAGE,
  ...section(
    ID,
    MAIN,
    BOUND,
    listed(`{ "id": ${FIRST_PULL_ZONE}, "name": "alpha-standalone" }`),
  ),
};

/** A storage zone that was there before, marked for the project's script, with a pull zone the file lists serving from it and running the script: nothing of the zones is left to do. */
const settled = (files: Readonly<Record<string, string>>): Arranged[] => [
  storageZone({ marker: IDS.alpha, files }),
  serving(IDS.strayZone, OLD_ZONE),
];
const SETTLED_PROJECT: Files = {
  ...BUILD,
  ...PAGE,
  ...section(ID, MAIN, BOUND, listed(STRAY)),
};

/**
 * The creation of a script answered with a script that has no pull zone,
 * by fault: the fake always makes the zone a creation asks for. The
 * answer is the seeded script that has none, under the name asked for, so
 * the code that follows has a script to go to.
 */
const creationWithoutZone: Arranged = {
  api: (fake) => {
    const bare = fake.state.scripts.get(IDS.gamma);
    if (bare === undefined) {
      throw new Error("deploy-assets: the seeded script with no zone is gone");
    }
    fake.faults.push({
      method: "POST",
      path: "/compute/script",
      status: 201,
      body: { ...bare.script, Name: "my-script" },
    });
  },
};

/** Twenty-two stored files that are not in the directory: more than a list on stderr shows. */
const MANY_OLD: Readonly<Record<string, string>> = Object.fromEntries(
  Array.from({ length: 22 }, (_, index) => [
    `old/${String(index + 1).padStart(2, "0")}.css`,
    "/* old */\n",
  ]),
);

const LOGGED_OUT = { auth: "none" } as const;

export const deployAssetsScenarios: Scenario[] = [
  // A first deploy: no storage zone, no pull zone listed.
  atTerminal(
    "deploy-assets/first-asked-accepted",
    "scripts deploy",
    [true],
    "A first deploy with assets at a terminal, no pull zone listed and no storage zone named: the account's id is read for the storage zone's name, one question lists what would be created, and a yes creates the storage zone, syncs the page, creates the pull zone, writes its id to `bunny.jsonc` (the file after the run shows it), adds the two rules, then uploads and publishes the code.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, DERIVED) },
      storage: true,
    },
  ),
  atTerminal(
    "deploy-assets/first-asked-declined",
    "scripts deploy",
    [false],
    "The same question answered no: `Cancelled.` on stdout, exit 0, and neither the API nor the storage host received a write; the file is as it was.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, DERIVED) },
      storage: true,
    },
  ),
  atTerminal(
    "deploy-assets/first-json-needs-force",
    "scripts deploy --output json",
    [],
    "Under JSON nobody is asked, even at a terminal: the lines are on stderr, the deploy is refused with a hint naming `--force`, and neither host received a write.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, DERIVED) },
      storage: true,
    },
  ),
  atTerminal(
    "deploy-assets/first-json-forced",
    "scripts deploy --force --output json",
    [],
    "Under JSON with `--force`, at a terminal: no prompt opens, the same lines go to stderr, and the document has `PullZones` (`Created: true`), `StorageZone` (`Created: true`, the derived name) and `Assets`. `GET /user` is among the reads, since no storage zone is named. Nothing says where it is live: under JSON a deploy does not.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, DERIVED) },
      storage: true,
    },
  ),

  // A second deploy of the state the first one left.
  spawned(
    "deploy-assets/second-nothing-to-do",
    "scripts deploy",
    "Deployed again with nothing changed and nobody to ask: nothing is asked, no storage zone or pull zone is written to, no rule step is printed, the sync is `0 uploaded, 0 removed, 1 unchanged`, and the code is uploaded and published. `GET /user` is not sent: the file names the storage zone. One `Live at` line for the zone, on stderr.",
    { files: DEPLOYED_PROJECT, ...arranged(...deployed()) },
  ),
  spawned(
    "deploy-assets/second-nothing-to-do-json",
    "scripts deploy --output json",
    "The same under JSON: `Created: false` for both zones, `OriginChanged: false`, and an empty sync.",
    { files: DEPLOYED_PROJECT, ...arranged(...deployed()) },
  ),
  spawned(
    "deploy-assets/second-nothing-to-do-verbose",
    "scripts deploy --verbose",
    "The same under `--verbose`: each request to the API and to the storage host is traced by its line and its status; the answers that hold a zone's password (the storage zone, each pull zone, the listing) are `Body: not shown`, and nothing of a password or of the account's id is printed.",
    { files: DEPLOYED_PROJECT, ...arranged(...deployed()) },
  ),

  // A failed upload, and the deploy after it.
  spawned(
    "deploy-assets/upload-fails",
    "scripts deploy --force",
    "The upload of the one file is answered 500, by fault: the storage zone was created and marked, the file's path and why are on stderr, nothing was removed, no pull zone is created, no code is uploaded, exit 1.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(
        storageFault({
          method: "PUT",
          path: "/site-assets/index.html",
          status: 500,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/upload-resumed",
    "scripts deploy --force",
    "Deployed again from what that failure left (the storage zone, marked for the script, holding no file; no pull zone; the file unchanged): the zone is found by its name and not created again, the marker is not written again, the file is uploaded, and the pull zone is created and recorded.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(storageZone({ id: FIRST_ZONE, marker: IDS.alpha })),
    },
  ),

  // A storage zone that refuses its password.
  spawned(
    "deploy-assets/created-zone-password-late",
    "scripts deploy --force",
    "The storage zone the deploy creates refuses its password once: the storage host answers the marker's read 401 (by fault), as a storage host was seen to do for a new zone. One line on stderr says the deploy tries again, the marker is read again after one second, and the deploy goes through. The wait is a real second: a spawned process has no test clock, and the scenario stands for the delay a storage host was seen to have. The storage section shows the marker read twice, in order.",
    {
      files: { ...BUILD, ...PAGE, ...section(NAME, MAIN, DERIVED) },
      ...arranged(
        storageFault({
          method: "GET",
          path: `/${CREATED_ZONE}/.bunny/assets.json`,
          status: 401,
          times: 1,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/created-zone-password-late-verbose",
    "scripts deploy --force --verbose",
    "The same under `--verbose`: each attempt's requests are traced as any request is, so the marker's read is traced with its 401, then again with its answer after the wait.",
    {
      files: { ...BUILD, ...PAGE, ...section(NAME, MAIN, DERIVED) },
      ...arranged(
        storageFault({
          method: "GET",
          path: `/${CREATED_ZONE}/.bunny/assets.json`,
          status: 401,
          times: 1,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/existing-zone-password-refused",
    "scripts deploy --force",
    "The storage zone the file names was there before the run, and the storage host answers the marker's read 401 (by fault): the deploy fails at once, after one read, with no hint and no line of waiting. Only a zone the run created is read again.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX }),
        storageFault({
          method: "GET",
          path: "/site-assets/.bunny/assets.json",
          status: 401,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/existing-zone-password-refused-json",
    "scripts deploy --force --output json",
    "The same under JSON: the error document has no hint.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX }),
        storageFault({
          method: "GET",
          path: "/site-assets/.bunny/assets.json",
          status: 401,
        }),
      ),
    },
  ),

  // Pull zones the file lists.
  atTerminal(
    "deploy-assets/listed-zone-repointed",
    "scripts deploy",
    [true],
    "A listed pull zone that serves from somewhere else: the question says its origin will be replaced, naming the zone by its id and the API's name, and a yes re-points it and adds the two rules. No pull zone is created and the file is not written.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND, listed(STRAY)) },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/listed-zone-repointed-json",
    "scripts deploy --force --output json",
    "The same with `--force` under JSON: `Created: false`, `OriginChanged: true`.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND, listed(STRAY)) },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/linked-zone-listed",
    "scripts deploy --force",
    "The script's own linked pull zone, listed: it is set up as any other, its origin replaced by the storage zone and the two rules added, so the script is reached through the rules.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(
          ID,
          MAIN,
          BOUND,
          listed(`{ "id": ${IDS.alphaZone}, "name": "alpha-zone" }`),
        ),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/named-entry-created",
    "scripts deploy --force",
    "An entry with a name and no id: a pull zone of that name is created, and its id is written into that entry (the file after the run shows it), before its rules are added.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(ID, MAIN, BOUND, listed('{ "name": "my-site" }')),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/entry-label-differs",
    "scripts deploy",
    "An entry's `name` beside its `id` is a label: it is not sent and not compared, and one warning says what the API calls the zone. Nothing else is to do.",
    {
      files: {
        ...DEPLOYED_PROJECT,
        ...section(
          ID,
          MAIN,
          BOUND,
          listed(`{ "id": ${FIRST_PULL_ZONE}, "name": "marketing-site" }`),
        ),
      },
      ...arranged(...deployed()),
    },
  ),
  spawned(
    "deploy-assets/entry-id-unknown",
    "scripts deploy --force",
    "An entry whose id the account has no pull zone under: refused when the zones are read, naming the entry, before anything is written to either host.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(ID, MAIN, BOUND, listed('{ "id": 2999 }')),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/entry-id-unknown-json",
    "scripts deploy --force --output json",
    "The same under JSON: the error document keeps `status: 404` and the `field` of the API's body.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(ID, MAIN, BOUND, listed('{ "id": 2999 }')),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/entry-zone-deleted",
    "scripts deploy",
    "The pull zone a first deploy created was deleted since, and the file still lists it: the same refusal, naming the entry to remove; the storage zone and its files are left as they are.",
    {
      files: DEPLOYED_PROJECT,
      ...arranged(
        storageZone({
          id: FIRST_ZONE,
          marker: IDS.alpha,
          files: { "index.html": INDEX },
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/second-zone-fails",
    "scripts deploy --force",
    "Two zones listed, and the origin of the second cannot be set (a 500, by fault): the first is set up, then warnings say the assets are synced, no code was uploaded and which zone was set up before, and the failure names the second zone. Exit 1, nothing published.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(
          ID,
          MAIN,
          BOUND,
          listed(STRAY, `{ "id": ${IDS.alphaZone} }`),
        ),
      },
      ...arranged(
        apiFault({
          method: "POST",
          path: `/pullzone/${IDS.alphaZone}`,
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/second-zone-fails-midway",
    "scripts deploy --force",
    "The same with the second zone's second rule failing (by fault): one more warning says how far that zone got, its origin and one rule.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(
          ID,
          MAIN,
          BOUND,
          listed(STRAY, `{ "id": ${IDS.alphaZone} }`),
        ),
      },
      ...arranged(
        apiFault({
          method: "POST",
          path: `/pullzone/${IDS.alphaZone}/edgerules/addOrUpdate`,
          status: 500,
          body: INTERNAL_ERROR,
          after: 1,
        }),
      ),
    },
  ),

  // `deploy --force` creating the script in the same run.
  spawned(
    "deploy-assets/create-forced-empty-list",
    "scripts deploy --force",
    "`deploy --force` creates the script and deploys its assets in one run, with no pull zone listed: the script's linked zone is written to `bunny.jsonc` after `scripts.id`, and is the one target: read by its id, re-pointed to the storage zone, given the two rules. No second pull zone is created. The question's lines are on stderr after the creation's, and nobody is asked.",
    {
      files: { ...BUILD, ...PAGE, ...section(NAME, MAIN, DERIVED) },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/create-forced-empty-list-json",
    "scripts deploy --force --output json",
    "The same under JSON: the linked zone is `Created: false`, `OriginChanged: true`, beside `Created` for the script.",
    {
      files: { ...BUILD, ...PAGE, ...section(NAME, MAIN, DERIVED) },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/create-forced-listed-entry",
    "scripts deploy --force",
    "The script is created beside a list that has an entry: the entry is the target, the linked zone is left alone and is not added to the list, and a line says so.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(NAME, MAIN, BOUND, listed(STRAY)),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/create-forced-named-entry",
    "scripts deploy --force",
    "The script is created beside an entry with a name and no id: a pull zone of that name is created and its id written into the entry; the linked zone is not added.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(NAME, MAIN, BOUND, listed('{ "name": "my-site" }')),
      },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/create-forced-no-linked-zone-json",
    "scripts deploy --force --output json",
    "The creation answers a script with no pull zone (by fault) and none is listed: the code is uploaded and published, the assets are not touched, a warning says to list a pull zone, exit 0, and the document has `Assets: { Synced: false }` and no zone key. Neither `GET /user` nor a storage request is sent.",
    {
      files: { ...BUILD, ...PAGE, ...section(NAME, MAIN, DERIVED) },
      ...arranged(creationWithoutZone),
    },
  ),
  spawned(
    "deploy-assets/create-forced-listed-entry-no-linked-zone",
    "scripts deploy --force",
    "The creation answers a script with no pull zone (by fault) beside a list that has an entry: the entry is the target as in any deploy with assets, and no line speaks of a linked zone.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(NAME, MAIN, BOUND, listed(STRAY)),
      },
      ...arranged(creationWithoutZone),
    },
  ),

  // A storage zone that exists.
  atTerminal(
    "deploy-assets/unmarked-zone-asked",
    "scripts deploy",
    [true],
    "The storage zone the file names exists, holds files and has no marker: the question says it is not marked for this script and how many files would be uploaded and removed; a yes writes the marker, then syncs.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        storageZone({
          files: { "index.html": "<h1>old</h1>\n", "old.css": "old\n" },
        }),
        serving(IDS.strayZone, OLD_ZONE),
      ),
    },
  ),
  spawned(
    "deploy-assets/unmarked-zone-forced",
    "scripts deploy --force",
    "The same with `--force` and nobody to ask: the same line on stderr, then the marker and the sync.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        storageZone({
          files: { "index.html": "<h1>old</h1>\n", "old.css": "old\n" },
        }),
        serving(IDS.strayZone, OLD_ZONE),
      ),
    },
  ),
  spawned(
    "deploy-assets/unmarked-zone-no-pull-zone-forced",
    "scripts deploy --force",
    "The same unmarked storage zone with no pull zone listed: the lines on stderr hold both things that are asked, the pull zone to create first and the sync of the unmarked zone second. Then the marker and the sync, the pull zone created and written to `bunny.jsonc`, its two rules, the code.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(
        storageZone({
          files: { "index.html": "<h1>old</h1>\n", "old.css": "old\n" },
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/marker-of-another-script-forced",
    "scripts deploy --force",
    "The storage zone is marked for another script: refused even with `--force`, before any listing and with no write to either host.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        storageZone({ marker: IDS.beta, files: { "index.html": INDEX } }),
        serving(IDS.strayZone, OLD_ZONE),
      ),
    },
  ),
  spawned(
    "deploy-assets/marker-unreadable-forced",
    "scripts deploy --force",
    "The storage zone holds a file at the marker's path that is no marker (the seeded zone's): refused even with `--force`, with no write.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(
          ID,
          MAIN,
          '"assets": { "directory": "./public", "binding": "assets" }',
          listed(STRAY),
        ),
      },
      storage: true,
    },
  ),
  atTerminal(
    "deploy-assets/empty-directory-asked",
    "scripts deploy",
    [true],
    "The assets directory holds nothing a sync owns (one dot file) and the zone holds two files: the question says the sync removes all of them and uploads none; a yes removes them.",
    {
      files: {
        ...BUILD,
        "public/.gitkeep": "",
        ...section(ID, MAIN, BOUND, listed(STRAY)),
      },
      ...arranged(
        ...settled({ "index.html": INDEX, "css/site.css": "body {}\n" }),
      ),
    },
  ),
  spawned(
    "deploy-assets/empty-directory-forced-json",
    "scripts deploy --force --output json",
    "The same with `--force` under JSON: the line on stderr, `Removed: 2`, `Uploaded: 0`.",
    {
      files: {
        ...BUILD,
        "public/.gitkeep": "",
        ...section(ID, MAIN, BOUND, listed(STRAY)),
      },
      ...arranged(
        ...settled({ "index.html": INDEX, "css/site.css": "body {}\n" }),
      ),
    },
  ),
  atTerminal(
    "deploy-assets/rule-of-another-script-asked",
    "scripts deploy",
    [true],
    "A rule of the listed zone runs another script: the question names both script ids, and a yes updates that rule by its `Guid`; the line for it says which script it ran. The other rule runs this script already and is left alone.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        storageZone({ marker: IDS.alpha, files: { "index.html": INDEX } }),
        serving(IDS.strayZone, OLD_ZONE, [
          rule("404", BETA_SCRIPT),
          rule("POST", ALPHA_SCRIPT),
        ]),
      ),
    },
  ),
  spawned(
    "deploy-assets/kept-files-warned",
    "scripts deploy",
    "Two stored files are not removed though the directory does not hold them: one whose name differs from an uploaded file's by case only, one whose name is now a directory of an uploaded file. One warning each, with the path; nothing is asked.",
    {
      files: {
        ...SETTLED_PROJECT,
        "public/docs/guide.html": "<h1>guide</h1>\n",
      },
      ...arranged(
        ...settled({
          "index.html": INDEX,
          "Index.html": "<h1>stale</h1>\n",
          docs: "a file where a directory now is\n",
        }),
      ),
    },
  ),

  // `--skip-publish`.
  spawned(
    "deploy-assets/skip-publish-json",
    "scripts deploy --skip-publish --output json",
    "`--skip-publish` with assets: the code is uploaded, nothing of the assets is touched (no request reaches the storage host, no zone is read), one line says so, and the document has `Assets: { Synced: false }` and no zone key.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, DERIVED) },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/skip-publish-invalid-directory-json",
    "scripts deploy --skip-publish --output json",
    "`--skip-publish` with an assets directory that a deploy would refuse (it leaves the project): nothing of the assets is checked, so it passes, with the same line and document.",
    {
      files: {
        ...BUILD,
        ...section(ID, MAIN, '"assets": { "directory": "../site" }'),
      },
      storage: true,
    },
  ),

  // Names the API refuses, by the fake's rule.
  spawned(
    "deploy-assets/storage-zone-name-taken",
    "scripts deploy --force",
    "The storage zone's name is held by a zone the API marks deleted: no zone is found under the name, and the creation is refused as taken (by the fake's rule). The failure gives the API's refusal and the key to set; nothing else was done.",
    {
      files: SETTLED_PROJECT,
      ...arranged(storageZone({ deleted: true })),
    },
  ),
  spawned(
    "deploy-assets/pull-zone-name-taken",
    "scripts deploy --force",
    "An entry names a pull zone to create, and the account has one of that name: the creation is refused (by the fake's rule). The assets are synced by then, which a warning says; the failure says how to list the zone that exists, or to choose another name.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(ID, MAIN, BOUND, listed('{ "name": "stray-zone" }')),
      },
      storage: true,
    },
  ),

  // The assets directory, refused before the login.
  spawned(
    "deploy-assets/directory-outside-project",
    "scripts deploy",
    "An assets directory that leaves the project (`..`), logged out: refused for the directory, before the login is asked for.",
    {
      files: {
        ...BUILD,
        ...section(ID, MAIN, '"assets": { "directory": "../site" }'),
      },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/directory-holds-main",
    "scripts deploy",
    "An assets directory that holds the script's own file below it, logged out: refused before the login.",
    {
      files: {
        "build/worker/index.js": "export default { fetch() {} };\n",
        "build/index.html": INDEX,
        ...section(
          ID,
          '"main": "build/worker/index.js"',
          '"assets": { "directory": "./build" }',
        ),
      },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/directory-is-main-directory",
    "scripts deploy",
    "An assets directory that is the directory of the script's own file, logged out: refused before the login.",
    {
      files: {
        ...BUILD,
        ...section(ID, MAIN, '"assets": { "directory": "./dist" }'),
      },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/directory-is-a-file",
    "scripts deploy",
    "`scripts.assets.directory` names a file, logged out: refused before the login.",
    {
      files: {
        ...BUILD,
        public: "not a directory\n",
        ...section(ID, MAIN, DERIVED),
      },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/directory-through-link",
    "scripts deploy",
    "The assets directory is reached through a symbolic link on the way, logged out: refused before the login, naming the link.",
    {
      files: {
        ...BUILD,
        "real/site/index.html": INDEX,
        ...section(ID, MAIN, '"assets": { "directory": "./build/site" }'),
      },
      links: { build: "real" },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/directory-absent",
    "scripts deploy",
    "The assets directory is not there, logged out: refused before the login, with the hint to build first.",
    { files: { ...BUILD, ...section(ID, MAIN, DERIVED) }, ...LOGGED_OUT },
  ),
  spawned(
    "deploy-assets/directory-absent-before-creation-needs-force",
    "scripts deploy",
    "A script to create, no `--force`, and an assets directory that is not there: the directory is what is refused, before the refusal that a creation needs `--force`.",
    { files: { ...BUILD, ...section(NAME, MAIN, DERIVED) } },
  ),
  spawned(
    "deploy-assets/typed-absolute-file-in-directory",
    ["scripts", "deploy", "{SANDBOX}/work/public/worker.js"],
    "A file typed as an absolute path, inside the assets directory, logged out: it is placed against the directory as the configuration's own file would be, and refused before the login.",
    {
      files: {
        ...PAGE,
        "public/worker.js": "export default { fetch() {} };\n",
        ...section(ID, MAIN, DERIVED),
      },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/typed-parent-file-in-directory",
    "scripts deploy ../public/worker.js",
    "A file typed with `../` from a directory below the project, inside the assets directory, logged out: refused the same way.",
    {
      files: {
        ...PAGE,
        "public/worker.js": "export default { fetch() {} };\n",
        ...section(ID, MAIN, DERIVED),
      },
      cwd: "src",
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/typed-link-to-file-in-directory",
    "scripts deploy entry.js --force",
    "A typed `entry.js` that is a symbolic link to a file inside the assets directory, logged in, with `--force` and the storage host there to take an upload: the file is held against the directory where it really is, the deploy is refused in the words of a file typed by its own path, and neither host received a request.",
    {
      files: {
        ...PAGE,
        "public/worker.js": "export default { fetch() {} };\n",
        ...section(ID, MAIN, DERIVED),
      },
      links: { "entry.js": "public/worker.js" },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/main-link-to-file-in-directory",
    "scripts deploy --force",
    "`scripts.main` names that link and nothing is typed: refused the same way, and neither host received a request.",
    {
      files: {
        ...PAGE,
        "public/worker.js": "export default { fetch() {} };\n",
        ...section(ID, '"main": "entry.js"', DERIVED),
      },
      links: { "entry.js": "public/worker.js" },
      storage: true,
    },
  ),
  spawned(
    "deploy-assets/typed-file-outside-project",
    "scripts deploy ../worker.js --force --output json",
    "A file typed with `../` that is outside the project: it is compared with nothing, the directory is judged without it, and the deploy goes through.",
    {
      files: {
        "worker.js": "export default { fetch() {} };\n",
        "app/public/index.html": INDEX,
        "app/bunny.jsonc": sectionText(ID, MAIN, BOUND, listed(STRAY)),
      },
      cwd: "app",
      storage: true,
    },
  ),

  // Where storage is reached, and the file's own keys.
  spawned(
    "deploy-assets/storage-refused-api-elsewhere",
    "scripts deploy",
    "The API address is not the default (every scenario's is the fake's, by `BUNNYNET_API_URL`) and `BUNNYNET_STORAGE_URL` is not set, logged out: assets are refused before the login, since storage requests would go to the production hosts.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/storage-url-not-loopback",
    "scripts deploy",
    "`BUNNYNET_STORAGE_URL` set to an address that is not a loopback one, logged out: refused before the login, and the variable's text is not printed.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      env: { BUNNYNET_STORAGE_URL: "https://storage.example" },
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/config-cannot-take-zone",
    "scripts deploy --force",
    "No pull zone is listed, so the deploy would create one and write its id, and a comment after the section's last key leaves no place for it, logged out: refused before the login, and nothing was created.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        "bunny.jsonc": `{\n  "version": "2026-05-11",\n  "scripts": {\n    ${ID},\n    ${MAIN},\n    ${BOUND} // what is served\n  }\n}\n`,
      },
      storage: true,
      ...LOGGED_OUT,
    },
  ),
  spawned(
    "deploy-assets/pull-zones-without-assets-json",
    "scripts deploy --output json",
    "`scripts.pullZones` without `scripts.assets` is accepted and nothing is done with it: the deploy is today's, and its document has none of the assets' keys.",
    {
      files: {
        ...BUILD,
        ...section(
          ID,
          MAIN,
          listed(`{ "id": ${IDS.strayZone}, "name": "stray-zone" }`),
        ),
      },
    },
  ),
  spawned(
    "deploy-assets/pull-zone-singular-refused",
    "scripts deploy",
    "`scripts.pullZone`, singular, is no key of the section: refused as any unknown key.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(ID, MAIN, DERIVED, '"pullZone": "stray-zone"'),
      },
    },
  ),

  // A typed id.
  spawned(
    "deploy-assets/id-typed-binding-set",
    `scripts deploy --id ${BETA} --force`,
    "Another script's id typed, with the storage zone named in the file: the zone is marked for the project's script, so the sync for the typed one is refused, with no write. The sentence names the typed id and says the zone is marked for another script, without saying whose.",
    { files: DEPLOYED_PROJECT, ...arranged(...deployed()) },
  ),
  spawned(
    "deploy-assets/id-typed-binding-derived",
    `scripts deploy --id ${GAMMA} --force`,
    "Another script's id typed, with no storage zone named: a storage zone derived from the typed script's name is created, the listed pull zone is re-pointed to it and its two rules are made to run the typed script (each line says which script the rule ran), and the code goes to the typed script. The project's own storage zone is left as it is.",
    {
      files: {
        ...BUILD,
        ...PAGE,
        ...section(
          ID,
          MAIN,
          DERIVED,
          listed(`{ "id": ${FIRST_PULL_ZONE}, "name": "alpha-standalone" }`),
        ),
      },
      ...arranged(...deployed("sz-222e0734-alpha-standalone")),
    },
  ),

  // Removals that fail.
  spawned(
    "deploy-assets/removal-fails",
    "scripts deploy",
    "The removal of a stored file is answered 500, by fault: everything else is done (the code is published), then an error line with the file's path and the advice to deploy again, exit 1.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX, "old.css": "old\n" }),
        storageFault({
          method: "DELETE",
          path: "/site-assets/old.css",
          status: 500,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/removal-fails-json",
    "scripts deploy --output json",
    "The same under JSON: the result document is printed, with the path in `Assets.NotRemoved`, and the exit code is 1; no error document.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX, "old.css": "old\n" }),
        storageFault({
          method: "DELETE",
          path: "/site-assets/old.css",
          status: 500,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/removals-fail-more-than-twenty-json",
    "scripts deploy --output json",
    "Twenty-two removals fail (by fault): the list on stderr shows twenty paths and then how many more there are, and `Assets.NotRemoved` in the document holds all twenty-two.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX, ...MANY_OLD }),
        storageFault({
          method: "DELETE",
          path: /^\/site-assets\/old\//,
          status: 500,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/removal-already-gone-json",
    "scripts deploy --output json",
    "The removal of a stored file is answered 404, by fault: nothing was there to remove, which leaves the zone without the file as a removal does. `Assets.Removed` counts it, `Assets.NotRemoved` is empty and the exit code is 0. The fault answers in place of the store, so the stored tree still shows the file.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        ...settled({ "index.html": INDEX, "old.css": "old\n" }),
        storageFault({
          method: "DELETE",
          path: "/site-assets/old.css",
          status: 404,
        }),
      ),
    },
  ),

  // A zone that may exist, and one that exists and was not read. All by fault.
  spawned(
    "deploy-assets/storage-zone-may-have-been-created",
    "scripts deploy --force",
    "The storage zone's creation is answered 500, by fault: whether a zone exists is not known, which a warning says with what to do, before the failure. Nothing else was done.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        apiFault({
          method: "POST",
          path: "/storagezone",
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/storage-zone-created-unread",
    "scripts deploy --force",
    "The storage zone is created and its read afterwards is answered 500, by fault: the zone exists, which a warning says before the failure; the next deploy finds it by its name.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        apiFault({
          method: "GET",
          path: /^\/storagezone\/\d+$/,
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/storage-zone-created-answer-names-no-zone",
    "scripts deploy --force",
    "The storage zone's creation is answered 201 with a body that names no zone, by fault: the failure says the zone was created and that the answer did not say which it is.",
    {
      files: SETTLED_PROJECT,
      ...arranged(
        apiFault({
          method: "POST",
          path: "/storagezone",
          status: 201,
          body: {},
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/pull-zone-may-have-been-created",
    "scripts deploy --force",
    "The pull zone's creation is answered 500, by fault: the assets are synced by then; a warning says the zone may exist and where to look, and the file is not written.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(
        apiFault({
          method: "POST",
          path: "/pullzone",
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/pull-zone-created-unread",
    "scripts deploy --force",
    "The pull zone is created and the list read to find its id is answered 500, by fault: the zone exists and the file does not list it, which a warning says with what to do, before the failure.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(
        apiFault({
          method: "GET",
          path: "/pullzone",
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
  spawned(
    "deploy-assets/pull-zone-created-not-listed",
    "scripts deploy --force",
    "The pull zone is created and the list read afterwards shows no zone of that name (an empty list, by fault): the failure says the zone was created and that the list does not show it.",
    {
      files: { ...BUILD, ...PAGE, ...section(ID, MAIN, BOUND) },
      ...arranged(
        apiFault({ method: "GET", path: "/pullzone", status: 200, body: [] }),
      ),
    },
  ),
  spawned(
    "deploy-assets/publish-fails-after-sync",
    "scripts deploy",
    "The publish is answered 500, by fault, after a sync that uploaded a changed page: a warning says the assets are synced and the code uploaded, and the failure's hint is to deploy again.",
    {
      files: {
        ...DEPLOYED_PROJECT,
        "public/index.html": "<h1>site, changed</h1>\n",
      },
      ...arranged(
        ...deployed(),
        apiFault({
          method: "POST",
          path: /\/publish$/,
          status: 500,
          body: INTERNAL_ERROR,
        }),
      ),
    },
  ),
];
