#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { run } from "./cli.ts";

// The command tree is built from data, so its requirements widen to `unknown`.
// Every command needs only the platform services provided here.
const main = run as Effect.Effect<void, unknown, NodeServices.NodeServices>;

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
