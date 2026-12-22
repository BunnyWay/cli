/** A settings group from the overlay, spelled out as a business object. */
import type { BusinessObject, JsonSchema, ObjectAction, ObjectField, Rule, StateSource } from "@bunny.net/ir";
import type { ResolvedObject, SettingsGroup } from "../../overlay/index.ts";
import { modelFieldsOf } from "../spec.ts";
import type { ObjectContext } from "./context.ts";

function sentence(text: string) {
  return `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
}

function singular(word: string) {
  return word.replace(/ies$/, "y").replace(/s$/, "");
}

/**
 * A settings group, checked against the spec and spelled out as a business object: `status`;
 * `enable` and `disable` for its switches; `set` for its values; its fixed actions. All run by
 * the generic `settings.*` handlers.
 */
export function settingsObject(
  [key, group]: [string, SettingsGroup],
  context: ObjectContext & { readonly objects: ReadonlyArray<ResolvedObject> },
): BusinessObject {
  const { commands, schemas } = context;
  const modelFields = (name: string) => modelFieldsOf(schemas, name);
  const where = `settings["${key}"]`;
  const update = commands.find((command) => command.id === group.update);
  const read = commands.find((command) => command.id === group.read);
  if (!update?.body) throw new Error(`${where}.update "${group.update}" is not a command with a body`);
  if (!read?.response?.model) throw new Error(`${where}.read "${group.read}" is not a command with a response model`);
  const bodyFields = new Map(update.body.fields.map((field) => [field.name, field]));
  const properties = (update.body.schema.properties ?? {}) as Record<string, JsonSchema>;
  const readFields = modelFields(read.response.model);
  const switches = Object.entries(group.options ?? {});
  const values = Object.entries(group.values ?? {});
  if (switches.length + values.length === 0) throw new Error(`${where} has no options or values`);
  for (const [name] of values) {
    if (group.options?.[name]) throw new Error(`${where}: "${name}" is both an option and a value`);
  }

  /** Where a setting's state is read: the field itself on `read`'s answer, or what `state` says. */
  const stateOf = (at: string, field: string, given: StateSource | undefined): StateSource => {
    const source = given ?? field;
    if (typeof source === "string") {
      if (!readFields.includes(source)) throw new Error(`${at}: ${read.response?.model} has no "${source}"; set state`);
    } else {
      const linked = commands.find((command) => command.id === source.command)?.response?.model;
      if (!readFields.includes(source.via)) throw new Error(`${at}: ${read.response?.model} has no "${source.via}"`);
      if (!linked || !modelFields(linked).includes(source.field)) {
        throw new Error(`${at}: ${source.command} doesn't return "${source.field}"`);
      }
    }
    return source;
  };

  const options = switches.map(([option, spec]) => {
    if (bodyFields.get(spec.field)?.type !== "boolean") {
      throw new Error(`${where}.options.${option}: "${spec.field}" is not a boolean in ${update.id}'s body`);
    }
    return [
      option,
      {
        field: spec.field,
        description: spec.description,
        state: stateOf(`${where}.options.${option}`, spec.field, spec.state),
      },
    ] as const;
  });

  // A value's type is its body field's: a number, a string, an integer enum's names, or a list of strings.
  const valueFields: Array<ObjectField> = [];
  const valueSpecs = values.map(([name, spec]) => {
    const at = `${where}.values.${name}`;
    const scalar = bodyFields.get(spec.field);
    const items = properties[spec.field]?.items as JsonSchema | undefined;
    const isList = !scalar && [properties[spec.field]?.type].flat().includes("array") && items?.type === "string";
    if (!scalar && !isList) {
      throw new Error(
        `${at}: "${spec.field}" isn't a value ${update.id}'s body takes (a number, string, enum or list)`,
      );
    }
    if (scalar?.type === "boolean") throw new Error(`${at}: "${spec.field}" is a boolean, so it's an option`);
    const enumeration =
      scalar?.enumNames && scalar.enum ? { values: scalar.enum.map(Number), names: [...scalar.enumNames] } : undefined;
    valueFields.push({
      key: name,
      flag: name,
      description: spec.description,
      ...(isList
        ? { type: "list" as const }
        : enumeration
          ? { type: "choice" as const, values: enumeration.names }
          : scalar?.enum
            ? { type: "choice" as const, values: scalar.enum.map(String) }
            : {
                type:
                  scalar?.type === "integer"
                    ? ("integer" as const)
                    : scalar?.type === "number"
                      ? ("number" as const)
                      : ("string" as const),
              }),
    });
    return [
      name,
      {
        field: spec.field,
        description: spec.description,
        state: stateOf(at, spec.field, spec.state),
        ...(enumeration ? { enum: enumeration } : {}),
      },
    ] as const;
  });

  for (const option of group.defaults ?? []) {
    if (!group.options?.[option]) throw new Error(`${where}.defaults names "${option}", which is not an option`);
  }
  for (const [action, spec] of Object.entries(group.actions ?? {})) {
    for (const field of Object.keys(spec.body)) {
      if (!(field in properties))
        throw new Error(`${where}.actions.${action} sends "${field}", which ${update.id}'s body doesn't have`);
    }
  }

  // The resource id is named after the resource, picked from the sibling list command: a business object's
  // name for it when one picks from the same list (`pull zone`), else the command's word (`library`).
  const list = commands.find((command) => command.id === update.id.replace(/\.update$/, ".list"));
  const owner = context.objects.find(
    (object) => object.id.choices && "from" in object.id.choices && object.id.choices.from === list?.id,
  );
  const resource = owner?.singular ?? singular(update.path[update.path.length - 2] as string);
  const pickable =
    list?.response?.model &&
    ["Id", "Name"].every((field) => modelFields(list.response?.model as string).includes(field));
  const defaults = group.defaults ?? options.map(([option]) => option);
  const output = "SettingsState";
  const flagList = (names: ReadonlyArray<string>) => names.map((name) => `--${name}`).join(", ");
  /** At least one of these flags: a rule as data, checked by every interface before anything is sent. */
  const atLeastOne = (fields: ReadonlyArray<ObjectField>, verb: string): Rule => ({
    when: fields.map((field) => ({ field: field.key, set: false })),
    message: `Say what to ${verb}: ${flagList(fields.map((field) => field.key))}`,
  });
  // With one switch there's nothing to choose, so no fields.
  const switchFields: Array<ObjectField> =
    options.length > 1
      ? options.map(([option, spec]) => ({ key: option, flag: option, type: "boolean", description: spec.description }))
      : [];
  const which =
    options.length > 1
      ? defaults.length > 0
        ? ` Without options: ${defaults.join(", ")}.`
        : ` Name at least one: ${flagList(options.map(([option]) => option))}.`
      : "";
  const change = (on: boolean): ObjectAction => ({
    name: on ? "enable" : "disable",
    summary: `Turn ${on ? "on" : "off"} ${group.noun}.${which}`,
    target: "one",
    readOnly: false,
    fields: switchFields,
    rules:
      switchFields.length > 0 && defaults.length === 0 ? [atLeastOne(switchFields, on ? "turn on" : "turn off")] : [],
    handler: on ? "settings.enable" : "settings.disable",
    output,
  });
  const set: ObjectAction = {
    name: "set",
    summary: `Change ${group.noun} settings: ${values.map(([name]) => name).join(", ")}. The rest are left alone.`,
    target: "one",
    readOnly: false,
    fields: valueFields,
    rules: [atLeastOne(valueFields, "change")],
    handler: "settings.set",
    output,
  };
  const actions: Array<ObjectAction> = [
    {
      name: "status",
      summary: `Show ${group.noun} settings`,
      target: "one",
      readOnly: true,
      fields: [],
      rules: [],
      handler: "settings.status",
      output,
    },
    ...(options.length > 0 ? [change(true), change(false)] : []),
    ...(values.length > 0 ? [set] : []),
    ...Object.entries(group.actions ?? {}).map(
      ([name, spec]): ObjectAction => ({
        name,
        summary: spec.summary,
        target: "one",
        readOnly: false,
        destructive: spec.destructive ?? false,
        fields: [],
        rules: [],
        handler: "settings.send",
        args: { body: spec.body },
        output,
      }),
    ),
  ];

  return {
    path: key.split(" "),
    singular: resource,
    description: `${sentence(group.noun)}: ${actions.map((action) => action.name).join(", ")}`,
    id: {
      name: resource.replaceAll(" ", "-"),
      // The resource's brand (`VideoLibraryId`, `PullZoneId`), so its id takes a name where the brand has a lookup.
      schema: update.params.find((param) => param.in === "path" && param.brand)?.brand ?? "PositiveId",
      ...(pickable && list ? { choices: { from: list.id, value: "Id", title: "Name" } } : {}),
    },
    actions,
    settings: {
      update: update.id,
      read: read.id,
      noun: group.noun,
      options: Object.fromEntries(options),
      defaults,
      ...(valueSpecs.length > 0 ? { values: Object.fromEntries(valueSpecs) } : {}),
    },
  };
}
