/**
 * The commands, read from the merged spec: one per operation the overlay
 * doesn't hide, with its flags, body and response, and the generated client
 * method that runs it. Named by the overlay, or from its summary behind the
 * naming gate.
 */
import {
  type BodyMeta,
  type CommandMeta,
  type FieldMeta,
  type GroupMeta,
  type ParamMeta,
  toolName,
} from "@bunny.net/ir";
import {
  checkBodyFields,
  checkDuplicateCommand,
  checkFlagClashes,
  checkFlagRenames,
  checkGroup,
  namingGate,
  RESERVED_FLAGS,
} from "./checks/commands.ts";
import { checkViews, fail, HTTP_METHODS, type Operation, type Schema, type Spec } from "./checks/spec.ts";
import type { Method } from "./emit/operations.ts";
import { commandPath, type Derived, kebab, lowerFirst, namingProblems, negationOf, upperFirst } from "./naming.ts";
import {
  bodyFields,
  commands as commandOverlay,
  flags as flagOverlay,
  groups as groupOverlay,
  hidden,
  prompts,
  tagOwners,
  undeclaredBodies,
  undeclaredNulls,
  undeclaredRequestBodies,
  unnamed,
  views,
} from "./overlay/index.ts";
import { toResponse } from "./responses.ts";
import type { SchemaReader } from "./schemas.ts";
import { CLIENT_SPECS, hasClient, type Loaded } from "./specs.ts";

/** What reading the commands found. */
export interface Read {
  /** In spec order, with their final flags: sorted once the rest of the overlay has had its say. */
  readonly commands: Array<CommandMeta>;
  /** The commands a generated client runs, by id. */
  readonly methods: ReadonlyArray<Method>;
  /** By name. */
  readonly groups: ReadonlyArray<GroupMeta>;
  /** Commands whose spec declares a request body, so `undeclaredRequestBodies` can't name them. */
  readonly declaredBodies: ReadonlySet<string>;
  /** Printed once generation succeeds. */
  readonly messages: ReadonlyArray<string>;
}

/** Every command the spec has, failing on the first problem. `loaded` says which APIs need no key. */
export function readCommands(spec: Spec, loaded: ReadonlyArray<Loaded>, reader: SchemaReader): Read {
  const patchedModels = new Set(undeclaredNulls.map((entry) => entry.split(".")[0]));
  fail(checkViews(spec.components.schemas, views));

  const groupsByName = new Map<string, GroupMeta>();
  /** Operations named from their summary, for the naming gate below. */
  const derived: Array<Derived> = [];
  const commands: CommandMeta[] = [];
  const methods: Array<Method> = [];
  /** Commands whose spec declares a request body, so `undeclaredRequestBodies` can't name them. */
  const declaredBodies = new Set<string>();
  const messages: Array<string> = [];

  for (const [httpPath, item] of Object.entries(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation || hidden.has(operation.operationId)) {
        continue;
      }
      const tag = operation.tags?.[0] ?? "Other";
      const group = groupOverlay[tag] ?? { name: kebab(tag), description: tag };
      groupsByName.set(group.name, groupMeta(group, groupsByName.get(group.name)));

      const params: ParamMeta[] = (operation.parameters ?? [])
        .filter((param) => param.in === "path" || param.in === "query")
        .flatMap((param) => {
          const field = reader.toField(
            param.name,
            param.schema ?? {},
            param.in === "path" || !!param.required,
            param.description,
          );

          // A path parameter the URL template doesn't use (a spec bug) becomes an optional flag sent as null.
          const detached = param.in === "path" && !httpPath.includes(`{${param.name}}`);

          return field
            ? [{ ...field, in: param.in as "path" | "query", ...(detached ? { required: false, detached: true } : {}) }]
            : [];
        });
      const { path, named } = commandPath(operation, group.name, commandOverlay[operation.operationId]);
      if (!named) derived.push({ operationId: operation.operationId, tag, path, owner: tagOwners[tag] });
      const id = path.join(".");
      if (operation.requestBody) declaredBodies.add(id);
      const body = toBody(id, operation, new Set(params.map((param) => param.flag)), tagOwners[tag] ?? "", reader);
      const response = toResponse(operation, reader, patchedModels);
      fail(checkDuplicateCommand(commands, path, operation.operationId));

      const pascal = operation.operationId.replace(/_/g, "");
      const client = operation["x-client"] ?? "core";
      // Only APIs without a generated client say this: the generic executor needs to know not to send a key.
      const anonymous =
        !hasClient(client) &&
        (operation.security
          ? operation.security.length === 0
          : !loaded.find((each) => each.client === client)?.spec.security?.length);
      const tool = toolName(path);
      commands.push({
        id,
        path: [...path],
        tool,
        operationId: operation.operationId,
        client,
        method: method.toUpperCase(),
        httpPath,
        summary: operation.summary ?? path.join(" "),
        description: operation.description?.trim() || undefined,
        group: group.name,
        readOnly: method === "get",
        // Every delete; the overlay's `destructive` adds what else destroys or invalidates something.
        destructive: method === "delete",
        params,
        body,
        response,
        view: response?.model ? views[response.model] : undefined,
        ...(undeclaredBodies.includes(id) ? { undeclaredBody: true } : {}),
        ...(anonymous ? { anonymous: true } : {}),
        ...(operation["x-server"] ? { server: operation["x-server"] } : {}),
      });
      if (!hasClient(client)) continue;
      const namespace = upperFirst(client);
      const typeName = upperFirst(pascal);
      const exportsInputs = !CLIENT_SPECS.find((each) => each.client === client)?.noInputTypes;
      methods.push({
        id,
        client,
        method: lowerFirst(pascal),
        inputType:
          params.length > 0 || body
            ? exportsInputs
              ? `${namespace}.${typeName}Input`
              : `Parameters<${namespace}Client["${lowerFirst(pascal)}"]>[0]`
            : undefined,
        // Each 2xx answer's Schema, as the client exports it: `Core.StorageZonePublicIndexResponseStatus200`.
        successes: Object.keys(operation.responses ?? {})
          .filter((status) => /^2\d\d$/.test(status))
          .map((status) => `${namespace}.${typeName}ResponseStatus${status}`),
      });
    }
  }
  fail(namingGate(namingProblems(derived, unnamed, new Set(Object.keys(commandOverlay)))));
  if (unnamed.size > 0) {
    const byFile = Map.groupBy(unnamed, ([, file]) => file);
    messages.push(
      `Unnamed commands (allowlisted, named from their summary): ${unnamed.size}\n${[...byFile]
        .map(([file, entries]) => `  ${file}: ${entries.map(([id]) => id).join(", ")}`)
        .join("\n")}`,
    );
  }
  finishFlags(commands);
  methods.sort((a, b) => a.id.localeCompare(b.id));

  return {
    commands,
    methods,
    groups: [...groupsByName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    declaredBodies,
    messages,
  };
}

