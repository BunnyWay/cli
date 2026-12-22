/**
 * DNS zones beyond their generated commands. The objects (`dns zones
 * nameservers`, `dns records preset` and `presets`) and every preset are
 * data in generator/overlay/dns.ts and content/dns/presets.jsonc → the IR. What data
 * can't say is here:
 *
 * - `dns.zones.export`: the zone file, printed or written (the generated export's bytes print as nothing).
 * - `dns.zones.nameservers`: the nameservers to give the registrar, bunny.net's or the zone's own.
 * - `dns.records.preset`: fill a preset in, then add the records the zone hasn't got.
 * - `dns.records.presets`: the presets, from `args`.
 */
import { Effect, Schema } from "effect";
import type { HandlerContext, Handlers } from "../kernel/from-ir.ts";
import { DnsPresets, PresetApplied, PresetArgs, ZoneFile, ZoneNameservers } from "./model.ts";
import { applyPreset, exportZone, listPresets, readNameservers } from "./usecases.ts";

export * from "./model.ts";
export { applyPreset, exportZone, listPresets, readNameservers } from "./usecases.ts";

/** The presets the overlay declares, from the action's `args` in the IR. */
const presetsOf = (context: HandlerContext) => Schema.decodeUnknownSync(PresetArgs)(context.action.args).presets;

export const handlers: Handlers = {
  outputs: { ZoneFile, ZoneNameservers, PresetApplied, DnsPresets },
  actions: {
    "dns.zones.export": (_, id, input) => exportZone(id, input),
    "dns.zones.nameservers": (_, id) => readNameservers(id),
    "dns.records.preset": (context, id, input) => Effect.suspend(() => applyPreset(presetsOf(context), id, input)),
    "dns.records.presets": (context) => Effect.sync(() => listPresets(presetsOf(context))),
  },
};
