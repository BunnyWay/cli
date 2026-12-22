/**
 * CDN: pull zones, hostnames, edge rules, purging, traffic statistics and
 * load balancers.
 *
 * Owner: the CDN team (see .github/CODEOWNERS).
 * Spec: specs/core.json (tags Pull Zone, Purge, Statistics, Load Balancer).
 */
import type { Rule } from "@bunny.net/ir";
import type { FieldOverlay, ObjectOverlay, ProductOverlay, SettingsGroup } from "./types.ts";

/** Where a pull zone fetches from: a storage zone, an Edge Script or a URL. One at a time. */
const origins: ReadonlyArray<FieldOverlay> = [
  { key: "originStorage", type: "integer", description: "Serve this storage zone (its id)" },
  { key: "originScript", type: "integer", description: "Serve this Edge Script (its id)" },
  { key: "originUrl", type: "string", description: "Fetch from this URL" },
];

/** No two origins at once. */
const oneOrigin: ReadonlyArray<Rule> = origins.flatMap((first, index) =>
  origins.slice(index + 1).map((second) => ({
    when: [
      { field: first.key, set: true },
      { field: second.key, set: true },
    ],
    message: "A pull zone has one origin: a storage zone, an Edge Script or a URL, not two",
  })),
);

const domains: FieldOverlay = {
  key: "domains",
  type: "list",
  description: "Custom hostnames to add. Hostnames already there are left alone",
};

const pullZone: ObjectOverlay = {
  path: ["pullzones"],
  singular: "pull zone",
  description: "Pull zones (CDN)",
  id: { name: "id", schema: "PullZoneId", choices: { from: "pullzones.list", value: "Id", title: "{Name} ({Id})" } },
  actions: [
    {
      name: "status",
      summary: "Show one pull zone: its address, where it fetches from, and its hostnames",
      target: "one",
      readOnly: true,
      handler: "pullzones.status",
      output: "PullZone",
    },
    // Deploy-only: the generated `pullzones create` and `pullzones update` keep the commands and tools.
    {
      name: "create",
      summary: "Create a pull zone in front of an origin, with custom hostnames",
      target: "none",
      readOnly: false,
      fields: [{ key: "name", type: "string", required: true, description: "Pull zone name" }, ...origins, domains],
      rules: [
        {
          when: origins.map((origin) => ({ field: origin.key, set: false })),
          message: "A pull zone needs an origin: a storage zone, an Edge Script or a URL",
        },
        ...oneOrigin,
      ],
      handler: "pullzones.create",
      output: "PullZone",
    },
    {
      name: "update",
      summary: "Point a pull zone at another origin, or add custom hostnames",
      target: "one",
      readOnly: false,
      fields: [...origins, domains],
      rules: oneOrigin,
      handler: "pullzones.update",
      output: "PullZone",
    },
  ],
  deploy: {
    section: "pullzones",
    order: 2,
    read: "pullzones.status",
    document: "PullZone",
    create: "create",
    update: "update",
    name: "name",
    fields: [
      {
        key: "origin.storage",
        input: "originStorage",
        at: "origin.storageZone",
        oneOf: "origin",
        link: { section: "storage", output: "id" },
      },
      {
        key: "origin.script",
        input: "originScript",
        at: "origin.script",
        oneOf: "origin",
        link: { section: "scripts", output: "id" },
      },
      { key: "origin.url", input: "originUrl", at: "origin.url", oneOf: "origin" },
      // Hostnames are added, never removed.
      { key: "domains", input: "domains", at: "hostnames", merge: "add", late: true },
    ],
    outputs: { id: "id", name: "name", url: "url", hostname: "hostname" },
  },
};

/** Every pull zone settings group changes the zone with `pullzones update` and reads it back with `pullzones get`. */
const onPullZone = { update: "pullzones.update", read: "pullzones.get" } as const;

