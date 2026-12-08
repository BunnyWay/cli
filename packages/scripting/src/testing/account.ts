import { Option } from "effect";
import { SecretId } from "../environment/domain/env-entry.ts";
import {
  type AttachedHostname,
  attachedTo,
  type DomainName,
  domainNameFrom,
  HostnameId,
  PullZoneId,
  type ZoneHostname,
} from "../pullzone/domain/hostname.ts";
import { type Release, ReleaseUuid } from "../release/domain/release.ts";
import {
  LinkedPullZoneId,
  type MonthlyUsage,
  ReleaseId,
  ScriptId,
  type ScriptOverview,
  VariableId,
} from "../script/domain/script.ts";
import type {
  Bucket,
  StatisticsReport,
} from "../statistics/domain/statistics.ts";
import type { FakeApi } from "./fake-api/handler.ts";
import { IDS } from "./fake-api/seed.ts";
import type { MemoryAccount, MemoryZonesSettings } from "./memory/account.ts";
import type { MemoryPullZones } from "./memory/pull-zone-hostnames.ts";

/** The ids of the seeded scripts, as the model holds them. */
export const SEEDED = {
  alpha: ScriptId.make(IDS.alpha),
  beta: ScriptId.make(IDS.beta),
  gamma: ScriptId.make(IDS.gamma),
  delta: ScriptId.make(IDS.delta),
  missing: ScriptId.make(IDS.missing),
} as const;

const zone = (id: number, name: string) => ({
  id: LinkedPullZoneId.make(id),
  name,
  // As the API reports a script's hostnames: with a scheme. A zone lists its own bare.
  hostname: `https://${name}.b-cdn.test`,
});

/** A script with nothing linked, nothing integrated and never released. */
const bare = (
  lastModified: string,
  monthly: MonthlyUsage,
): Omit<ScriptOverview, "id" | "name" | "kind"> => ({
  lastModified: Option.some(new Date(lastModified)),
  defaultHostname: Option.none(),
  systemHostname: Option.none(),
  currentRelease: Option.none(),
  pullZones: [],
  integration: Option.none(),
  monthly,
});

const bucket = (
  time: string,
  requests: number | null,
  averageCpuTimeMs: number | null,
  totalCpuTimeMs: number | null,
): Bucket => ({
  time,
  requests: Option.fromNullable(requests),
  averageCpuTimeMs: Option.fromNullable(averageCpuTimeMs),
  totalCpuTimeMs: Option.fromNullable(totalCpuTimeMs),
});

const some = Option.some;

/** Alpha's history, newest first. Release 3002 was deleted and is not here. */
const ALPHA_RELEASES: ReadonlyArray<Release> = [
  {
    id: ReleaseId.make(3004),
    uuid: some(ReleaseUuid.make("release-uuid-3004")),
    status: "archived",
    author: some("Dana Draft"),
    authorEmail: some("dana@example.com"),
    note: some("never published"),
    commitSha: some("sha-3004"),
    // Sent without a zone, and with the API's zero date for "never published".
    releasedAt: some(new Date("2026-03-04T04:00:00.000Z")),
    publishedAt: Option.none(),
  },
  {
    id: ReleaseId.make(3003),
    uuid: some(ReleaseUuid.make("release-uuid-3003")),
    status: "live",
    author: some("Lee Live"),
    authorEmail: some("lee@example.com"),
    note: some("current"),
    commitSha: some("sha-3003"),
    releasedAt: some(new Date("2026-03-03T23:30:00.000Z")),
    publishedAt: some(new Date("2026-03-03T23:45:10.500Z")),
  },
  {
    id: ReleaseId.make(3001),
    uuid: Option.none(),
    status: "archived",
    author: Option.none(),
    authorEmail: Option.none(),
    note: Option.none(),
    commitSha: Option.none(),
    releasedAt: some(new Date("2026-03-01T08:00:00.000Z")),
    publishedAt: Option.none(),
  },
];

const ALPHA_BY_DAY: StatisticsReport = {
  totalRequests: 1234567,
  totalCpuTimeMs: 7654,
  averageCpuTimeMs: 1.2345,
  totalMonthlyCost: 9.87,
  buckets: [
    bucket("2026-03-01T00:00:00Z", 100, 1.5, 150),
    bucket("2026-03-02T00:00:00Z", 250, 2.25, 562),
    bucket("2026-03-03T00:00:00Z", 0, null, null),
    bucket("2026-03-04T00:00:00Z", null, null, 7),
  ],
};

