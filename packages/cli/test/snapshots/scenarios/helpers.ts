import type { FakeApi, Fault } from "@bunny.net/scripting/testing";
import { IDS } from "@bunny.net/scripting/testing";
import type { TemplateSpec } from "../harness/sandbox.ts";
import type { Scenario } from "../harness/scenario.ts";

type Extra = Omit<Partial<Scenario>, "id" | "harness" | "args" | "pins">;

const words = (args: string | string[]): string[] =>
  typeof args === "string" ? args.split(" ").filter(Boolean) : args;

/** A run as a process with no terminal: every prompt is refused. */
export function spawned(
  id: string,
  args: string | string[],
  pins: string,
  extra: Extra = {},
): Scenario {
  return { id, harness: "spawned", args: words(args), pins, ...extra };
}

/** A run in the test process, at a stubbed terminal, with injected answers. */
export function atTerminal(
  id: string,
  args: string | string[],
  answers: unknown[],
  pins: string,
  extra: Extra = {},
): Scenario {
  return {
    id,
    harness: "in-process",
    args: words(args),
    pins,
    terminal: true,
    answers,
    ...extra,
  };
}

export const ALPHA = String(IDS.alpha);
export const BETA = String(IDS.beta);
export const GAMMA = String(IDS.gamma);
export const DELTA = String(IDS.delta);
export const MISSING = String(IDS.missing);

/** A project directory linked to a script. */
export function linkedTo(
  id: number,
  name: string,
  scriptType = 1,
): Record<string, { content: string; mode: number }> {
  return {
    ".bunny/script.json": {
      content: `${JSON.stringify({ id, name, scriptType }, null, 2)}\n`,
      mode: 0o600,
    },
  };
}

export const LINKED_ALPHA = linkedTo(IDS.alpha, "alpha-standalone");
export const LINKED_GAMMA = linkedTo(IDS.gamma, "gamma-bare");

export function fault(...faults: Fault[]): (fake: FakeApi) => void {
  return (fake) => {
    fake.faults.push(...faults);
  };
}

/** What the picker hands back: the list item the user chose. */
export const pick = (id: number, name: string) => ({ Id: id, Name: name });
export const PICK_ALPHA = pick(IDS.alpha, "alpha-standalone");
export const PICK_GAMMA = pick(IDS.gamma, "gamma-bare");

/**
 * The `bunny.jsonc` `bunny scripts init --name my-script --type standalone`
 * writes, as `init/defaults` records it: the seed of the scenarios that run
 * a command in a project `init` made. `harness.test.ts` holds it to that
 * snapshot, so it cannot go stale.
 */
export const INIT_DEFAULTS_CONFIG =
  '{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  "version": "2026-05-11",\n  "scripts": {\n    "name": "my-script",\n    "type": "standalone"\n  }\n}\n';

/**
 * The `bunny.jsonc` `bunny scripts link --id 1001` makes, as `link/by-id`
 * records it: the seed of the scenario that runs a command in a directory
 * `link` recorded. `harness.test.ts` holds it to that snapshot, so it
 * cannot go stale.
 */
export const LINK_BY_ID_CONFIG =
  '{\n  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",\n  "version": "2026-05-11",\n  "scripts": {\n    "id": 1001,\n    "name": "alpha-standalone",\n    "type": "standalone"\n  }\n}\n';

export const TEMPLATE: TemplateSpec = {
  files: {
    "package.json": '{ "name": "template", "scripts": {} }\n',
    "src/main.ts": "export default {};\n",
    ".github/workflows/deploy.yml": "name: deploy\n",
    ".changeset/config.json": "{}\n",
    ".gitignore": "node_modules\n",
  },
};

export const TEMPLATE_WITHOUT_PACKAGE: TemplateSpec = {
  files: { "src/main.ts": "export default {};\n" },
};

/** The catalogue templates `init` knows, served from the sandbox. */
export const CATALOGUE = {
  "es-empty-script": TEMPLATE,
  "es-return-json": TEMPLATE,
  "es-simple-middleware": TEMPLATE,
};

/** The API's answer to the creation of a script, in place of the fake's own. */
export const creation = (answer: {
  status: number;
  body: unknown;
  contentType?: string;
}) => fault({ method: "POST", path: "/compute/script", ...answer });
