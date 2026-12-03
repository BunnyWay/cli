/**
 * The account the fake API starts with.
 *
 * Every field carries a distinct, non-default value so that a document which
 * swaps two fields cannot pass. Hostnames use reserved test domains only.
 *
 * The seeded scripts hold more than the API was seen to send: a Git
 * integration, a variable with no default value, and dates in several forms
 * (with a zone, with a fraction, the zero date, none at all), where the
 * recorded API sends dates with no zone and no fraction on every read. They
 * are there so that whoever reads an answer is tried on each form. The
 * conformance replay therefore runs on an account with no seeded script: what
 * it compares is what the handler writes.
 */

export interface WireVariable {
  Id: number;
  Name: string;
  Required: boolean;
  DefaultValue: string | null;
}

export interface FakeSecret {
  Id: number;
  Name: string;
  LastModified: string;
  /** Stored so a contract can prove a write arrived; never sent back. */
  value: string;
}

export interface WireRelease {
  Id: number;
  Deleted: boolean;
  Code: string | null;
  Uuid: string | null;
  Note: string | null;
  Author: string | null;
  AuthorEmail: string | null;
  CommitSha: string | null;
  Status: 0 | 1;
  DateReleased: string;
  DatePublished: string | null;
}

export interface WireLinkedPullZone {
  Id: number;
  PullZoneName: string;
  DefaultHostname: string;
}

export interface WireScript {
  Id: number;
  Name: string;
  LastModified: string;
  ScriptType: 0 | 1 | 2;
  CurrentReleaseId: number;
  EdgeScriptVariables: WireVariable[];
  Deleted: boolean;
  LinkedPullZones: WireLinkedPullZone[];
  Integration: {
    IntegrationId: number;
    RepositorySettings: {
      Id: number | null;
      Name: string | null;
      Private: boolean;
      TemplateUrl: string | null;
    } | null;
    DeployConfiguration: {
      Branch: string | null;
      InstallCommand: string | null;
      BuildCommand: string | null;
      EntryFile: string | null;
      CreateWorkflow: boolean;
    } | null;
  } | null;
  DefaultHostname: string | null;
  SystemHostname: string | null;
  DeploymentKey: string | null;
  RepositoryId: number | null;
  IntegrationId: number | null;
  MonthlyCost: number;
  MonthlyRequestCount: number;
  MonthlyCpuTime: number;
}

export interface WireStatistics {
  TotalRequestsServed: number;
  TotalCpuUsed: number;
  TotalMonthlyCost: number;
  AverageCpuTimePerExecution: number;
  RequestsServedChart: Record<string, number>;
  AverageCpuTimeChart: Record<string, number>;
  TotalCpuTimeChart: Record<string, number>;
}

export interface FakeScript {
  script: WireScript;
  secrets: FakeSecret[];
  releases: WireRelease[];
  /** The script's code as last uploaded. Publishing makes a release of it. */
  code: string;
  /** Absent for a script with no traffic: the API then sends a zero for each step of the window. */
  statistics?: { daily: WireStatistics; hourly: WireStatistics };
}

export interface WireHostname {
  Id: number;
  Value: string;
  ForceSSL: boolean;
  IsSystemHostname: boolean;
  IsManagedHostname: boolean;
  HasCertificate: boolean;
  Certificate: string | null;
  CertificateKey: string | null;
  CertificateKeyType: 0 | 1;
  CertificateProvisionType: 0 | 1 | 2 | 3 | 4;
}

export interface FakePullZone {
  Id: number;
  Name: string;
  OriginUrl: string;
  Enabled: boolean;
  Hostnames: WireHostname[];
}

export interface FakeDnsZone {
  Id: number;
  Domain: string;
}

/** Served only for the snapshots of commands outside `bunny scripts` that share the hostnames code. */
export interface FakeStorageZone {
  Id: number;
  Name: string;
  Region: string;
  Password: string;
  PullZones: Array<{ Id: number; Name: string }>;
}

export interface FakeState {
  scripts: Map<number, FakeScript>;
  storageZones: FakeStorageZone[];
  pullZones: Map<number, FakePullZone>;
  dnsZones: FakeDnsZone[];
  /** Hostnames for which certificate issuance is refused (DNS not pointing). */
  certificateRefused: Set<string>;
  /** Hostnames for which issuance answers 200 and no certificate lands. */
  certificateSilent: Set<string>;
  /**
   * The release listing is cut into pages, as the OpenAPI spec describes.
   * Off by default: the recorded API returns the whole history in one answer
   * and never says there is more. A test turns it on to hold the paging the
   * release adapter still does.
   */
  pagedReleases: boolean;
  nextId: number;
}

