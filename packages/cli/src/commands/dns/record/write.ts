import { Progress } from "@bunny.net/effect-kit";
import { Effect, Either } from "effect";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";
import {
  type AddDnsRecordModel,
  addRecord,
  type DnsZoneModel,
} from "../api.ts";
import { failureMessage, refuse } from "../effect.ts";
import { recordName, recordTypeLabel } from "../record-types.ts";

export interface RecordWriteFailure {
  readonly record: AddDnsRecordModel;
  readonly message: string;
}

export interface WriteRecordsResult {
  readonly applied: ReadonlyArray<AddDnsRecordModel>;
  readonly failures: ReadonlyArray<RecordWriteFailure>;
}

export const describeRecord = (record: AddDnsRecordModel): string => {
  const head = `${recordTypeLabel(record.Type)}  ${recordName(record.Name) || "@"}`;
  const value = record.Value ? `  ${record.Value}` : "";
  const priority =
    record.Priority != null ? `  (priority ${record.Priority})` : "";
  return `${head}${value}${priority}`;
};

/** Write records one at a time; a failed record never stops the rest, so a migration is never left half-applied silently. */
export const writeRecords = (
  zone: DnsZoneModel,
  records: ReadonlyArray<AddDnsRecordModel>,
) =>
  Effect.gen(function* () {
    const applied: AddDnsRecordModel[] = [];
    const failures: RecordWriteFailure[] = [];
    for (const record of records) {
      const written = yield* Effect.either(
        addRecord(zone.Id as number, record),
      );
      if (Either.isRight(written)) applied.push(record);
      else failures.push({ record, message: failureMessage(written.left) });
    }
    return { applied, failures } satisfies WriteRecordsResult;
  });

/** The document `--output json` prints for a batch write. */
export const writeDocument = (result: WriteRecordsResult) => ({
  applied: result.applied,
  failures: result.failures.map((failure) => ({
    record: failure.record,
    error: failure.message,
  })),
});

/** Nothing written though something was tried: exit non-zero. */
export const allFailed = (result: WriteRecordsResult) =>
  result.applied.length === 0 && result.failures.length > 0;

/**
 * In plain text, let the person pick which records to write (all selected),
 * write them, then report. A total failure refuses in text; under JSON the
 * caller prints the document and exits 1.
 */
export const reviewAndApply = (opts: {
  readonly zone: DnsZoneModel;
  readonly records: ReadonlyArray<AddDnsRecordModel>;
  readonly output: OutputFormat;
  readonly selectMessage: string;
  readonly spinnerLabel: string;
  readonly successFor: (added: number) => string;
  readonly assumeYes?: boolean;
}) =>
  Effect.gen(function* () {
    const out = yield* Output;
    const interactive = opts.output === "text";

    let chosen = opts.records;
    if (interactive && !opts.assumeYes) {
      const prompt = yield* Prompt;
      const picked = yield* prompt.multiselect({
        message: opts.selectMessage,
        choices: opts.records.map((record, i) => ({
          title: describeRecord(record),
          value: i,
          selected: true,
        })),
        hint: "Space to toggle, A to toggle all, Enter to confirm",
        instructions: false,
      });
      if (picked.length === 0) {
        yield* out.info("Nothing selected.");
        return { applied: [], failures: [] } satisfies WriteRecordsResult;
      }
      chosen = picked
        .map((i) => opts.records[i])
        .filter((record): record is AddDnsRecordModel => record != null);
    }

    const write = writeRecords(opts.zone, chosen);
    const result = yield* interactive
      ? Progress.step(opts.spinnerLabel)(write)
      : write;

    if (opts.output !== "json") {
      if (result.applied.length > 0)
        yield* out.success(opts.successFor(result.applied.length));
      if (result.failures.length > 0) {
        yield* out.warn(
          `${result.failures.length} record(s) couldn't be added:`,
        );
        for (const failure of result.failures)
          yield* out.warn(
            `  ${describeRecord(failure.record)}: ${failure.message}`,
          );
      }
      if (allFailed(result)) {
        return yield* refuse(
          `None of the ${result.failures.length} record(s) could be added to ${opts.zone.Domain}.`,
          result.failures[0]?.message,
        );
      }
    }
    return result;
  });