/**
 * Pull zone settings, grouped as the dashboard groups them, so `pullzones
 * update` needs no flag for each of its 150 fields. Switches are `enable` /
 * `disable` flags, values are `set` flags; anything else goes through
 * `pullzones update --body`.
 */
const pullZoneSettings: Readonly<Record<string, SettingsGroup>> = {
  "pullzones security tokens": {
    ...onPullZone,
    noun: "token authentication",
    options: {
      tokens: { field: "ZoneSecurityEnabled", description: "Only serve signed URLs (token authentication)" },
      "bind-ip": {
        field: "ZoneSecurityIncludeHashRemoteIP",
        description: "Tie signed URLs to the visitor's IP. Breaks for visitors whose IP changes.",
      },
    },
    // IP binding is opt-in: it breaks links for visitors whose IP changes.
    defaults: ["tokens"],
  },
  "pullzones security blocking": {
    ...onPullZone,
    noun: "request blocking",
    options: {
      "root-path": { field: "BlockRootPathAccess", description: "Block requests for the root path (/)" },
      post: { field: "BlockPostRequests", description: "Block POST requests" },
      "no-referrer": { field: "BlockNoneReferrer", description: "Block requests without a Referer header" },
    },
    // Each blocks different visitors, so none goes on unasked.
    defaults: [],
  },
  "pullzones security tls": {
    ...onPullZone,
    noun: "legacy TLS",
    options: {
      "tls-1-0": { field: "EnableTLS1", description: "Accept TLS 1.0" },
      "tls-1-1": { field: "EnableTLS1_1", description: "Accept TLS 1.1" },
    },
    values: { level: { field: "TlsSecurityLevel", description: "The TLS versions and ciphers accepted" } },
  },
  "pullzones caching": {
    ...onPullZone,
    noun: "caching",
    options: {
      "smart-cache": { field: "EnableSmartCache", description: "Decide what to cache from each response's type" },
      "cache-errors": { field: "CacheErrorResponses", description: "Cache the origin's error responses" },
      "stale-while-updating": {
        field: "UseStaleWhileUpdating",
        description: "Serve stale content while it's fetched again",
      },
      "stale-while-offline": {
        field: "UseStaleWhileOffline",
        description: "Serve stale content while the origin is down",
      },
      "background-update": { field: "UseBackgroundUpdate", description: "Refresh expired content in the background" },
      slices: { field: "EnableCacheSlice", description: "Cache large files in slices" },
    },
    defaults: [],
    values: {
      "max-age": {
        field: "CacheControlMaxAgeOverride",
        description: "Seconds the edge caches a file, overriding the origin's Cache-Control",
      },
      "browser-max-age": {
        field: "CacheControlPublicMaxAgeOverride",
        description: "Seconds browsers cache a file, overriding the origin's Cache-Control",
      },
    },
  },
  "pullzones cache-vary": {
    ...onPullZone,
    noun: "cache variations",
    options: {
      "ignore-query-strings": { field: "IgnoreQueryStrings", description: "Cache one copy whatever the query string" },
      "sort-query-strings": { field: "EnableQueryStringOrdering", description: "Sort query parameters before caching" },
      webp: { field: "EnableWebpVary", description: "A copy for browsers that take WebP", state: "EnableWebPVary" },
      avif: { field: "EnableAvifVary", description: "A copy for browsers that take AVIF" },
      mobile: { field: "EnableMobileVary", description: "A copy for mobile devices" },
      country: { field: "EnableCountryCodeVary", description: "A copy per visitor country" },
      region: { field: "EnableCountryStateCodeVary", description: "A copy per visitor country and state" },
      hostname: { field: "EnableHostnameVary", description: "A copy per hostname" },
      cookies: { field: "EnableCookieVary", description: "A copy per value of the cookies named in --cookies" },
    },
    defaults: [],
    values: {
      "query-params": {
        field: "QueryStringVaryParameters",
        description: "Only these query parameters make a new copy (empty: all of them)",
      },
      "cookie-names": { field: "CookieVaryParameters", description: "The cookies a copy varies by" },
      headers: { field: "CacheKeyHeaders", description: "Request headers a copy varies by, comma separated" },
    },
  },
  "pullzones optimizer": {
    ...onPullZone,
    noun: "Bunny Optimizer",
    options: {
      optimizer: { field: "OptimizerEnabled", description: "Bunny Optimizer itself" },
      images: {
        field: "OptimizerAutomaticOptimizationEnabled",
        description: "Compress and resize images automatically",
      },
      webp: { field: "OptimizerEnableWebP", description: "Convert images to WebP for browsers that take it" },
      "minify-css": { field: "OptimizerMinifyCSS", description: "Minify CSS" },
      "minify-js": { field: "OptimizerMinifyJavaScript", description: "Minify JavaScript" },
      transform: {
        field: "OptimizerEnableManipulationEngine",
        description: "Resize, crop and convert images from query parameters (?width=300)",
      },
    },
    defaults: ["optimizer"],
    values: {
      quality: { field: "OptimizerImageQuality", description: "Image quality on desktop, 1 to 100" },
      "mobile-quality": { field: "OptimizerMobileImageQuality", description: "Image quality on mobile, 1 to 100" },
      "max-width": { field: "OptimizerDesktopMaxWidth", description: "Widest image on desktop, in pixels" },
      "mobile-max-width": { field: "OptimizerMobileMaxWidth", description: "Widest image on mobile, in pixels" },
    },
  },
  "pullzones origin": {
    ...onPullZone,
    noun: "origin requests",
    options: {
      "follow-redirects": { field: "FollowRedirects", description: "Follow the origin's redirects" },
      "verify-ssl": { field: "VerifyOriginSSL", description: "Check the origin's certificate" },
      "forward-host": { field: "AddHostHeader", description: "Send the visitor's Host header to the origin" },
      "retry-5xx": { field: "OriginRetry5XXResponses", description: "Retry when the origin answers 5xx" },
      "retry-connect-timeout": {
        field: "OriginRetryConnectionTimeout",
        description: "Retry when connecting to the origin times out",
      },
      "retry-response-timeout": {
        field: "OriginRetryResponseTimeout",
        description: "Retry when the origin is slow to answer",
      },
      "safe-hop": { field: "EnableSafeHop", description: "SafeHop: retry through another route" },
    },
    defaults: [],
    values: {
      "host-header": { field: "OriginHostHeader", description: "The Host header sent to the origin" },
      "connect-timeout": { field: "OriginConnectTimeout", description: "Seconds to wait to connect to the origin" },
      "response-timeout": { field: "OriginResponseTimeout", description: "Seconds to wait for the origin to answer" },
      retries: { field: "OriginRetries", description: "How many times to retry the origin" },
      "retry-delay": { field: "OriginRetryDelay", description: "Seconds to wait before retrying" },
    },
  },
  "pullzones origin-shield": {
    ...onPullZone,
    noun: "origin shield",
    options: {
      shield: { field: "EnableOriginShield", description: "Fetch from the origin through one shielding PoP" },
      "concurrency-limit": {
        field: "OriginShieldEnableConcurrencyLimit",
        description: "Queue origin requests beyond a limit",
      },
    },
    defaults: ["shield"],
    values: {
      zone: { field: "OriginShieldZoneCode", description: "The zone code of the PoP that shields the origin" },
      "max-concurrent": {
        field: "OriginShieldMaxConcurrentRequests",
        description: "Origin requests at once, with the concurrency limit on",
      },
      "max-queued": { field: "OriginShieldMaxQueuedRequests", description: "Requests queued beyond that" },
      "queue-wait": { field: "OriginShieldQueueMaxWaitTime", description: "Longest a queued request waits" },
    },
  },
  "pullzones request-coalescing": {
    ...onPullZone,
    noun: "request coalescing",
    options: {
      coalescing: {
        field: "EnableRequestCoalescing",
        description: "Send one origin request for many visitors asking for the same file",
      },
    },
    // `wait`, not `timeout`: every command takes `--timeout` for its requests.
    values: { wait: { field: "RequestCoalescingTimeout", description: "How long coalesced requests wait" } },
  },
  "pullzones perma-cache": {
    ...onPullZone,
    noun: "Perma-Cache",
    values: {
      "storage-zone": { field: "PermaCacheStorageZoneId", description: "The storage zone that holds the Perma-Cache" },
      mode: { field: "PermaCacheType", description: "How the Perma-Cache is filled" },
    },
  },
  "pullzones limits": {
    ...onPullZone,
    noun: "rate and bandwidth limits",
    values: {
      requests: { field: "RequestLimit", description: "Requests per second the pull zone takes" },
      "ip-requests": {
        field: "LimitRatePerSecond",
        description: "Requests per second from one IP before it's blocked",
      },
      burst: { field: "BurstSize", description: "Requests above that one IP may burst before it's blocked" },
      "ip-connections": { field: "ConnectionLimitPerIPCount", description: "Connections at once from one IP" },
      "rate-after": {
        field: "LimitRateAfter",
        description: "Traffic a visitor transfers before their speed is limited",
      },
      bandwidth: { field: "MonthlyBandwidthLimit", description: "Bytes the pull zone may serve a month" },
    },
  },
  "pullzones ddos": {
    ...onPullZone,
    noun: "DDoS protection",
    options: { protection: { field: "ShieldDDosProtectionEnabled", description: "DDoS protection" } },
    values: { mode: { field: "ShieldDDosProtectionType", description: "Only detect attacks, or block them" } },
  },
  "pullzones cors": {
    ...onPullZone,
    noun: "CORS headers",
    options: {
      cors: { field: "EnableAccessControlOriginHeader", description: "Add Access-Control-Allow-Origin to responses" },
    },
    values: {
      extensions: {
        field: "AccessControlOriginHeaderExtensions",
        description: "File extensions that get the header (js, css, woff2)",
      },
    },
  },
  "pullzones logging": {
    ...onPullZone,
    noun: "logging",
    options: {
      logging: { field: "EnableLogging", description: "Keep access logs" },
      anonymize: { field: "LoggingIPAnonymizationEnabled", description: "Anonymize visitor IPs in the logs" },
      "save-to-storage": { field: "LoggingSaveToStorage", description: "Also save the logs to a storage zone" },
    },
    defaults: ["logging"],
    values: {
      anonymization: { field: "LogAnonymizationType", description: "Drop an IP's last digit, or the whole IP" },
      format: { field: "LogFormat", description: "Log lines as plain text or JSON" },
      "storage-zone": { field: "LoggingStorageZoneId", description: "The storage zone logs are saved to" },
    },
  },
  "pullzones websockets": {
    ...onPullZone,
    noun: "WebSockets",
    options: { websockets: { field: "EnableWebSockets", description: "Pass WebSocket connections to the origin" } },
    values: { "max-connections": { field: "MaxWebSocketConnections", description: "WebSocket connections at once" } },
  },
  "pullzones regions": {
    ...onPullZone,
    noun: "serving regions",
    options: {
      us: { field: "EnableGeoZoneUS", description: "North America" },
      eu: { field: "EnableGeoZoneEU", description: "Europe" },
      asia: { field: "EnableGeoZoneASIA", description: "Asia and Oceania" },
      sa: { field: "EnableGeoZoneSA", description: "South America" },
      af: { field: "EnableGeoZoneAF", description: "Middle East and Africa" },
    },
    // Turning regions on or off changes cost and reach, so each is named.
    defaults: [],
  },
};