const ALPHA_BY_HOUR: StatisticsReport = {
  totalRequests: 4242,
  totalCpuTimeMs: 99,
  averageCpuTimeMs: 0.5,
  totalMonthlyCost: 0.11,
  buckets: [
    bucket("2026-03-03T22:00:00Z", 40, 0.75, 30),
    bucket("2026-03-03T23:00:00Z", 2, 0.25, 1),
  ],
};

/**
 * The account the fake API starts with (`fake-api/seed.ts`), written by
 * hand as the model should read it. A contract compares what an adapter
 * returns with this, so for the HTTP adapter it is the expected result of
 * the mapping, and for the in-memory adapter it is the account itself.
 */
export const seededAccount = (): MemoryAccount => ({
  scripts: [
    {
      id: SEEDED.alpha,
      name: "alpha-standalone",
      kind: "standalone",
      // The fake sends this one without a zone: it is UTC all the same.
      lastModified: Option.some(new Date("2026-03-04T05:06:07.891Z")),
      defaultHostname: Option.some("https://alpha-default.b-cdn.test"),
      systemHostname: Option.some("https://alpha-system.bunny.test"),
      currentRelease: Option.some(ReleaseId.make(3003)),
      pullZones: [zone(IDS.alphaZone, "alpha-zone")],
      integration: Option.some({
        id: 5001,
        repositoryId: Option.some(5201),
        repository: Option.some({
          id: Option.some(5101),
          name: Option.some("example-org/alpha-repo"),
          private: true,
          templateUrl: Option.some(
            "https://github.example/example-org/template",
          ),
        }),
        deploy: Option.some({
          branch: Option.some("release"),
          installCommand: Option.some("pnpm install --frozen-lockfile"),
          buildCommand: Option.some("pnpm run build"),
          entryFile: Option.some("dist/worker.js"),
          createWorkflow: true,
        }),
      }),
      monthly: { requests: 67890, cpuTimeMs: 4321, cost: 12.345 },
      variables: [
        {
          id: VariableId.make(4001),
          name: "GREETING",
          defaultValue: Option.some("hello"),
          required: true,
        },
        {
          id: VariableId.make(4002),
          name: "Mixed_Case",
          defaultValue: Option.some(""),
          required: false,
        },
        {
          id: VariableId.make(4003),
          name: "REGION",
          defaultValue: Option.none(),
          required: false,
        },
      ],
    },
    {
      id: SEEDED.beta,
      name: "beta-middleware",
      kind: "middleware",
      ...bare("2026-01-02T03:04:05.123Z", {
        requests: 12,
        cpuTimeMs: 3,
        cost: 0.5,
      }),
      defaultHostname: Option.some("https://beta-default.b-cdn.test"),
      systemHostname: Option.some("https://beta-system.bunny.test"),
      pullZones: [
        zone(IDS.betaZoneA, "beta-zone-a"),
        zone(IDS.betaZoneB, "beta-zone-b"),
      ],
      variables: [],
    },
    {
      id: SEEDED.gamma,
      name: "gamma-bare",
      kind: "standalone",
      ...bare("2025-12-31T23:59:59.000Z", {
        requests: 0,
        cpuTimeMs: 0,
        cost: 0,
      }),
      variables: [],
    },
    {
      id: SEEDED.delta,
      name: "delta-dns",
      kind: "dns",
      ...bare("2025-11-11T11:11:11.000Z", {
        requests: 1,
        cpuTimeMs: 2,
        cost: 0.01,
      }),
      variables: [],
    },
  ],
  secrets: new Map([
    [SEEDED.alpha, [{ id: SecretId.make(4101), name: "API_TOKEN" }]],
  ]),
  releases: new Map([[SEEDED.alpha, ALPHA_RELEASES]]),
  statistics: new Map([
    [SEEDED.alpha, { byDay: ALPHA_BY_DAY, byHour: ALPHA_BY_HOUR }],
  ]),
});

