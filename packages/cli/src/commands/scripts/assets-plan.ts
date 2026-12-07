import {
  type PullZoneId,
  type PullZoneName,
  PullZonePlan,
  type RuleKind,
  type RuleScriptId,
} from "@bunny.net/scripting/pullzone";
import type {
  ConsentReason,
  StorageZoneId,
  ZoneName,
} from "@bunny.net/scripting/storage";
import { Option } from "effect";
import { printableKey } from "./project-config.ts";

/**
 * What a deploy with assets would do, as one value: the storage zone, the
 * pull zones in the file's order, the sync when it could be planned, and
 * what of all that is asked about first. It joins what the two contexts
 * planned and compares nothing: every decision in it was taken where the
 * zone or the files were read.
 */

/** The storage zone of the deploy: the one found under the name, or one to create under it. */
export type StorageZoneStep =
  | {
      readonly kind: "use";
      readonly id: StorageZoneId;
      readonly name: ZoneName;
    }
  | { readonly kind: "create"; readonly name: ZoneName };

/** A pull zone the deploy creates: the file lists it by name alone, or lists none. */
export interface PullZoneToCreate {
  readonly kind: "create";
  readonly name: PullZoneName;
}

/** What a planned sync comes to: how many files go up, how many are removed, and what of it needs a yes. */
export interface SyncCounts {
  readonly uploads: number;
  readonly removals: number;
  readonly consent: ReadonlyArray<ConsentReason>;
}

/** One thing the deploy would do that is asked about first. */
export type Question =
  | { readonly asks: "creates-storage-zone"; readonly name: ZoneName }
  | { readonly asks: "creates-pull-zone"; readonly name: PullZoneName }
  | {
      readonly asks: "syncs-unmarked-zone";
      readonly name: ZoneName;
      readonly uploads: number;
      readonly removals: number;
    }
  | {
      readonly asks: "removes-everything";
      readonly name: ZoneName;
      readonly removals: number;
    }
  | {
      readonly asks: "repoints";
      readonly id: PullZoneId;
      /** The zone's name, as the API has it. */
      readonly name: PullZoneName;
      readonly storageZone: ZoneName;
    }
  | {
      readonly asks: "replaces-rule";
      readonly id: PullZoneId;
      /** The zone's name, as the API has it. */
      readonly name: PullZoneName;
      /** Which of the zone's two rules. */
      readonly kind: RuleKind;
      /** The script the rule is made to run. */
      readonly script: RuleScriptId;
      /** The script it runs today. */
      readonly otherScript: RuleScriptId;
    };

export interface AssetsPlan {
  readonly storageZone: StorageZoneStep;
  /** One per entry of the file, in its order; one `create` when the file lists none. */
  readonly pullZones: ReadonlyArray<PullZonePlan | PullZoneToCreate>;
  /** None: the storage zone does not exist yet, so nothing could be listed. */
  readonly sync: Option.Option<SyncCounts>;
  /** In the order they are asked: the zones to create, the sync, then the zones that change. */
  readonly questions: ReadonlyArray<Question>;
}

/** The questions of a sync, in the order of its reasons. A function of its own so that its answer is declared: a reason with no case does not compile. */
const syncQuestion = (
  reason: ConsentReason,
  name: ZoneName,
  sync: SyncCounts,
): Question => {
  switch (reason) {
    case "unmarked-zone-with-files":
      return {
        asks: "syncs-unmarked-zone",
        name,
        uploads: sync.uploads,
        removals: sync.removals,
      };
    case "removes-everything":
      return { asks: "removes-everything", name, removals: sync.removals };
  }
};

/** The question of one reason a pull zone's plan must be consented to. */
const zoneQuestion = (
  plan: PullZonePlan,
  reason: PullZonePlan["consent"][number],
  storageZone: ZoneName,
): Question => {
  const { id, name, readFor } = plan.zone;
  switch (reason.reason) {
    case "repoints":
      return { asks: "repoints", id, name, storageZone };
    case "replaces-rule":
      return {
        asks: "replaces-rule",
        id,
        name,
        kind: reason.kind,
        script: readFor.id,
        otherScript: reason.otherScript,
      };
  }
};

/** What the storage zone's step asks: a zone to create is a question, one that is used is none. Whole, so that a step added to the plan does not compile until it is said whether it asks. */
const storageZoneQuestions = (
  step: StorageZoneStep,
): ReadonlyArray<Question> => {
  switch (step.kind) {
    case "create":
      return [{ asks: "creates-storage-zone", name: step.name }];
    case "use":
      return [];
  }
};

