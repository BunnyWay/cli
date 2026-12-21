/**
 * Read and change a settings group through the `Api` port. Every change
 * reads the state back afterwards, so what's printed is what the API now
 * says, not what was asked for.
 */
import { read, run } from "@bunny.net/catalogue";
import { Effect } from "effect";
import { notFoundAs } from "../kernel/errors.ts";
import { type Located, type LocatedValue, ResourceWire, stateFromResources } from "./mapping.ts";
import { type Asked, changeBody, chosen, type SettingsGroup, type StateSource, valuesBody } from "./model.ts";

/** Read the group's state: the resource, plus each linked resource a setting lives on, once each. */
export const readSettings = (meta: SettingsGroup, id: number) =>
  Effect.gen(function* () {
    const resource = yield* read(meta.read, { params: { id } }, ResourceWire).pipe(notFoundAs(meta.resource, id));
    const links = new Map<string, { readonly command: string; readonly id: unknown }>();
    const locate = (state: StateSource): Located => {
      if (typeof state === "string") return { on: "resource", field: state };
      const key = `${state.command} ${String(resource[state.via])}`;
      links.set(key, { command: state.command, id: resource[state.via] });
      return { on: key, field: state.field };
    };
    const located: Record<string, Located> = Object.fromEntries(
      Object.entries(meta.options).map(([option, spec]) => [option, locate(spec.state)]),
    );
    const values: Record<string, LocatedValue> = Object.fromEntries(
      Object.entries(meta.values).map(([name, spec]) => [
        name,
        { ...locate(spec.state), type: spec.type, ...(spec.enum ? { enum: spec.enum } : {}) },
      ]),
    );
    const linked = Object.fromEntries(
      yield* Effect.forEach(
        [...links],
        ([key, link]) =>
          Effect.map(read(link.command, { params: { id: link.id } }, ResourceWire), (value) => [key, value]),
        { concurrency: "unbounded" },
      ),
    );

    return yield* stateFromResources(meta.resource, id, located, values, resource, linked);
  });

const fields = (meta: SettingsGroup) =>
  Object.fromEntries(Object.entries(meta.options).map(([option, spec]) => [option, spec.field]));

/** Send a body to the group's update command, then read the state back. */
const change = (meta: SettingsGroup, id: number, body: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    yield* run(meta.update, { params: { id }, body }).pipe(notFoundAs(meta.resource, id));

    return yield* readSettings(meta, id);
  });

/** Turn switches on or off: the ones asked for, or the defaults. */
export const changeSettings = (meta: SettingsGroup, id: number, asked: Asked, on: boolean) =>
  change(meta, id, changeBody(fields(meta), chosen(asked, meta.defaults), on));

/** Set the values given (`--max-age 3600`); the rest are left alone. */
export const setSettings = (meta: SettingsGroup, id: number, given: Readonly<Record<string, unknown>>) =>
  change(meta, id, valuesBody(meta, given));

/** Send a fixed body (`rotate` sends `{ ResetToken: true }`), then read the state back. */
export const settingsAction = (meta: SettingsGroup, id: number, body: Readonly<Record<string, unknown>>) =>
  change(meta, id, body);
