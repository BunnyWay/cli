/**
 * The port to `db studio`: a web page over one Bunny Database, served from
 * this machine to this machine. The CLI's adapter (`packages/cli/src/studio.ts`)
 * resolves the database's address and token as `Sql` does, keeps both, and
 * serves on 127.0.0.1 only. What comes back is the page's URL, which holds a
 * session token for that page alone, never the database's.
 */
import type { ApiError } from "@bunny.net/catalogue";
import { Context, Data, Effect, Layer, type Scope } from "effect";
import type { LocalPlan } from "./plan.ts";
import type { SqlFailed } from "./sql.ts";

/** It couldn't be served: the port is taken, or the database said no. */
export class StudioFailed extends Data.TaggedError("StudioFailed")<{
  readonly reason: string;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export interface RunningStudio {
  readonly url: string;
  /** Succeeds when it has stopped by itself. Live, it runs until the person's Ctrl+C interrupts it. */
  readonly stopped: Effect.Effect<void>;
}

export interface StudioService {
  /** Serve the database on `port` for as long as the scope lasts, and tell the person where. */
  readonly serve: (
    database: string,
    options: { readonly port: number },
  ) => Effect.Effect<RunningStudio, StudioFailed | SqlFailed | ApiError, Scope.Scope>;
}

export class Studio extends Context.Service<Studio, StudioService>()("@bunny.net/domain/Studio") {}

const planned = (port: number): RunningStudio => ({ url: `http://localhost:${port}/`, stopped: Effect.void });

/** The port for a dry run: no token is made and nothing is served. */
export const studioPlanning = (plan: LocalPlan) =>
  Layer.succeed(Studio, {
    serve: (database, { port }) =>
      Effect.sync(() => {
        plan.steps.push(`would serve a studio for ${database} at http://localhost:${port}`);
        return planned(port);
      }),
  });

/** The port for tests: each database served lands in `served`, and stops at once. */
export const studioInMemory = (served: Array<{ readonly database: string; readonly port: number }> = []) =>
  Layer.succeed(Studio, {
    serve: (database, { port }) =>
      Effect.sync(() => {
        served.push({ database, port });
        return planned(port);
      }),
  });