/**
 * The plan of a deploy with assets, from what was read. Pure: it reads
 * nothing and decides nothing. The questions are the reasons each part
 * already carries, put in one order: the storage zone to create, the pull
 * zones to create, the sync's reasons, then the origins replaced and the
 * rules taken over, each kind in the file's order.
 */
export const assetsPlan = (given: {
  readonly storageZone: StorageZoneStep;
  readonly pullZones: ReadonlyArray<PullZonePlan | PullZoneToCreate>;
  readonly sync: Option.Option<SyncCounts>;
}): AssetsPlan => {
  const { storageZone, pullZones, sync } = given;
  const existing = pullZones.filter((zone) => PullZonePlan.is(zone));
  const reasonsOf = (wanted: PullZonePlan["consent"][number]["reason"]) =>
    existing.flatMap((plan) =>
      plan.consent
        .filter((reason) => reason.reason === wanted)
        .map((reason) => zoneQuestion(plan, reason, storageZone.name)),
    );
  const questions: ReadonlyArray<Question> = [
    ...storageZoneQuestions(storageZone),
    ...pullZones.flatMap((zone) =>
      PullZonePlan.is(zone)
        ? []
        : [{ asks: "creates-pull-zone", name: zone.name } as const],
    ),
    ...Option.match(sync, {
      onNone: () => [],
      onSome: (counts) =>
        counts.consent.map((reason) =>
          syncQuestion(reason, storageZone.name, counts),
        ),
    }),
    ...reasonsOf("repoints"),
    ...reasonsOf("replaces-rule"),
  ];
  return { storageZone, pullZones, sync, questions };
};

/**
 * Whether a plan does nothing: nothing is asked, no pull zone has a rule
 * to write, and the sync was planned and uploads and removes nothing.
 * What a deploy leaves behind plans to this.
 *
 * For tests only: no command calls it. `deploy` asks nothing when the
 * questions are empty, and what it then writes is decided by each part of
 * the plan where it is carried out.
 *
 * It does not look at the storage zone's step or at a pull zone's origin:
 * a storage zone or a pull zone to create, and an origin to replace, are
 * each a question, so "nothing is asked" already says they are in place.
 */
export const isEmptyPlan = (plan: AssetsPlan): boolean =>
  plan.questions.length === 0 &&
  plan.pullZones.every(
    (zone) => PullZonePlan.is(zone) && zone.rules.length === 0,
  ) &&
  Option.match(plan.sync, {
    onNone: () => false,
    onSome: (sync) => sync.uploads === 0 && sync.removals === 0,
  });

/** One question as the line a person reads. `path` is the configuration file, as it reads from where the command runs. */
const questionLine = (question: Question, path: string): string => {
  switch (question.asks) {
    case "creates-storage-zone":
      return `creates storage zone ${printableKey(question.name)}`;
    case "creates-pull-zone":
      return `creates pull zone ${printableKey(question.name)} and writes its id to ${path}`;
    case "syncs-unmarked-zone":
      return `syncs storage zone ${printableKey(question.name)}, which is not marked for this script: ${question.uploads} to upload, ${question.removals} to remove`;
    case "removes-everything":
      return `removes ${question.removals === 1 ? "the 1 file" : `all ${question.removals} files`} of storage zone ${printableKey(question.name)} and uploads none`;
    case "repoints":
      return `makes pull zone ${question.id} (${printableKey(question.name)}) serve from storage zone ${printableKey(question.storageZone)}, replacing its origin`;
    case "replaces-rule":
      return `makes the ${question.kind} rule of pull zone ${question.id} (${printableKey(question.name)}) run script ${question.script} where it runs script ${question.otherScript}`;
  }
};

/**
 * What is printed before the question, and alone under `--force`: the
 * line that names the configuration file, then one line per question.
 * Nothing when nothing is asked, the first line included.
 */
export const questionLines = (
  questions: ReadonlyArray<Question>,
  path: string,
): ReadonlyArray<string> =>
  questions.length === 0
    ? []
    : [
        `This deploy, from ${path}:`,
        ...questions.map((question) => `  ${questionLine(question, path)}`),
      ];

/** The question itself. */
export const GO_AHEAD = "Go ahead?";
