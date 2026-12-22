/**
 * The command reference, from the IR alone: one markdown page per command
 * group, plus one for what `bunny deploy` manages. It knows
 * nothing of the specs, the overlay, the CLI or the domain; that's the point.
 * A second front end (docs, another language's SDK, a different CLI) reads
 * the same document the CLI and MCP server do.
 *
 * Pure: `docs.ts` writes the pages, and a test checks they're current.
 */
import {
  type ApiMeta,
  type BusinessObject,
  type Capability,
  type Clause,
  type CommandMeta,
  type IdLookup,
  type Ir,
  linkedParam,
  type ObjectAction,
  type ObjectField,
  REMOTE_CAPABILITIES,
  type Rule,
  sectionsFor,
  shownBodyFields,
  toolName,
} from "@bunny.net/ir";

const cell = (text: string | undefined) => (text ?? "").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
const code = (text: string) => `\`${text}\``;
const table = (head: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>) =>
  rows.length === 0
    ? ""
    : [
        `| ${head.join(" | ")} |`,
        `| ${head.map(() => "---").join(" | ")} |`,
        ...rows.map((row) => `| ${row.join(" | ")} |`),
      ]
        .join("\n")
        .concat("\n");

/** Spec descriptions use headings of their own; in a page they'd break the outline. */
const prose = (text: string) => text.replace(/^#{1,6}\s+(.+)$/gm, "**$1**").trim();

const anchor = (path: ReadonlyArray<string>) => path.join("-");

// Commands ------------------------------------------------------------------

/** How many body properties have no flag of their own: they're set through `--body`. */
const hiddenNote = (command: CommandMeta) => {
  const total = Object.keys((command.body?.schema.properties ?? {}) as object).length;
  const hidden = total - shownBodyFields(command.body).length;

  return command.body?.common && hidden > 0
    ? `, which also sets the ${hidden} fields without a flag here (${code(`bunny schema ${command.path.join(" ")}`)} lists them)`
    : "";
};

/** Where a brand's names are, if people refer to one by name. */
const lookupOf = (ir: Ir, brand: string | undefined): IdLookup | undefined =>
  brand ? ir.operations.ids?.find((id) => id.name === brand)?.lookup : undefined;

/** An id parameter that takes a name too: `id or name (Domain)`. */
const idType = (ir: Ir, brand: string | undefined, type: string) => {
  const lookup = lookupOf(ir, brand);
  return lookup ? `id or name (${lookup.name})` : type;
};

/** What an id that takes a name says it does with one, and when it's left out. */
const idNotes = (ir: Ir, brand: string | undefined, name: string, sections: ReadonlyArray<string>) => {
  const lookup = lookupOf(ir, brand);
  const notes = [
    lookup
      ? `${code(name)} takes the ${lookup.noun}'s id or its ${code(lookup.name)}, looked up with ${code(`bunny ${lookup.from.replaceAll(".", " ")}`)}.`
      : undefined,
    sections.length > 0
      ? `Left out, it's the one ${code("bunny.jsonc")} links in ${sections.map(code).join(" or ")}${lookup ? ", else picked in a terminal" : ""}.`
      : lookup
        ? "Picked in a terminal when left out."
        : undefined,
  ].filter(Boolean);
  return notes.length > 0 ? [notes.join(" "), ""] : [];
};

const commandSection = (command: CommandMeta, ir: Ir) => {
  const api: ApiMeta | undefined = ir.operations.apis?.[command.client];
  const positionals = command.params.filter((param) => param.in === "path" && !param.detached);
  const linked = linkedParam(ir.objects, command);
  const usage = [
    "bunny",
    ...command.path,
    ...positionals.map((param) => (param === linked ? `[${param.name}]` : `<${param.name}>`)),
  ].join(" ");
  const hints = [command.readOnly ? "read-only" : undefined, command.destructive ? "destructive" : undefined].filter(
    Boolean,
  );
  const typeOf = (field: {
    readonly type: string;
    readonly enumNames?: ReadonlyArray<string>;
    readonly enum?: ReadonlyArray<string | number>;
  }) => (field.enumNames ? field.enumNames.join(", ") : field.enum ? field.enum.join(", ") : field.type);
  const rows = [
    ...positionals.map((param) => [
      code(param === linked ? `[${param.name}]` : `<${param.name}>`),
      idType(ir, param.brand, typeOf(param)),
      param === linked ? "" : "yes",
      cell(param.description),
    ]),
    ...command.params
      .filter((param) => param.in === "query" || param.detached)
      .map((param) => [
        param.negation ? `${code(`--${param.flag}`)} / ${code(`--${param.negation}`)}` : code(`--${param.flag}`),
        cell(typeOf(param)),
        param.required ? "yes" : "",
        cell(param.description),
      ]),
    ...shownBodyFields(command.body).map((field) => [
      // A field named for the negative is turned off by its opposite: `--disable-cookies` / `--enable-cookies`.
      field.negation ? `${code(`--${field.flag}`)} / ${code(`--${field.negation}`)}` : code(`--${field.flag}`),
      cell(typeOf(field)),
      field.required ? "yes" : "",
      cell(field.description),
    ]),
  ];

  return [
    `### ${code(usage)}`,
    "",
    command.summary,
    "",
    ...(command.description && command.description !== command.summary ? [prose(command.description), ""] : []),
    `${code(`${command.method} ${command.httpPath}`)} · MCP tool ${code(command.tool)}${hints.length ? ` · ${hints.join(", ")}` : ""}`,
    "",
    ...(rows.length ? [table(["Argument", "Type", "Required", "Description"], rows)] : []),
    ...positionals.flatMap((param) =>
      lookupOf(ir, param.brand) || param === linked
        ? idNotes(
            ir,
            param.brand,
            param === linked ? `[${param.name}]` : `<${param.name}>`,
            param === linked ? sectionsFor(ir.objects, param.brand) : [],
          )
        : [],
    ),
    ...(command.body?.contentType
      ? [`Sends a file's contents (${code(command.body.contentType)}) with ${code("--file")}.`, ""]
      : command.body
        ? [
            `Takes the whole body as JSON with ${code("--body")}${command.body.required ? " (required)" : ""}${hiddenNote(command)}.`,
            "",
          ]
        : []),
    ...(api?.key && !command.anonymous
      ? [
          `Sent with ${api.key.description}, read with your account key from ${code(`bunny ${api.key.from.replaceAll(".", " ")}`)} by ${code(`<${api.key.param}>`)}.`,
          "",
        ]
      : []),
    ...(command.anonymous ? ["Public: sent without a key.", ""] : []),
    ...(command.view?.length ? [`Shows by default: ${command.view.map(code).join(", ")}.`, ""] : []),
  ].join("\n");
};

// Business objects ----------------------------------------------------------

const clause = (each: Clause) =>
  "set" in each
    ? `${code(each.field)} is ${each.set ? "given" : "not given"}`
    : "equals" in each
      ? `${code(each.field)} is ${code(JSON.stringify(each.equals))}`
      : `${code(each.field)} isn't ${code(JSON.stringify(each.notEquals))}`;

const rule = (each: Rule) =>
  "handler" in each
    ? `checked in code (${code(each.handler)})`
    : `"${each.message}" when ${each.when.map(clause).join(" and ")}`;

const fieldType = (field: ObjectField) =>
  field.local
    ? `local ${field.local} (read by the CLI)`
    : field.values
      ? field.values.join(", ")
      : field.pattern
        ? `${field.type} matching ${code(field.pattern.regex)}`
        : field.type;

const question = (field: ObjectField) => {
  const ask = field.ask;
  if (!ask) return "";
  const choices = !ask.choices
    ? ""
    : "fixed" in ask.choices
      ? `: ${ask.choices.fixed.map((choice) => choice.title).join(", ")}`
      : "from" in ask.choices
        ? `, picked from ${code(`bunny ${ask.choices.from.replace(/\./g, " ")}`)}`
        : `, choices worked out in code (${code(ask.choices.handler)})`;

  return cell(`"${ask.message}"${choices}${ask.when ? ` (when ${ask.when.map(clause).join(" and ")})` : ""}`);
};

/** What each capability an action needs means, for its reference entry. */
const NEEDS: Readonly<Record<Capability, string>> = {
  "local-files": "reads files from disk",
  process: "runs programs",
  git: "reads or makes a git repository",
  browser: "opens a browser",
  probe: "reads what a public URL answers",
  workspace: "reads and writes files in the working directory",
  sql: "runs SQL on a database, with a short-lived token it makes",
  terminal: "takes over your terminal for a session in a running container",
  web: "calls an HTTP API outside the catalogue",
  remote: "runs commands and copies files in a sandbox over SSH",
  vault: "reads or saves connections to other services on this machine (the OS keychain, or a file only you can read)",
  studio: "serves a web page over a database on this machine, with a short-lived token it makes",
};

const actionSection = (ir: Ir, object: BusinessObject, action: ObjectAction, replaced: string | undefined) => {
  const lookup = lookupOf(ir, object.id.schema);
  // An object without a section of its own (a settings group) takes the id a section linking its brand holds.
  const idSections = object.section ? [object.section] : sectionsFor(ir.objects, object.id.schema);
  const positionals = action.fields.filter((field) => field.positional);
  const idFlag = action.target === "one" && positionals.length > 0;
  const usage = [
    "bunny",
    ...object.path,
    action.name,
    ...(action.target === "one" ? [idFlag ? `[--${object.id.name} <id>]` : `[${object.id.name}]`] : []),
    ...positionals.map((field) => (field.required ? `<${field.flag}>` : `[${field.flag}]`)),
    ...(action.session?.argument ? [`[${action.session.argument}]`] : []),
  ].join(" ");
  const needs = action.needs ?? [];
  const cliOnly = needs.filter((need) => !REMOTE_CAPABILITIES.includes(need));
  const tool = toolName([...object.path, action.name]);
  const hints = [action.readOnly ? "read-only" : undefined, action.destructive ? "destructive" : undefined].filter(
    Boolean,
  );
  const rows = action.fields.map((field) => [
    `${code(field.positional ? `<${field.flag}>` : `--${field.flag}`)}${field.short ? `, ${code(`-${field.short}`)}` : ""}`,
    cell(fieldType(field)),
    field.required ? "yes" : "",
    cell(
      [
        field.description,
        field.env ? `Default: ${field.env.map((name) => code(`$${name}`)).join(" or ")} (CLI only)` : "",
        field.secret ? "A credential: never printed or saved" : "",
      ]
        .filter(Boolean)
        .join(". "),
    ),
    question(field),
  ]);

  return [
    `### ${code(usage)}`,
    "",
    `${action.summary}.`,
    "",
    `Business object: ${object.singular}. ${cliOnly.length > 0 ? `CLI only: it needs ${cliOnly.map(code).join(", ")}, so no MCP tool` : `MCP tool ${code(tool)}`}${hints.length ? ` · ${hints.join(", ")}` : ""}. Runs ${code(action.handler)}, returns ${code(action.output)}.${replaced ? ` Stands in for the generated ${code(replaced)}.` : ""}`,
    "",
    ...(needs.length > 0
      ? [`Needs from this machine: ${needs.map((need) => `${code(need)} (${NEEDS[need]})`).join(", ")}.`, ""]
      : []),
    ...(action.target === "one"
      ? [
          `${code(idFlag ? `--${object.id.name}` : `[${object.id.name}]`)}: the ${object.singular}'s id${lookup ? ` or its ${code(lookup.name)}, looked up with ${code(`bunny ${lookup.from.replaceAll(".", " ")}`)}` : ""}. ${idSections.length > 0 ? `Left out, it's the one ${code("bunny.jsonc")} links in ${idSections.map(code).join(" or ")}, else asked for in a terminal.` : "Asked for in a terminal when left out."}`,
          "",
        ]
      : []),
    ...(action.byAddress
      ? [
          `Or give its address: ${code("--url")}, and ${code("--token")} (else a token is made for the run). With no id or address given, a ${code(".env")} here or above that sets ${code("BUNNY_DATABASE_URL")} (and ${code("BUNNY_DATABASE_AUTH_TOKEN")}) comes before ${code("bunny.jsonc")}.`,
          "",
        ]
      : []),
    ...(action.session
      ? [
          `${action.session.argument ? `${code(`[${action.session.argument}]`)} is ${code(`--${action.session.field}`)} as an argument. ` : ""}At a terminal without one, it's asked for again and again until ${(action.session.quit ?? []).map(code).join(" or ")}${action.session.quit ? " or " : ""}Ctrl+D.`,
          "",
        ]
      : []),
    ...(action.link && object.section
      ? [
          `Links the project to the result in ${code("bunny.jsonc")}'s ${code(object.section)} (${code("--no-link")} to skip).`,
          "",
        ]
      : []),
    ...(action.confirms
      ? [
          `Asks before it changes anything; ${code("--force")} goes ahead without asking, and is required without a terminal or with ${code("--output json")}.`,
          "",
        ]
      : []),
    ...(action.offers
      ? [
          `Without an id, a terminal also offers to make one (${code(`bunny ${action.offers.replace(/\./g, " ")}`)}).`,
          "",
        ]
      : []),
    ...(action.unlink && object.section
      ? [`Drops the project's link to it from ${code("bunny.jsonc")}'s ${code(object.section)} once it's gone.`, ""]
      : []),
    ...(rows.length ? [table(["Flag", "Type", "Required", "Description", "Asked in a terminal"], rows)] : []),
    ...(action.rules.length
      ? ["Checked before anything is sent:", "", ...action.rules.map((each) => `- ${rule(each)}`), ""]
      : []),
    ...(action.secrets?.length ? [`Agents don't see: ${action.secrets.map(code).join(", ")}.`, ""] : []),
    ...(action.env
      ? [
          `${code("--save-env")} offers:`,
          "",
          table(
            ["Variable", "From"],
            Object.entries(action.env).map(([name, path]) => [code(name), code(path)]),
          ),
        ]
      : []),
  ].join("\n");
};

// Pages ---------------------------------------------------------------------

interface Entry {
  readonly path: ReadonlyArray<string>;
  readonly section: string;
}

/**
 * What the CLI mounts: every command, and every business-object action
 * unless a generated command already has its path and the object doesn't
 * say it replaces it.
 */
const entries = (ir: Ir): ReadonlyArray<Entry> => {
  const byPath = new Map(ir.operations.commands.map((command) => [command.path.join(" "), command]));
  const replaced = new Set(ir.objects.flatMap((object) => Object.values(object.replaces ?? {})));
  const commands = ir.operations.commands
    .filter((command) => !replaced.has(command.id))
    .map((command) => ({ path: command.path, section: commandSection(command, ir) }));
  const actions = ir.objects.flatMap((object) =>
    object.actions.flatMap((action) => {
      const path = [...object.path, action.name];
      const generated = byPath.get(path.join(" "));
      const replaces = object.replaces?.[action.name];
      if (generated && generated.id !== replaces) return [];

      return [{ path, section: actionSection(ir, object, action, replaces) }];
    }),
  );

  return [...commands, ...actions].sort((a, b) => a.path.join(" ").localeCompare(b.path.join(" ")));
};

const HEADER = "<!-- @generated by generator/docs.ts from the IR (packages/ir/src/generated/ir.json). Do not edit. -->";

const groupPage = (ir: Ir, group: { readonly name: string; readonly description: string }) => {
  const mine = entries(ir).filter((entry) => entry.path[0] === group.name);
  const sections = Object.entries(ir.operations.sections).filter(([path]) => path.split(" ")[0] === group.name);

  return [
    HEADER,
    "",
    `# ${code(`bunny ${group.name}`)}`,
    "",
    `${group.description}.`,
    "",
    ...sections.map(([path, text]) => `- ${code(`bunny ${path}`)}: ${text}`),
    ...(sections.length ? [""] : []),
    ...mine.map((entry) => `- [${code(`bunny ${entry.path.join(" ")}`)}](#${anchor(entry.path)})`),
    "",
    ...mine.flatMap((entry) => [`<a id="${anchor(entry.path)}"></a>`, "", entry.section]),
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd()
    .concat("\n");
};

/** What `bunny deploy` manages: each business object with a `deploy` block, as its bunny.jsonc section. */
const deployPage = (ir: Ir) => {
  const deployable = ir.objects
    .flatMap((object) => (object.deploy ? [{ object, deploy: object.deploy }] : []))
    .sort((a, b) => a.deploy.order - b.deploy.order);
  const links = deployable.flatMap(({ deploy }) =>
    deploy.fields.flatMap((field) =>
      field.link
        ? [
            `${code(`${deploy.section}.<name>.${field.key}`)} → ${code(`${field.link.section}.<name>.${field.link.output}`)}`,
          ]
        : [],
    ),
  );
  const command = (object: BusinessObject, action: string | undefined) =>
    action === undefined ? undefined : code(`${[...object.path, action].join(" ")}`);
  // The sections as a graph: an arrow for each key that names another section's entry,
  // and the outputs any entry can read with ${...}. Deploy makes what's pointed at first.
  const graph = [
    "```mermaid",
    "flowchart LR",
    ...deployable.map(
      ({ deploy }) =>
        `  ${deploy.section}["${deploy.section}<br/>outputs: ${[...Object.keys(deploy.outputs), ...Object.keys(deploy.generated ?? {}).map((each) => `${each} (made on use)`)].join(", ")}"]`,
    ),
    ...deployable.flatMap(({ deploy }) =>
      deploy.fields.flatMap((field) =>
        field.link ? [`  ${deploy.section} -->|"${field.key}"| ${field.link.section}`] : [],
      ),
    ),
    "```",
  ];

  return [
    HEADER,
    "",
    "# Deploy",
    "",
    `What ${code("bunny deploy")} manages from ${code("bunny.jsonc")}: one section per business object, with the keys it takes, how they link to other entries, and the outputs other entries can reference as \`\${section.name.output}\`. Each key is a field of the object's own ${code("create")} or ${code("update")} action: a key only ${code("create")} takes can't change once the object exists.`,
    "",
    ...(links.length
      ? [
          "Links between entries, and the outputs each section offers. An entry is made after the entries it links to:",
          "",
          ...graph,
          "",
          ...links.map((link) => `- ${link}`),
          "",
        ]
      : []),
    ...deployable.flatMap(({ object, deploy }) => {
      const action = (name: string | undefined) => object.actions.find((each) => each.name === name);
      const create = action(deploy.create);
      const update = action(deploy.update);
      const meta = (input: string) =>
        create?.fields.find((field) => field.key === input) ?? update?.fields.find((field) => field.key === input);
      return [
        `## ${code(deploy.section)}`,
        "",
        `${object.description}, as the ${object.singular} business object (${code(object.path.join(" "))}). Read with ${code(deploy.read)} as ${code(deploy.document)}, made with its ${command(object, deploy.create)} action${deploy.update ? `, changed with ${command(object, deploy.update)}` : ""}.`,
        "",
        table(
          ["Key", "Type", "Required", "Can change", "Description"],
          [
            [
              code("id"),
              object.id.schema,
              "",
              "",
              "The object's id. Left out, deploy creates it and writes the new id here",
            ],
            [code("name"), "string", "", "no", "Defaults to the project name, key and environment, joined with -"],
            ...deploy.fields.map((field) => {
              const fed = meta(field.input);
              const changes = !update?.fields.some((each) => each.key === field.input)
                ? "no"
                : field.merge === "grow" || field.merge === "add"
                  ? "add only"
                  : "yes";
              const notes = [
                // A link names an entry; the action field it fills takes that entry's id.
                field.link ? `The name of a ${code(field.link.section)} entry` : fed?.description,
                fed?.local ? "A file path: its contents are sent" : "",
                field.secret ? "Write-only: compared by name, and never a value in bunny.jsonc" : "",
                field.late ? "May reference entries made later" : "",
              ];
              return [
                code(field.key),
                cell(fed ? (field.link ? "string" : fed.local ? "file" : fieldType(fed)) : ""),
                create?.fields.some((each) => each.key === field.input && each.required) ? "yes" : "",
                changes,
                cell(notes.filter(Boolean).join(". ")),
              ];
            }),
          ],
        ),
        `Outputs: ${[...Object.keys(deploy.outputs), ...Object.keys(deploy.generated ?? {})].map(code).join(", ")}.`,
        "",
      ];
    }),
  ]
    .join("\n")
    .trimEnd()
    .concat("\n");
};

const indexPage = (ir: Ir) =>
  [
    HEADER,
    "",
    "# Command reference",
    "",
    `Generated from IR v${ir.irVersion} (${ir.spec.version}). Every command, business-object action and deploy section, read from the IR alone.`,
    "",
    table(
      ["Group", "What it does", "Commands"],
      pageGroups(ir).map((group) => [
        `[${code(`bunny ${group.name}`)}](${group.name}.md)`,
        cell(group.description),
        String(entries(ir).filter((entry) => entry.path[0] === group.name).length),
      ]),
    ),
    `Plus [deploy](deploy.md): what ${code("bunny.jsonc")} can declare.`,
    "",
  ].join("\n");

/** API groups, plus business objects at a root of their own (`sites`), which no operation group has. */
const pageGroups = (ir: Ir) => [
  ...ir.operations.groups,
  ...ir.objects
    .filter(
      (object) => object.path.length === 1 && !ir.operations.groups.some((group) => group.name === object.path[0]),
    )
    .map((object) => ({ name: object.path[0] as string, description: object.description })),
];

/** Every page, by file name under docs/reference. */
export const renderReference = (ir: Ir): Readonly<Record<string, string>> => ({
  "README.md": indexPage(ir),
  "deploy.md": deployPage(ir),
  ...Object.fromEntries(pageGroups(ir).map((group) => [`${group.name}.md`, groupPage(ir, group)])),
});
