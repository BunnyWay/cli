import { Effect } from "effect";
import { terminalLayer } from "@/core/effect/live.ts";
import { autoLinkZone } from "./select.ts";

/** `autoLinkZone` as a promise, for the scripting family's Bunny DNS seam until it takes the effect itself. */
export const autoLinkDnsZone = (zone: {
  id: number;
  domain?: string;
}): Promise<void> =>
  Effect.runPromise(Effect.provide(autoLinkZone(zone), terminalLayer));