/** What `pullzones create` and `update` take as flags: where the zone fetches from, and its tier. */
const ORIGIN_FIELDS = [
  "OriginUrl",
  "OriginType",
  "StorageZoneId",
  "EdgeScriptId",
  "EdgeScriptExecutionPhase",
  "MiddlewareScriptId",
  "LoadBalancerId",
  "Type",
];

export const overlay: ProductOverlay = {
  dashboard: { PullZoneId: "/cdn/{id}" },

  groups: {
    "Pull Zone": {
      name: "pullzones",
      description: "Manage pull zones (CDN)",
      docs: "https://bunny.net/docs/cdn",
      dashboard: "/cdn",
    },
    "Load Balancer": {
      name: "load-balancers",
      description: "Manage load balancer profiles, origin groups and origins",
    },
    Statistics: { name: "statistics", description: "Read traffic statistics" },
    Purge: { name: "purge", description: "Purge cached URLs" },
  },

  commands: {
    PullZonePublic_IndexAll: "pullzones list",
    PullZonePublic_Index: "pullzones get",
    PullZonePublic_Add: "pullzones create",
    PullZonePublic_UpdatePullZone: "pullzones update",
    PullZonePublic_Delete: "pullzones delete",
    PullZonePublic_Count: "pullzones count",
    PullZonePublic_PurgeCachePostByTag: "pullzones purge",
    PullZonePublic_AddHostname: "pullzones hostnames add",
    PullZonePublic_RemoveHostname: "pullzones hostnames remove",
    PullZonePublic_SetForceSSL: "pullzones hostnames force-ssl",
    PullZonePublic_AddEdgeRule: "pullzones edge-rules upsert",
    PullZonePublic_DeleteEdgeRule: "pullzones edge-rules delete",
    PullZonePublic_SetEdgeRuleEnabled: "pullzones edge-rules enable",
    PullZonePublic_CheckAvailability: "pullzones check-availability",
    PullZonePublic_UpdatePrivateKeyType: "pullzones hostnames key-type",
    ResetSecurityKeyEndpoint_ResetSecurityKey: "pullzones reset-token-key",
    PullZonePublic_AddAllowedReferrer: "pullzones allowed-referrers add",
    PullZonePublic_RemoveAllowedReferrer: "pullzones allowed-referrers remove",
    PullZonePublic_AddBlockedReferrer: "pullzones blocked-referrers add",
    PullZonePublic_RemoveBlockedReferrer: "pullzones blocked-referrers remove",
    PullZonePublic_AddBlockedIp: "pullzones blocked-ips add",
    PullZonePublic_RemoveBlockedIp: "pullzones blocked-ips remove",
    PullZonePublic_AddCertificate: "pullzones certificates add",
    PullZonePublic_RemoveCertificate: "pullzones certificates remove",
    PullZonePublic_LoadFreeCertificate: "pullzones certificates issue-free",
    PullZonePublic_RequestExternalDnsCertificate: "pullzones certificates request-dns",
    PullZonePublic_CompleteExternalDnsCertificate: "pullzones certificates complete-dns",
    PullZonePublic_RequestExternalHttpCertificate: "pullzones certificates request-http",
    PullZonePublic_CompleteExternalHttpCertificate: "pullzones certificates complete-http",
    GetPullZoneTagsEndpoint_GetTags: "pullzones tags list",
    AddPullZoneTagsEndpoint_AddTags: "pullzones tags add",
    RemovePullZoneTagsEndpoint_RemoveTags: "pullzones tags remove",
    ListPullZoneTagsEndpoint_ListTags: "pullzones tags list-all",

    LoadBalancerProfileEndpoint_GetLoadBalancers: "load-balancers list",
    LoadBalancerProfileEndpoint_GetLoadBalancer: "load-balancers get",
    LoadBalancerProfileEndpoint_CreateLoadBalancerProfile: "load-balancers create",
    LoadBalancerProfileEndpoint_UpdateLoadBalancerProfile: "load-balancers update",
    LoadBalancerProfileEndpoint_DeleteLoadBalancerProfile: "load-balancers delete",
    LoadBalancerStatisticsEndpoint_GetAttachedPullZones: "load-balancers pullzones",
    LoadBalancerStatisticsEndpoint_GetLoadBalancerStatistics: "load-balancers stats",
    LoadBalancerStatisticsEndpoint_GetLoadBalancerAccountStatistics: "load-balancers account-stats",
    LoadBalancerUsageEndpoint_GetLoadBalancerUsage: "load-balancers usage",
    LoadBalancerOriginGroupEndpoint_AddOriginGroup: "load-balancers origin-groups add",
    LoadBalancerOriginGroupEndpoint_UpdateOriginGroup: "load-balancers origin-groups update",
    LoadBalancerOriginGroupEndpoint_DeleteOriginGroup: "load-balancers origin-groups delete",
    LoadBalancerOriginEndpoint_AddOrigin: "load-balancers origins add",
    LoadBalancerOriginEndpoint_UpdateOrigin: "load-balancers origins update",
    LoadBalancerOriginEndpoint_DeleteOrigin: "load-balancers origins delete",

    PurgePublic_IndexPost: "purge url",
    StatisticsPublic_GetStatistics: "statistics get",
    GetOptimizerStatisticsEndpoint_GetOptimizerStatistics: "statistics optimizer",
    GetOriginShieldConcurrencyStatisticsEndpoint_GetOriginShieldConcurrencyStatistics: "statistics origin-shield-queue",
    GetSafeHopStatisticsEndpoint_GetSafeHopStatistics: "statistics safe-hop",
  },

  views: {
    PullZoneModel: [
      "Id",
      "Name",
      "Type",
      "Enabled",
      "OriginType",
      "OriginUrl",
      "StorageZoneId",
      "EdgeScriptId",
      "Hostnames.Value",
      "Hostnames.HasCertificate",
      "Hostnames.ForceSSL",
      "MonthlyBandwidthUsed",
    ],
  },

  // Where the zone fetches from and its tier. The rest is in the settings groups below, or `--body`.
  bodyFields: { "pullzones.create": ORIGIN_FIELDS, "pullzones.update": [...ORIGIN_FIELDS, "EnableAutoSSL"] },

  agentTools: {
    "pullzones.list": "List pull zones (CDN) with their origin and hostnames.",
    "pullzones.get": "Get one pull zone by id.",
    "pullzones.purge": "Purge the whole cache of a pull zone, or only one cache tag.",
    "purge.url": "Purge one URL from the CDN cache. A trailing * purges everything below a path.",
  },

  // GET /pullzone/loadFreeCertificate requests a certificate: a write, so a dry run never sends it.
  changingReads: ["pullzones.certificates.issue-free"],

  destructive: [
    // Everything cached, or everything under one tag, is fetched from the origin again.
    "pullzones.purge",
    // Old tokens stop working.
    "pullzones.reset-token-key",
    // Visitors or hosts that were let in (or kept out) no longer are.
    "pullzones.allowed-referrers.remove",
    "pullzones.blocked-ips.remove",
    "pullzones.blocked-referrers.remove",
  ],

  // POSTs that set state rather than add to it, so a retry after a lost answer changes nothing more.
  idempotent: ["pullzones.update", "pullzones.purge", "purge.url"],

  secretFields: [
    "AWSSigningKey",
    "AWSSigningSecret",
    "Certificate",
    "CertificateKey",
    "ZoneSecurityKey",
    "LogForwardingToken",
  ],

  undeclaredBodies: [
    // POST /pullzone documents its 201 without content; the API returns the new zone.
    "pullzones.create",
  ],

  // `bunny pullzones get my-zone`.
  idLookups: { PullZoneId: { from: "pullzones.list", name: "Name" } },

  prompts: {
    "pullzones.create": {
      ask: [
        { field: "Name", message: "Pull zone name" },
        { field: "OriginUrl", message: "Origin URL" },
      ],
    },
  },

  settings: pullZoneSettings,

  sections: { "pullzones security": "Token authentication, request blocking and legacy TLS for a pull zone" },

  objects: [pullZone],
};