/** The ids of the seeded pull zones, as the pull-zone context holds them. */
export const SEEDED_ZONES = {
  alpha: PullZoneId.make(IDS.alphaZone),
  betaA: PullZoneId.make(IDS.betaZoneA),
  betaB: PullZoneId.make(IDS.betaZoneB),
  stray: PullZoneId.make(IDS.strayZone),
  missing: PullZoneId.make(2999),
} as const;

const hostname = (
  id: number,
  name: string,
  rest: Partial<Omit<ZoneHostname, "id" | "name">> = {},
): ZoneHostname => ({
  id: HostnameId.make(id),
  name,
  system: false,
  managed: false,
  certified: true,
  certificateStated: true,
  forceSsl: false,
  provision: "managed",
  key: "ecdsa",
  ...rest,
});

const systemHostname = (zone: number, name: string) =>
  hostname(zone + 5000, `${name}.b-cdn.test`, { system: true });

/** The pull zones the fake API starts with, each zone's hostnames in the order the fake stores them. */
export const seededPullZones = (): MemoryPullZones =>
  new Map([
    [
      SEEDED_ZONES.alpha,
      [
        hostname(6003, "shop.example.com", {
          forceSsl: true,
          provision: "dns01",
          key: "rsa",
        }),
        hostname(6002, "plain.example.org", {
          managed: true,
          certified: false,
          provision: "unknown",
        }),
        hostname(6001, "alpha-zone.b-cdn.test", { system: true }),
      ],
    ],
    [
      SEEDED_ZONES.betaA,
      [
        systemHostname(IDS.betaZoneA, "beta-zone-a"),
        hostname(6101, "http01.example.net", { provision: "http01" }),
      ],
    ],
    [
      SEEDED_ZONES.betaB,
      [
        systemHostname(IDS.betaZoneB, "beta-zone-b"),
        hostname(6102, "custom.example.net", {
          forceSsl: true,
          provision: "custom",
          key: "rsa",
        }),
      ],
    ],
    [SEEDED_ZONES.stray, [systemHostname(IDS.strayZone, "stray-zone")]],
  ]);

/** What the fake API's seeded pull zones state beside their hostnames: a name each, no origin type, no storage zone and no rule. */
export const seededZoneSettings = (): MemoryZonesSettings =>
  new Map(
    (
      [
        [SEEDED_ZONES.alpha, "alpha-zone"],
        [SEEDED_ZONES.betaA, "beta-zone-a"],
        [SEEDED_ZONES.betaB, "beta-zone-b"],
        [SEEDED_ZONES.stray, "stray-zone"],
      ] as const
    ).map(([id, name]) => [
      id,
      { name, originType: undefined, storageZoneId: undefined, rules: [] },
    ]),
  );

/** A domain name, for a test that has one in hand. Throws on a name that leaves nothing. */
export const domainNamed = (text: string): DomainName =>
  Option.getOrThrow(domainNameFrom(text));

/** A hostname of a seeded zone as attached, as a use case hands one over after reading the zone. Throws when the seed has no such hostname. */
export const seededAttached = (
  zone: PullZoneId,
  name: string,
): AttachedHostname =>
  Option.getOrThrow(
    attachedTo(zone, seededPullZones().get(zone) ?? [], domainNamed(name)),
  );

/**
 * Names that put the seeded scripts out of order three ways at once: as
 * stored (alpha, Zeta, beta), by name (alpha, beta, Zeta) and by character
 * code (Zeta, alpha, beta) all differ. A contract that states an order
 * runs on an account renamed this way, or it would hold of any adapter.
 */
const OUT_OF_ORDER: ReadonlyMap<ScriptId, string> = new Map([
  [SEEDED.beta, "Zeta-middleware"],
  [SEEDED.gamma, "beta-bare"],
]);

/** The account, with its scripts renamed out of order. */
export const outOfOrder = (account: MemoryAccount): MemoryAccount => ({
  ...account,
  scripts: account.scripts.map((script) => ({
    ...script,
    name: OUT_OF_ORDER.get(script.id) ?? script.name,
  })),
});

/** The same renames, applied to a fake API's state. */
export const renameOutOfOrder = (fake: FakeApi): void => {
  for (const [id, name] of OUT_OF_ORDER) {
    const held = fake.state.scripts.get(id);
    if (held === undefined) throw new Error(`the fake holds no script ${id}`);
    held.script.Name = name;
  }
};
