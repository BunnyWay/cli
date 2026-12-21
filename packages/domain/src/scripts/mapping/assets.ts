/**
 * What an Edge Script's assets leave on the account, as the released CLI
 * (BunnyWay/cli) leaves it, byte for byte, so either CLI can deploy a
 * project the other set up:
 *
 * - `.bunny/assets.json` in the storage zone says which script it holds
 *   files for. A zone that names another script, or a marker that can't be
 *   read, is never synced into.
 * - The storage API's checksums: upper-case hex SHA-256, or none.
 * - The pull zone serves the storage zone (origin type 2), and two edge
 *   rules run the script: for a 404 from storage, and for every POST. They
 *   are found again by their shape, not their description, which is empty.
 *
 * The API sends enums as numbers; a dry run's stand-in or a fake may echo a
 * name, so both are read.
 */

// The marker ------------------------------------------------------------------

export const MARKER_PATH = ".bunny/assets.json";

/** The longest marker read: anything longer isn't one. */
export const MARKER_LIMIT = 4096;

/** The marker's bytes, exactly as the released CLI writes them. */
export const markerBytes = (scriptId: number) => new TextEncoder().encode(`{"version":1,"script":${scriptId}}\n`);

/** What a zone's marker says about it, for this script. */
export type Standing =
  | { readonly kind: "unmarked" }
  | { readonly kind: "ours" }
  | { readonly kind: "another"; readonly script: number }
  | { readonly kind: "unreadable" };

