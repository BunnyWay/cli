import type { PullZonePublicIndexResponseStatus200 } from "@bunny.net/api-client-effect-core";
import { Option } from "effect";
import { PullZoneId } from "../pullzone/domain/hostname.ts";
import { pullZoneNameFrom } from "../pullzone/domain/pull-zone.ts";
import type { Fault } from "./fake-api/handler.ts";
import { IDS } from "./fake-api/seed.ts";
import type { Wire } from "./fake-api/wire.ts";

/**
 * A pull zone as the API can answer it, with a canary in every field that
 * holds a secret or a text a user typed, and the ways such an answer can
 * fail the client. For the two tests that search for those canaries: the
 * adapter's (`pullzone/adapters/core-pull-zones.test.ts`, which says what
 * is marked and why, and holds the lists to the generated model), and the
 * test of the command that sends these requests, which searches what the
 * command prints.
 */
export type WireZone = Wire<typeof PullZonePublicIndexResponseStatus200>;
export type WireHostname = NonNullable<WireZone["Hostnames"]>[number];
export type WireRule = NonNullable<WireZone["EdgeRules"]>[number];
export type WireTrigger = NonNullable<WireRule["Triggers"]>[number];
export type WireExtraAction = NonNullable<WireRule["ExtraActions"]>[number];

export const ZONE_MARKED = [
  "ZoneSecurityKey",
  "AWSSigningKey",
  "AWSSigningSecret",
  "LogForwardingToken",
  "OriginUrl",
  "OriginHostHeader",
  "OriginLinkValue",
  "ErrorPageCustomCode",
  "PreloadingScreenCode",
  "OptimizerStaticHtmlWordPressBypassCookie",
  "UserId",
  "ErrorPageStatuspageCode",
  "LogForwardingHostname",
  "OptimizerWatermarkUrl",
  "PreloadingScreenLogoUrl",
] as const satisfies ReadonlyArray<keyof WireZone>;

export const HOSTNAME_MARKED = [
  "Certificate",
  "CertificateKey",
] as const satisfies ReadonlyArray<keyof WireHostname>;

