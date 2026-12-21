/**
 * DNS presets and nameservers, over the in-memory `Api` adapter. The
 * presets are the overlay's, read from the IR as the handlers read them.
 */
import { ApiRejected, apiFake, apiInMemory, type Invocation, type MemoryAnswer } from "@bunny.net/catalogue";
import { ir } from "@bunny.net/ir/data";
import { Effect, Exit, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { DnsZoneId } from "../kernel/ids.ts";
import { applyPreset, BUILT_INS, PresetArgs, placeholders, presetRecords, readNameservers } from "./index.ts";

const presets = Schema.decodeUnknownSync(PresetArgs)(
  ir.objects
    .find((object) => object.path.join(" ") === "dns records")
    ?.actions.find((action) => action.name === "preset")?.args,
).presets;

const zoneId = Schema.decodeUnknownSync(DnsZoneId)(9);

const zone = (records: ReadonlyArray<Record<string, unknown>> = []) => ({
  Id: 9,
  Domain: "example.com",
  Records: records,
  Nameserver1: "kiki.bunny.net",
  Nameserver2: "coco.bunny.net",
  CustomNameserversEnabled: false,
  NameserversDetected: false,
});

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

const apply = (preset: string, params?: Record<string, string>, answers: Record<string, MemoryAnswer> = {}) => {
  const sent: Array<Invocation> = [];
  const layer = apiFake((command, invocation) => {
    if (command === "dns.records.add") {
      sent.push(invocation);
      const answer = answers["dns.records.add"];
      if (answer && "fail" in answer && sent.length > 1) return Effect.fail(answer.fail);
      return Effect.succeed({ Id: sent.length });
    }
    const answer = answers[command];
    return answer && "value" in answer ? Effect.succeed(answer.value) : Effect.succeed(zone());
  });
  return Effect.runPromiseExit(
    applyPreset(presets, zoneId, { preset, ...(params ? { params } : {}) }).pipe(Effect.provide(layer)),
  ).then((exit) => ({ exit, sent }));
};

describe("DNS presets, as data", () => {
  test("every preset names only its params and the built-ins, and needs nothing it can't have", () => {
    const problems = presets.flatMap((preset) => {
      const keys = new Set([...preset.params.map((param) => param.key), ...BUILT_INS]);
      const always = new Set(
        preset.params.filter((param) => param.required || param.default).map((param) => param.key),
      );
      return preset.records.flatMap((record) =>
        [...placeholders(record.name), ...placeholders(record.value), record.when, record.unless]
          .filter((key): key is string => key !== undefined)
          .flatMap((key) => [
            ...(keys.has(key) ? [] : [`${preset.id}: {${key}} is no param`]),
            // Unconditional, so it must always have a value.
            ...(record.when === undefined &&
            !BUILT_INS.includes(key as (typeof BUILT_INS)[number]) &&
            !always.has(key) &&
            key !== record.unless
              ? [`${preset.id}: {${key}} may be empty`]
              : []),
          ]),
      );
    });
    expect(problems).toEqual([]);
  });

  test("a preset fills in its params, its defaults and the domain", () => {
    const microsoft = presets.find((preset) => preset.id === "microsoft365");
    expect(microsoft && presetRecords(microsoft, "example.com", {})).toMatchObject({
      records: [
        { type: "MX", name: "@", value: "example-com.mail.protection.outlook.com", priority: 0 },
        { type: "TXT", name: "@" },
        { type: "CNAME", name: "autodiscover" },
      ],
    });
  });
});

describe("dns records preset", () => {
  test("adds what the zone hasn't got, by alias, and skips what it has", async () => {
    const { exit, sent } = await apply(
      "Gmail",
      { dmarc: "dmarc@example.com" },
      {
        "dns.zones.get": { value: zone([{ Type: 4, Name: "", Value: "SMTP.google.com.", Priority: 1 }]) },
      },
    );
    expect(Exit.isSuccess(exit) && exit.value).toEqual({
      zone: 9,
      domain: "example.com",
      preset: "google-workspace",
      added: [
        { type: "TXT", name: "@", value: "v=spf1 include:_spf.google.com ~all" },
        { type: "TXT", name: "_dmarc", value: "v=DMARC1; p=none; rua=mailto:dmarc@example.com" },
      ],
      skipped: [{ type: "MX", name: "@", value: "smtp.google.com", priority: 1 }],
    });
    expect(sent).toEqual([
      { params: { zoneId: 9 }, body: { Type: "TXT", Name: "", Value: "v=spf1 include:_spf.google.com ~all" } },
      {
        params: { zoneId: 9 },
        body: { Type: "TXT", Name: "_dmarc", Value: "v=DMARC1; p=none; rua=mailto:dmarc@example.com" },
      },
    ]);
  });

  test("a required param left out is named, and nothing is sent", async () => {
    const { exit, sent } = await apply("bluesky");
    expect(failureOf(exit)).toMatchObject({ message: "bluesky needs --param did=<Your DID (did:plc:...)>" });
    expect(sent).toEqual([]);
  });

  test("a param the preset doesn't take is refused, listing the ones it does", async () => {
    const { exit } = await apply("caa", { issuer: "x" });
    expect(failureOf(exit)).toMatchObject({
      message: "caa doesn't take --param issuer. It takes ca (default letsencrypt.org)",
    });
  });

  test("an unknown preset points at the list", async () => {
    const { exit } = await apply("fastmail");
    expect(failureOf(exit)).toMatchObject({ _tag: "CommandInputError", hint: expect.stringContaining("presets") });
  });

  test("a failure after the first record is Incomplete, with what was added", async () => {
    const { exit } = await apply("no-email", undefined, {
      "dns.records.add": { fail: new ApiRejected({ operation: "dns.records.add", status: 400, reason: "Bad" }) },
    });
    expect(failureOf(exit)).toMatchObject({ _tag: "Incomplete", completed: { added: ["MX @ ."] } });
  });
});

describe("dns zones nameservers", () => {
  const read = (value: unknown) =>
    Effect.runPromise(readNameservers(zoneId).pipe(Effect.provide(apiInMemory({ "dns.zones.get 9": { value } }))));

  test("bunny.net's own, until the zone has custom ones", async () => {
    expect(await read(zone())).toMatchObject({
      nameservers: ["kiki.bunny.net", "coco.bunny.net"],
      custom: false,
      detected: false,
    });
    expect(
      await read({ ...zone(), CustomNameserversEnabled: true, Nameserver1: "ns1.example.net", Nameserver2: "" }),
    ).toMatchObject({ nameservers: ["ns1.example.net"], custom: true });
  });
});