/** Read a marker: `{"version":1,"script":<id>}` and nothing else, or it's unreadable. */
export const standingOf = (bytes: Uint8Array | undefined, scriptId: number): Standing => {
  if (bytes === undefined) return { kind: "unmarked" };
  if (bytes.length > MARKER_LIMIT) return { kind: "unreadable" };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { kind: "unreadable" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { kind: "unreadable" };
  const record = raw as Readonly<Record<string, unknown>>;
  const script = record.script;
  if (
    Object.keys(record).length !== 2 ||
    record.version !== 1 ||
    typeof script !== "number" ||
    !Number.isSafeInteger(script) ||
    script <= 0
  ) {
    return { kind: "unreadable" };
  }
  return script === scriptId ? { kind: "ours" } : { kind: "another", script };
};

/** A stored checksum as the sync compares it: 64 hex digits, upper case, or none. */
export const checksumOf = (value: string | null | undefined) =>
  typeof value === "string" && /^[0-9a-f]{64}$/i.test(value) ? value.toUpperCase() : undefined;

// The pull zone ----------------------------------------------------------------

/** A value the API sends as a number and a stand-in or fake may echo by name. */
const is = (value: unknown, number: number, name: string) => value === number || value === name;

export const STORAGE_ORIGIN = { value: 2, name: "StorageZone" } as const;

/** Whether a pull zone already serves this storage zone. */
export const servesZone = (zone: { readonly OriginType?: unknown; readonly StorageZoneId?: number }, zoneId: number) =>
  is(zone.OriginType, STORAGE_ORIGIN.value, STORAGE_ORIGIN.name) &&
  (zone.StorageZoneId ?? 0) > 0 &&
  zone.StorageZoneId === zoneId;

/** The two rules: the script answers what storage didn't find, and every POST. */
export const RULE_KINDS = {
  notFound: { trigger: { value: 8, name: "StatusCode" }, pattern: "404" },
  post: { trigger: { value: 9, name: "RequestMethod" }, pattern: "POST" },
} as const;
export type RuleKind = keyof typeof RULE_KINDS;

const RUN_EDGE_SCRIPT = { value: 21, name: "RunEdgeScript" } as const;
const RETRY_ORIGIN = { value: 24, name: "RetryOrigin" } as const;
const MATCH_ANY = { value: 0, name: "MatchAny" } as const;

/** An edge rule as `pullzones.get` answers it. */
export interface RuleWire {
  readonly Guid?: string | null;
  readonly ActionType?: unknown;
  readonly ActionParameter1?: string | null;
  readonly ActionParameter2?: string | null;
  readonly Triggers?: ReadonlyArray<{
    readonly Type?: unknown;
    readonly PatternMatches?: ReadonlyArray<string> | null;
    readonly PatternMatchingType?: unknown;
  }> | null;
  readonly ExtraActions?: ReadonlyArray<{ readonly ActionType?: unknown }> | null;
  readonly TriggerMatchingType?: unknown;
  readonly Description?: string | null;
  readonly Enabled?: boolean;
  readonly ReadOnly?: boolean;
}

/** The rule's body for `pullzones.edge-rules.upsert`, as the released CLI sends it; with the Guid of the one it updates. */
export const ruleBody = (kind: RuleKind, script: { readonly id: number; readonly name: string }, guid?: string) => ({
  ...(guid ? { Guid: guid } : {}),
  ActionType: RUN_EDGE_SCRIPT.name,
  ActionParameter1: String(script.id),
  ActionParameter2: script.name,
  Triggers: [
    {
      Type: RULE_KINDS[kind].trigger.name,
      PatternMatches: [RULE_KINDS[kind].pattern],
      PatternMatchingType: MATCH_ANY.name,
    },
  ],
  ExtraActions: [{ ActionType: RETRY_ORIGIN.name }],
  TriggerMatchingType: MATCH_ANY.name,
  Description: "",
  Enabled: true,
});

/** Whether a rule is one of the two of `kind`: runs a script, on exactly that one trigger. */
const ofKind = (rule: RuleWire, kind: RuleKind) => {
  const [trigger, ...more] = rule.Triggers ?? [];
  const [pattern, ...others] = trigger?.PatternMatches ?? [];
  return (
    is(rule.ActionType, RUN_EDGE_SCRIPT.value, RUN_EDGE_SCRIPT.name) &&
    trigger !== undefined &&
    more.length === 0 &&
    others.length === 0 &&
    is(trigger.Type, RULE_KINDS[kind].trigger.value, RULE_KINDS[kind].trigger.name) &&
    pattern === RULE_KINDS[kind].pattern
  );
};

const matchesAny = (value: unknown) =>
  value === undefined || value === null || is(value, MATCH_ANY.value, MATCH_ANY.name);

/** Whether a rule of the kind is exactly what `ruleBody` sends, for this script's name. */
const exact = (rule: RuleWire, name: string) => {
  const [extra, ...more] = rule.ExtraActions ?? [];
  return (
    rule.ActionParameter2 === name &&
    extra !== undefined &&
    more.length === 0 &&
    is(extra.ActionType, RETRY_ORIGIN.value, RETRY_ORIGIN.name) &&
    matchesAny(rule.TriggerMatchingType) &&
    matchesAny(rule.Triggers?.[0]?.PatternMatchingType) &&
    (rule.Description ?? "") === ""
  );
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What one rule needs on a pull zone. */
export type RulePlan =
  | { readonly kind: RuleKind; readonly action: "add" }
  | { readonly kind: RuleKind; readonly action: "keep" }
  | { readonly kind: RuleKind; readonly action: "update"; readonly guid: string; readonly takesOver?: number }
  | { readonly kind: RuleKind; readonly action: "refuse"; readonly problem: string };

/**
 * One rule against a pull zone's: add it when the zone has none of the
 * kind; else take the one that runs this script (or the first), keep it when
 * it's exact and on, update it otherwise. Taking one over from another
 * script says which. Rules are never removed; extra ones are left alone.
 */
export const rulePlan = (
  rules: ReadonlyArray<RuleWire>,
  kind: RuleKind,
  script: { readonly id: number; readonly name: string },
): RulePlan => {
  const found = rules.filter((rule) => ofKind(rule, kind));
  for (const rule of found) {
    if (!GUID.test(rule.Guid ?? "") || !/^[1-9]\d*$/.test(rule.ActionParameter1 ?? "")) {
      return {
        kind,
        action: "refuse",
        problem: `an edge rule that runs a script on ${RULE_KINDS[kind].pattern} can't be read`,
      };
    }
  }
  const taken = found.find((rule) => rule.ActionParameter1 === String(script.id)) ?? found[0];
  if (!taken) return { kind, action: "add" };
  const runsThis = taken.ActionParameter1 === String(script.id);
  if (runsThis && taken.Enabled === true && exact(taken, script.name)) return { kind, action: "keep" };
  if (taken.ReadOnly === true) {
    return { kind, action: "refuse", problem: `the edge rule on ${RULE_KINDS[kind].pattern} is read-only` };
  }
  return {
    kind,
    action: "update",
    guid: taken.Guid as string,
    ...(runsThis ? {} : { takesOver: Number(taken.ActionParameter1) }),
  };
};