/** Canaries: a count of these in any snapshot must be 0. */
export const CANARY = {
  deploymentKey: "CANARY-deployment-key-do-not-print",
  certificate: "CANARY-certificate-do-not-print",
  certificateKey: "CANARY-certificate-key-do-not-print",
  releaseCode: "CANARY-release-code-do-not-print",
  zonePassword: "CANARY-zone-password-do-not-print",
} as const;

/**
 * An answer with no bucket at all. The API was not seen to send one: for a
 * script with no traffic it sends zeroes (a script seeded without statistics
 * gets those). Gamma holds it so that the reading of an empty chart is tried.
 */
const NO_BUCKETS: WireStatistics = {
  TotalRequestsServed: 0,
  TotalCpuUsed: 0,
  TotalMonthlyCost: 0,
  AverageCpuTimePerExecution: 0,
  RequestsServedChart: {},
  AverageCpuTimeChart: {},
  TotalCpuTimeChart: {},
};

/** The code a script holds before anything is uploaded to it. */
export const DEFAULT_CODE =
  'export default { fetch: () => new Response("fake default code") };';

export const IDS = {
  /** Standalone, one pull zone, variables, a secret, releases, an integration. */
  alpha: 1001,
  /** Middleware, two pull zones. */
  beta: 1002,
  /** Standalone, nothing linked, nothing set, never released. */
  gamma: 1003,
  /** A DNS script: outside `scripts list`, readable by `scripts show`. */
  delta: 1004,
  missing: 1999,
  alphaZone: 2001,
  betaZoneA: 2002,
  betaZoneB: 2003,
  /** A pull zone no script links to; the storage zone's pull zone. */
  strayZone: 2004,
  storageZone: 7001,
} as const;

