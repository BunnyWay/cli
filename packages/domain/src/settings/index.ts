/**
 * The code behind every settings group. Each group is data: the overlay's
 * `settings`, spelled out by the generator as a business object in the IR
 * (`status`, `enable`, `disable`, `set`, fixed actions) with its switches and
 * values in `settings`. These handlers run any of them; no group has code of
 * its own.
 */
import type * as Ir from "@bunny.net/ir";
import type { Handlers } from "../kernel/from-ir.ts";
import { type SettingsGroup, settingsState, type ValueType } from "./model.ts";
import { changeSettings, readSettings, setSettings, settingsAction } from "./usecases.ts";

export * from "./model.ts";
export { changeSettings, readSettings, setSettings, settingsAction } from "./usecases.ts";

/** A value's type is its field in the `set` action, which the generator typed from the spec. */
const valueTypes = (object: Ir.BusinessObject): Readonly<Record<string, ValueType>> =>
  Object.fromEntries(
    (object.actions.find((action) => action.handler === "settings.set")?.fields ?? []).map((field) => [
      field.key,
      field.type as ValueType,
    ]),
  );

const group = (object: Ir.BusinessObject): SettingsGroup => {
  const settings = object.settings;
  if (!settings) throw new Error(`${object.path.join(" ")} uses a settings handler but has no settings`);
  const types = valueTypes(object);

  return {
    resource: object.singular,
    update: settings.update,
    read: settings.read,
    options: settings.options,
    defaults: settings.defaults,
    values: Object.fromEntries(
      Object.entries(settings.values ?? {}).map(([name, value]) => [name, { ...value, type: types[name] ?? "string" }]),
    ),
  };
};

/** The fixed body an action sends, from its `args` in the IR. */
const bodyOf = (args: Ir.ObjectAction["args"]): Readonly<Record<string, unknown>> => {
  const body = args?.body;
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
};

const stateSchema = (object: Ir.BusinessObject) => {
  const meta = group(object);

  return settingsState(
    Object.keys(meta.options),
    Object.fromEntries(
      Object.entries(meta.values).map(([name, value]) => [name, { type: value.type, names: value.enum?.names }]),
    ),
  );
};

export const handlers: Handlers = {
  outputs: { SettingsState: stateSchema },
  actions: {
    "settings.status": ({ object }, id) => readSettings(group(object), id),
    "settings.enable": ({ object }, id, input) => changeSettings(group(object), id, input, true),
    "settings.disable": ({ object }, id, input) => changeSettings(group(object), id, input, false),
    "settings.set": ({ object }, id, input) => setSettings(group(object), id, input),
    // `args` is the IR's fixed body for this action (`{ body: { ResetToken: true } }`), not input.
    "settings.send": ({ object, action }, id) => settingsAction(group(object), id, bodyOf(action.args)),
  },
};