export const RULE_MARKED = [
  "Description",
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireRule>;

/** Of a rule of ours in kind: every marked field but the first parameter, which is the script's id. */
export const OUR_RULE_MARKED = [
  "Description",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireRule>;

export const TRIGGER_MARKED = ["Parameter1"] as const satisfies ReadonlyArray<
  keyof WireTrigger
>;

/** A trigger's patterns are a list: one canary in it, on the rule that is not ours. */
export const TRIGGER_PATTERNS = "PatternMatches" satisfies keyof WireTrigger;

export const EXTRA_ACTION_MARKED = [
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireExtraAction>;

/** How many canaries a marked zone holds. */
export const MARKS =
  ZONE_MARKED.length +
  HOSTNAME_MARKED.length +
  // Another's rule: its fields, its trigger's parameter and one pattern, its extra action's parameters.
  RULE_MARKED.length +
  TRIGGER_MARKED.length +
  1 +
  EXTRA_ACTION_MARKED.length +
  // The rule of ours in kind: the same, without its first parameter and its pattern.
  OUR_RULE_MARKED.length +
  TRIGGER_MARKED.length +
  EXTRA_ACTION_MARKED.length;

/** The word every canary starts with, and nothing else here holds. */
export const CANARY = "CANARY";

/** How many times the word is in a text. */
export const canaries = (text: string): number => text.split(CANARY).length - 1;

/** A canary for each name: the word, where it is and the field. */
export const marks = <K extends string>(
  where: string,
  names: ReadonlyArray<K>,
): Record<K, string> => {
  const made: Partial<Record<K, string>> = {};
  for (const name of names) made[name] = `${CANARY}-${where}-${name}`;
  // Every name of the list was given a value just above: the cast says so, which the loop cannot.
  return made as Record<K, string>;
};

export const MARKED_ID = PullZoneId.make(2100);
export const MARKED_NAME = Option.getOrThrow(
  pullZoneNameFrom("marked-pull-zone"),
);

/** A pull zone as the API can answer it, with a canary in every marked field. Invented ids and names. */
export const markedZone = (): WireZone => ({
  Id: 2100,
  Name: "marked-pull-zone",
  StorageZoneId: 7100,
  OriginType: 2,
  Enabled: true,
  ...marks("zone", ZONE_MARKED),
  Hostnames: [
    {
      Id: 6100,
      Value: "marked-pull-zone.b-cdn.test",
      IsSystemHostname: true,
      ...marks("hostname", HOSTNAME_MARKED),
    },
  ],
  EdgeRules: [
    {
      Guid: "00000000-0000-4000-8000-000000000001",
      ActionType: 15,
      Enabled: true,
      ...marks("rule", RULE_MARKED),
      Triggers: [
        {
          Type: 0,
          PatternMatchingType: 0,
          [TRIGGER_PATTERNS]: [`${CANARY}-trigger-${TRIGGER_PATTERNS}`],
          ...marks("trigger", TRIGGER_MARKED),
        },
      ],
      ExtraActions: [
        { ActionType: 16, ...marks("extra-action", EXTRA_ACTION_MARKED) },
      ],
    },
    {
      Guid: "00000000-0000-4000-8000-000000000002",
      ActionType: 21,
      ActionParameter1: String(IDS.alpha),
      Enabled: true,
      ...marks("our-rule", OUR_RULE_MARKED),
      Triggers: [
        {
          Type: 8,
          PatternMatchingType: 0,
          PatternMatches: ["404"],
          ...marks("our-trigger", TRIGGER_MARKED),
        },
      ],
      ExtraActions: [
        { ActionType: 24, ...marks("our-extra-action", EXTRA_ACTION_MARKED) },
      ],
    },
  ],
});

export type Answer = "read" | "list" | "update";
export const ANSWERS: ReadonlyArray<Answer> = ["read", "list", "update"];

export const ROUTE = {
  read: { method: "GET", path: /^\/pullzone\/\d+$/ },
  list: { method: "GET", path: "/pullzone" },
  update: { method: "POST", path: /^\/pullzone\/\d+$/ },
} as const satisfies Record<Answer, Pick<Fault, "method" | "path">>;

/** An answer's body around a zone: the list is an array of zones, the other two are the zone. */
export const bodyOf = (answer: Answer, zone: unknown): unknown =>
  answer === "list" ? [zone] : zone;

/**
 * The five ways a marked answer can fail the client, as a fault of the
 * fake for each of the three answers. `update` says what `serveFrom`
 * makes of it: an update's answer is not read, so an answer the client
 * cannot decode under a success status is a write that is done, and only
 * text is a failure.
 */
export const FAILURES: ReadonlyArray<{
  readonly what: string;
  readonly update: "done" | "fails";
  readonly fault: (
    answer: Answer,
  ) => Pick<Fault, "status" | "body" | "contentType">;
}> = [
  {
    what: "a neighbouring field of the wrong type",
    update: "done",
    fault: (answer) => ({
      status: 200,
      body: bodyOf(answer, { ...markedZone(), Suspended: "a great deal" }),
    }),
  },
  {
    what: "the wrong shape whole: an envelope where an array is typed, an array where a zone is",
    update: "done",
    fault: (answer) => ({
      status: 200,
      body:
        answer === "list"
          ? {
              Items: [markedZone()],
              CurrentPage: 1,
              TotalItems: 1,
              HasMoreItems: false,
            }
          : [markedZone()],
    }),
  },
  {
    what: "the marked field itself of the wrong kind",
    update: "done",
    fault: (answer) => ({
      status: 200,
      body: bodyOf(answer, {
        ...markedZone(),
        ZoneSecurityKey: [`${CANARY}-zone-ZoneSecurityKey-in-a-list`],
      }),
    }),
  },
  {
    what: "the marked answer under a success status the spec does not declare",
    update: "done",
    fault: (answer) => ({ status: 202, body: bodyOf(answer, markedZone()) }),
  },
  {
    what: "the marked answer cut short and sent as text/plain",
    update: "fails",
    fault: (answer) => ({
      status: 200,
      body: JSON.stringify(bodyOf(answer, markedZone())).slice(0, 900),
      contentType: "text/plain",
    }),
  },
];