export function seedState(): FakeState {
  const scripts = new Map<number, FakeScript>();
  const pullZones = new Map<number, FakePullZone>();

  scripts.set(IDS.alpha, {
    script: {
      Id: IDS.alpha,
      Name: "alpha-standalone",
      // No zone on purpose: a UTC rendering of it depends on the machine.
      LastModified: "2026-03-04T05:06:07.891",
      ScriptType: 1,
      CurrentReleaseId: 3003,
      EdgeScriptVariables: [
        { Id: 4001, Name: "GREETING", Required: true, DefaultValue: "hello" },
        // Stored spelling is kept: the API is not known to uppercase.
        { Id: 4002, Name: "Mixed_Case", Required: false, DefaultValue: "" },
        { Id: 4003, Name: "REGION", Required: false, DefaultValue: null },
      ],
      Deleted: false,
      LinkedPullZones: [
        {
          Id: IDS.alphaZone,
          PullZoneName: "alpha-zone",
          DefaultHostname: "alpha-zone.b-cdn.test",
        },
      ],
      Integration: {
        IntegrationId: 5001,
        RepositorySettings: {
          Id: 5101,
          Name: "example-org/alpha-repo",
          Private: true,
          TemplateUrl: "https://github.example/example-org/template",
        },
        DeployConfiguration: {
          Branch: "release",
          InstallCommand: "pnpm install --frozen-lockfile",
          BuildCommand: "pnpm run build",
          EntryFile: "dist/worker.js",
          CreateWorkflow: true,
        },
      },
      DefaultHostname: "alpha-default.b-cdn.test",
      SystemHostname: "alpha-system.bunny.test",
      DeploymentKey: CANARY.deploymentKey,
      RepositoryId: 5201,
      IntegrationId: 5001,
      MonthlyCost: 12.345,
      MonthlyRequestCount: 67890,
      MonthlyCpuTime: 4321,
    },
    secrets: [
      {
        Id: 4101,
        Name: "API_TOKEN",
        LastModified: "2026-02-03T04:05:06Z",
        value: "seeded-secret-value",
      },
    ],
    releases: [
      {
        Id: 3004,
        Deleted: false,
        Code: CANARY.releaseCode,
        Uuid: "release-uuid-3004",
        Note: "never published",
        Author: "Dana Draft",
        AuthorEmail: "dana@example.com",
        CommitSha: "sha-3004",
        Status: 0,
        DateReleased: "2026-03-04T04:00:00",
        // The API's zero date: this release was never published.
        DatePublished: "0001-01-01T00:00:00",
      },
      {
        Id: 3003,
        Deleted: false,
        Code: CANARY.releaseCode,
        Uuid: "release-uuid-3003",
        Note: "current",
        Author: "Lee Live",
        AuthorEmail: "lee@example.com",
        CommitSha: "sha-3003",
        Status: 1,
        DateReleased: "2026-03-03T23:30:00",
        DatePublished: "2026-03-03T23:45:10.5",
      },
      {
        Id: 3002,
        Deleted: true,
        Code: CANARY.releaseCode,
        Uuid: "release-uuid-3002",
        Note: "deleted",
        Author: "Del Eted",
        AuthorEmail: "del@example.com",
        CommitSha: "sha-3002",
        Status: 0,
        DateReleased: "2026-03-02T10:00:00",
        DatePublished: "2026-03-02T10:05:00",
      },
      {
        Id: 3001,
        Deleted: false,
        Code: CANARY.releaseCode,
        // No UUID: this release cannot be published.
        Uuid: null,
        Note: null,
        Author: null,
        AuthorEmail: null,
        CommitSha: null,
        Status: 0,
        DateReleased: "2026-03-01T08:00:00Z",
        DatePublished: null,
      },
    ],
    code: CANARY.releaseCode,
    statistics: {
      daily: {
        TotalRequestsServed: 1234567,
        TotalCpuUsed: 7654,
        TotalMonthlyCost: 9.87,
        AverageCpuTimePerExecution: 1.2345,
        // Not in order of time, in any of the three charts: whoever merges them has to sort.
        RequestsServedChart: {
          "2026-03-03T00:00:00Z": 0,
          "2026-03-01T00:00:00Z": 100,
          "2026-03-02T00:00:00Z": 250,
        },
        // One key fewer than the requests chart, one key more: merged buckets must carry nulls.
        AverageCpuTimeChart: {
          "2026-03-01T00:00:00Z": 1.5,
          "2026-03-02T00:00:00Z": 2.25,
        },
        TotalCpuTimeChart: {
          "2026-03-01T00:00:00Z": 150,
          "2026-03-02T00:00:00Z": 562,
          "2026-03-04T00:00:00Z": 7,
        },
      },
      hourly: {
        TotalRequestsServed: 4242,
        TotalCpuUsed: 99,
        TotalMonthlyCost: 0.11,
        AverageCpuTimePerExecution: 0.5,
        RequestsServedChart: {
          "2026-03-03T22:00:00Z": 40,
          "2026-03-03T23:00:00Z": 2,
        },
        AverageCpuTimeChart: {
          "2026-03-03T22:00:00Z": 0.75,
          "2026-03-03T23:00:00Z": 0.25,
        },
        TotalCpuTimeChart: {
          "2026-03-03T22:00:00Z": 30,
          "2026-03-03T23:00:00Z": 1,
        },
      },
    },
  });

  scripts.set(IDS.beta, {
    script: {
      Id: IDS.beta,
      Name: "beta-middleware",
      // Seven fractional digits: more than an instant prints.
      LastModified: "2026-01-02T03:04:05.1234567Z",
      ScriptType: 2,
      // What the API sends for a script that was never released (recorded on staging, 2026-11-18).
      CurrentReleaseId: -1,
      EdgeScriptVariables: [],
      Deleted: false,
      LinkedPullZones: [
        {
          Id: IDS.betaZoneA,
          PullZoneName: "beta-zone-a",
          DefaultHostname: "beta-zone-a.b-cdn.test",
        },
        {
          Id: IDS.betaZoneB,
          PullZoneName: "beta-zone-b",
          DefaultHostname: "beta-zone-b.b-cdn.test",
        },
      ],
      Integration: null,
      DefaultHostname: "beta-default.b-cdn.test",
      SystemHostname: "beta-system.bunny.test",
      DeploymentKey: CANARY.deploymentKey,
      RepositoryId: null,
      IntegrationId: null,
      MonthlyCost: 0.5,
      MonthlyRequestCount: 12,
      MonthlyCpuTime: 3,
    },
    secrets: [],
    releases: [],
    code: DEFAULT_CODE,
  });

  scripts.set(IDS.gamma, {
    script: {
      Id: IDS.gamma,
      Name: "gamma-bare",
      LastModified: "2025-12-31T23:59:59Z",
      ScriptType: 1,
      // What the API sends for a script that was never released (recorded on staging, 2026-11-18).
      CurrentReleaseId: -1,
      EdgeScriptVariables: [],
      Deleted: false,
      LinkedPullZones: [],
      Integration: null,
      DefaultHostname: null,
      SystemHostname: null,
      DeploymentKey: CANARY.deploymentKey,
      RepositoryId: null,
      IntegrationId: null,
      MonthlyCost: 0,
      MonthlyRequestCount: 0,
      MonthlyCpuTime: 0,
    },
    secrets: [],
    releases: [],
    code: DEFAULT_CODE,
    statistics: {
      daily: structuredClone(NO_BUCKETS),
      hourly: structuredClone(NO_BUCKETS),
    },
  });

  scripts.set(IDS.delta, {
    script: {
      Id: IDS.delta,
      Name: "delta-dns",
      LastModified: "2025-11-11T11:11:11Z",
      ScriptType: 0,
      // What the API sends for a script that was never released (recorded on staging, 2026-11-18).
      CurrentReleaseId: -1,
      EdgeScriptVariables: [],
      Deleted: false,
      LinkedPullZones: [],
      Integration: null,
      DefaultHostname: null,
      SystemHostname: null,
      DeploymentKey: CANARY.deploymentKey,
      RepositoryId: null,
      IntegrationId: null,
      MonthlyCost: 0.01,
      MonthlyRequestCount: 1,
      MonthlyCpuTime: 2,
    },
    secrets: [],
    releases: [],
    code: DEFAULT_CODE,
  });

  pullZones.set(IDS.alphaZone, {
    Id: IDS.alphaZone,
    Name: "alpha-zone",
    OriginUrl: "https://origin.example.net",
    Enabled: true,
    Hostnames: [
      {
        Id: 6003,
        Value: "shop.example.com",
        ForceSSL: true,
        IsSystemHostname: false,
        IsManagedHostname: false,
        HasCertificate: true,
        Certificate: CANARY.certificate,
        CertificateKey: CANARY.certificateKey,
        CertificateKeyType: 1,
        CertificateProvisionType: 2,
      },
      {
        Id: 6002,
        Value: "plain.example.org",
        ForceSSL: false,
        IsSystemHostname: false,
        IsManagedHostname: true,
        HasCertificate: false,
        Certificate: null,
        CertificateKey: null,
        CertificateKeyType: 0,
        CertificateProvisionType: 0,
      },
      {
        Id: 6001,
        Value: "alpha-zone.b-cdn.test",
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

  // The two certificate types the alpha zone does not carry.
  const extra: Record<number, WireHostname> = {
    [IDS.betaZoneA]: {
      Id: 6101,
      Value: "http01.example.net",
      ForceSSL: false,
      IsSystemHostname: false,
      IsManagedHostname: false,
      HasCertificate: true,
      Certificate: null,
      CertificateKey: null,
      CertificateKeyType: 0,
      CertificateProvisionType: 1,
    },
    [IDS.betaZoneB]: {
      Id: 6102,
      Value: "custom.example.net",
      ForceSSL: true,
      IsSystemHostname: false,
      IsManagedHostname: false,
      HasCertificate: true,
      Certificate: CANARY.certificate,
      CertificateKey: CANARY.certificateKey,
      CertificateKeyType: 1,
      CertificateProvisionType: 3,
    },
  };

  for (const [id, name] of [
    [IDS.betaZoneA, "beta-zone-a"],
    [IDS.betaZoneB, "beta-zone-b"],
    [IDS.strayZone, "stray-zone"],
  ] as const) {
    pullZones.set(id, {
      Id: id,
      Name: name,
      OriginUrl: `https://${name}.origin.example.net`,
      Enabled: true,
      Hostnames: [
        {
          Id: id + 5000,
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
        ...(extra[id] ? [extra[id]] : []),
      ],
    });
  }

  return {
    scripts,
    storageZones: [
      {
        Id: IDS.storageZone,
        Name: "assets",
        Region: "DE",
        Password: CANARY.zonePassword,
        PullZones: [{ Id: IDS.strayZone, Name: "stray-zone" }],
      },
    ],
    pullZones,
    dnsZones: [],
    certificateRefused: new Set(["plain.example.org"]),
    certificateSilent: new Set(),
    pagedReleases: false,
    nextId: 9001,
  };
}
