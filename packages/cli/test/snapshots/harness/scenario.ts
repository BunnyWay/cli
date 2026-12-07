import type { FakeApi, FakeStorage } from "@bunny.net/scripting/testing";
import type { SandboxOptions } from "./sandbox.ts";

/**
 * One invocation of the CLI, and everything needed to repeat it.
 *
 * A scenario runs in one harness. `spawned` starts the CLI as a process: it
 * has no terminal, so every prompt is refused there. `in-process` runs the
 * same parser in the test process with a stubbed terminal and injected
 * answers: it is the only place a picker, a wizard or a confirmation can be
 * pinned.
 */
export interface Scenario extends SandboxOptions {
  /** Unique; also the path of the snapshots, e.g. `list/json`. */
  id: string;
  harness: "spawned" | "in-process";
  /** Arguments after `bunny`. `{SANDBOX}` is replaced by the sandbox root. */
  args: string[];
  /** Declared changes that alter this scenario's feature snapshot, by D-number; the snapshots README lists them. */
  declared?: ReadonlyArray<string>;
  /** What this scenario pins, in a sentence. */
  pins: string;
  /** Change the fake API before the run: state, faults. */
  api?: (fake: FakeApi) => void;
  /**
   * Ask for the fake storage host: `true`, or a function that changes it
   * before the run (its store, its faults). The host is then started on a
   * loopback socket of its own, over the same account as the fake API, and
   * `BUNNYNET_STORAGE_URL` names it; the feature snapshot gains a storage
   * section. Left out: no such listener, the variable unset, no section.
   */
  storage?: true | ((storage: FakeStorage) => void);
  /**
   * Declared: this scenario means to send the storage host a request with
   * something else than the password of the zone it names, or the API a
   * storage zone's password, and its storage section shows the counts.
   * Without it either count above zero fails the scenario. No scenario of
   * the tree declares it.
   */
  strayCredentials?: true;
  /** in-process: whether stdin and stdout claim to be a terminal. */
  terminal?: boolean;
  /** in-process: answers for the prompts, in order. Every one must be consumed. */
  answers?: unknown[];
  /** The scenario clones a template: checked to stay on the machine first. */
  clones?: boolean;
}

/** An injected answer that cancels the prompt, as Ctrl-C does. */
export const CANCEL = Object.freeze({ cancelled: "<the prompt is cancelled>" });

export function defineScenarios(scenarios: Scenario[]): Scenario[] {
  return scenarios;
}
