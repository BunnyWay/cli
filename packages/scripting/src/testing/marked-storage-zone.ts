import type { StorageZonePublicIndexResponseStatus200 } from "@bunny.net/api-client-effect-core";
import { Either } from "effect";
import { zoneNameFrom } from "../storage/domain/access.ts";
import type { Fault } from "./fake-api/handler.ts";
import type { Wire } from "./fake-api/wire.ts";

/**
 * A storage zone as the API can answer it, with a canary in every field
 * that holds a secret or a text a user typed, and the ways such an answer
 * can fail the client. For the two tests that search for those canaries:
 * the adapter's (`storage/adapters/core-storage-zones.test.ts`, which says
 * what is marked and why, and holds the lists to the generated model), and
 * the test of the command that sends these requests, which searches what
 * the command prints.
 */
export type WireZone = Wire<typeof StorageZonePublicIndexResponseStatus200>;
export type WirePullZone = NonNullable<WireZone["PullZones"]>[number];
export type WireHostname = NonNullable<WirePullZone["Hostnames"]>[number];
export type WireRule = NonNullable<WirePullZone["EdgeRules"]>[number];
export type WireTrigger = NonNullable<WireRule["Triggers"]>[number];
export type WireExtraAction = NonNullable<WireRule["ExtraActions"]>[number];

export const ZONE_MARKED = [
  "Password",
  "ReadOnlyPassword",
  "UserId",
] as const satisfies ReadonlyArray<keyof WireZone>;

export const PULL_ZONE_MARKED = [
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
  // Added on reading the generated model.
  "UserId",
  "ErrorPageStatuspageCode",
  "LogForwardingHostname",
  "OptimizerWatermarkUrl",
  "PreloadingScreenLogoUrl",
] as const satisfies ReadonlyArray<keyof WirePullZone>;

// Added on reading the generated model: a nested pull zone lists its hostnames whole.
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

export const TRIGGER_MARKED = ["Parameter1"] as const satisfies ReadonlyArray<
  keyof WireTrigger
>;

/** A trigger's patterns are a list: one canary in it. */
export const TRIGGER_PATTERNS = "PatternMatches" satisfies keyof WireTrigger;

export const EXTRA_ACTION_MARKED = [
  "ActionParameter1",
  "ActionParameter2",
  "ActionParameter3",
] as const satisfies ReadonlyArray<keyof WireExtraAction>;

/** How many canaries a marked zone holds: one per marked field, and one pattern. */
export const MARKS =
  ZONE_MARKED.length +
  PULL_ZONE_MARKED.length +
  HOSTNAME_MARKED.length +
  RULE_MARKED.length +
  TRIGGER_MARKED.length +
  1 +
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

/** A storage zone as the API can answer it, with a canary in every marked field. Invented ids and names. */
export const markedZone = (): WireZone => ({
  Id: 7100,
  Name: "marked-zone",
  Region: "DE",
  Deleted: false,
  StorageUsed: 1234,
  FilesStored: 5,
  ...marks("zone", ZONE_MARKED),
  PullZones: [
    {
      Id: 2100,
      Name: "marked-pull-zone",
      StorageZoneId: 7100,
      OriginType: 2,
      ...marks("pull-zone", PULL_ZONE_MARKED),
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
              Type: 8,
              PatternMatchingType: 0,
              [TRIGGER_PATTERNS]: [`${CANARY}-trigger-${TRIGGER_PATTERNS}`],
              ...marks("trigger", TRIGGER_MARKED),
            },
          ],
          ExtraActions: [
            { ActionType: 16, ...marks("extra-action", EXTRA_ACTION_MARKED) },
          ],
        },
      ],
    },
  ],
});

export type Answer = "list" | "read" | "add";

export const ROUTE = {
  list: { method: "GET", path: "/storagezone" },
  read: { method: "GET", path: /^\/storagezone\/\d+$/ },
  add: { method: "POST", path: "/storagezone" },
} as const satisfies Record<Answer, Pick<Fault, "method" | "path">>;

/** The success status the spec declares for each answer. */
export const DECLARED = { list: 200, read: 200, add: 201 } as const;

/** An answer's body around a zone: the list is an array of zones, the other two are the zone. */
export const bodyOf = (answer: Answer, zone: unknown): unknown =>
  answer === "list" ? [zone] : zone;

export const MARKED_NAME = Either.getOrThrow(zoneNameFrom("marked-zone"));

/** The five ways a marked answer can fail the client, as a fault of the fake for each of the three answers. */
export const FAILURES: ReadonlyArray<{
  readonly what: string;
  readonly fault: (
    answer: Answer,
  ) => Pick<Fault, "status" | "body" | "contentType">;
}> = [
  {
    what: "a neighbouring field of the wrong type",
    fault: (answer) => ({
      status: DECLARED[answer],
      body: bodyOf(answer, { ...markedZone(), StorageUsed: "a great deal" }),
    }),
  },
  {
    what: "the wrong shape whole: an envelope where an array is typed, an array where a zone is",
    fault: (answer) => ({
      status: DECLARED[answer],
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
    fault: (answer) => ({
      status: DECLARED[answer],
      body: bodyOf(answer, {
        ...markedZone(),
        Password: [`${CANARY}-zone-Password-in-a-list`],
      }),
    }),
  },
  {
    what: "the marked answer under a success status the spec does not declare",
    fault: (answer) => ({
      status: 202,
      // An add reads the id of such an answer and succeeds: its failure is the same answer with no id.
      body: bodyOf(
        answer,
        answer === "add" ? { ...markedZone(), Id: undefined } : markedZone(),
      ),
    }),
  },
  {
    what: "the marked answer cut short and sent as text/plain",
    fault: (answer) => ({
      status: DECLARED[answer],
      body: JSON.stringify(bodyOf(answer, markedZone())).slice(0, 900),
      contentType: "text/plain",
    }),
  },
];
