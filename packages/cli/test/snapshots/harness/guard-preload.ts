/**
 * Preloaded into every spawned snapshot run (`bun --preload`), before the CLI.
 * Fails closed: without a log path the process does not start.
 */
import { fileSink, installGuard } from "./guard.ts";

const logPath = process.env.SNAPSHOT_GUARD_LOG;
if (!logPath) {
  console.error(
    "snapshot guard: SNAPSHOT_GUARD_LOG is not set; refusing to run.",
  );
  process.exit(97);
}

installGuard(fileSink(logPath));