function toBody(
  id: string,
  operation: Operation,
  taken: ReadonlySet<string>,
  owner: string,
  reader: SchemaReader,
): BodyMeta | undefined {
  // A body the spec leaves out (a spec bug): the content type the overlay says, sent as a file's contents.
  const undeclared = undeclaredRequestBodies[id];
  if (undeclared && !operation.requestBody) {
    return {
      required: true,
      schema: { type: "string", description: "The file's contents" },
      fields: [],
      contentType: undeclared,
    };
  }
  const content = operation.requestBody?.content["application/json"];
  // A file's bytes (a video upload). Only the generic executor sends one: no generated client takes it yet.
  const binary = operation.requestBody?.content["application/octet-stream"];
  if (!content && binary && !hasClient(operation["x-client"] ?? "core")) {
    return {
      required: operation.requestBody?.required ?? true,
      schema: { type: "string", description: "The file's contents" },
      fields: [],
      contentType: "application/octet-stream",
    };
  }
  if (!content) {
    return undefined;
  }
  const resolved = reader.resolve(content.schema);
  const required = new Set((resolved.required as string[] | undefined) ?? []);
  const properties = (resolved.properties as Record<string, Schema> | undefined) ?? {};
  const fields = Object.entries(properties)
    .map(([name, schema]) => reader.toField(name, schema, required.has(name)))
    .filter((field): field is FieldMeta => field !== undefined && field.type !== "array" && !taken.has(field.flag));

  const common = bodyFields[id];
  fail(checkBodyFields({ id, properties, required, common, owner, ask: prompts[id]?.ask ?? [] }));

  const enums = reader.collectEnums(content.schema);

  return {
    required: operation.requestBody?.required ?? false,
    schema: reader.toJsonSchema(content.schema),
    fields,
    common,
    enums: Object.keys(enums).length > 0 ? enums : undefined,
  };
}

/**
 * A group as the IR has it, with where a person reads about it: tags that
 * share a group share its docs and dashboard page, so two that disagree fail.
 */
function groupMeta(group: GroupMeta, before: GroupMeta | undefined): GroupMeta {
  fail(checkGroup(group, before));
  return {
    name: group.name,
    description: group.description,
    ...(group.docs !== undefined ? { docs: group.docs } : {}),
    ...(group.dashboard !== undefined ? { dashboard: group.dashboard } : {}),
  };
}

/**
 * The overlay's flag renames, then each boolean's negation. Fails on a rename the
 * commands don't have, or two flags of a command that clash.
 */
function finishFlags(commands: Array<CommandMeta>): void {
  fail(checkFlagRenames(commands, flagOverlay));
  for (const [id, renames] of Object.entries(flagOverlay)) {
    const index = commands.findIndex((each) => each.id === id);
    const command = commands[index] as CommandMeta;
    const rename = <F extends { readonly name: string; readonly flag: string }>(field: F): F =>
      renames[field.name] ? { ...field, flag: renames[field.name] as string } : field;
    commands[index] = {
      ...command,
      params: command.params.map(rename),
      ...(command.body ? { body: { ...command.body, fields: command.body.fields.map(rename) } } : {}),
    };
  }
  fail(checkFlagClashes(commands));
  // A boolean named for the negative (`DisableCookies`) is turned off by its opposite (`--enable-cookies`),
  // not `--no-disable-cookies`; when the opposite is already a flag of the command, `--no-` it is.
  commands.forEach((command, index) => {
    const taken = new Set([
      ...RESERVED_FLAGS,
      ...command.params.map((param) => param.flag),
      ...(command.body?.fields ?? []).map((field) => field.flag),
    ]);
    const negate = <F extends FieldMeta>(field: F): F => {
      const negation = field.type === "boolean" ? negationOf(field.flag, taken) : undefined;
      return negation ? { ...field, negation } : field;
    };
    commands[index] = {
      ...command,
      params: command.params.map(negate),
      ...(command.body ? { body: { ...command.body, fields: command.body.fields.map(negate) } } : {}),
    };
  });
}
