/** What the engine takes from a front end, what a plan holds, and what apply gives back. */
import type * as Ir from "@bunny.net/ir";
import type { Effect } from "effect";
import type { Ports } from "../business-object.ts";
import type { DeployError } from "../errors.ts";
import type { DeployObject } from "../from-ir.ts";
import type { Outputs, Ref } from "../refs.ts";

/** What a plan shows for an output made on demand, which only exists once it's used. */
export const GENERATED = "<generated at deploy>";

/** One object to deploy, from a front end. */
export interface Declaration {
  /** `section.key`: `storage.assets`. */
  readonly id: string;
  readonly section: string;
  readonly key: string;
  readonly object: DeployObject;
  /**
   * Values by the deploy field's key (`region`, `regions.primary`,
   * `origin.storage`), with refs and templates inside. A link is the key of
   * the entry it names; a local file is its `LocalFiles`.
   */
  readonly values: Readonly<Record<string, unknown>>;
  /** The real object's id, when it already exists. */
  readonly objectId?: string | number;
  /** The name to create it with. */
  readonly name: string;
  /** The name the front end was given, if it was: an existing object's must match. */
  readonly givenName?: string;
}

export interface Step {
  /** `section.key`. */
  readonly id: string;
  readonly section: string;
  readonly key: string;
  readonly name: string;
  readonly action: "create" | "update" | "unchanged";
  readonly changes: ReadonlyArray<string>;
}

/** What one field sends, worked out at plan time and filled in at apply time. */
export type Send =
  | { readonly kind: "value"; readonly field: Ir.DeployField }
  | { readonly kind: "link"; readonly field: Ir.DeployField }
  | { readonly kind: "grow"; readonly field: Ir.DeployField; readonly have: ReadonlyArray<unknown> }
  | { readonly kind: "entries"; readonly field: Ir.DeployField; readonly keys: ReadonlyArray<string> }
  | { readonly kind: "items"; readonly field: Ir.DeployField; readonly indexes: ReadonlyArray<number> }
  | { readonly kind: "records"; readonly field: Ir.DeployField; readonly names: ReadonlyArray<string> };

export interface Entry {
  readonly step: Step;
  readonly declaration: Declaration;
  readonly sends: ReadonlyArray<Send>;
}

export interface Plan {
  readonly steps: ReadonlyArray<Step>;
  readonly entries: ReadonlyArray<Entry>;
  /** Outputs of the objects that already exist. */
  readonly known: ReadonlyMap<string, Outputs>;
}

export interface Applied {
  readonly step: Step;
  readonly outputs: Outputs;
}

export interface PlanOptions {
  /** Resend write-only values (secrets) even when the object already has them. */
  readonly updateSecrets?: boolean;
}

/** A value with its refs filled in, or the refs it still waits on. */
export type Resolve = (
  value: unknown,
) => Effect.Effect<
  { readonly _tag: "value"; readonly value: unknown } | { readonly _tag: "pending"; readonly refs: ReadonlyArray<Ref> },
  DeployError,
  Ports
>;
