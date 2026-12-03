import type { Scenario } from "../harness/scenario.ts";
import { wantsJson } from "../harness/snapshot.ts";
import { createScenarios } from "./create.ts";
import { deleteScenarios } from "./delete.ts";
import { deployScenarios } from "./deploy.ts";
import { deploymentsScenarios } from "./deployments.ts";
import { domainsScenarios } from "./domains.ts";
import { envScenarios } from "./env.ts";
import { helpScenarios } from "./help.ts";
import { initScenarios } from "./init.ts";
import { linkScenarios } from "./link.ts";
import { listScenarios } from "./list.ts";
import { outsideScenarios } from "./outside.ts";
import { showScenarios } from "./show.ts";
import { statsScenarios } from "./stats.ts";
import { writeCommandScenarios } from "./write-commands.ts";

const TABLE: Scenario[] = [
  ...listScenarios,
  ...showScenarios,
  ...linkScenarios,
  ...deleteScenarios,
  ...deployScenarios,
  ...deploymentsScenarios,
  ...statsScenarios,
  ...envScenarios,
  ...writeCommandScenarios,
  ...createScenarios,
  ...initScenarios,
  ...domainsScenarios,
  ...helpScenarios,
  ...outsideScenarios,
];

/**
 * Scenarios of `bunny scripts` under `--output json` whose output holds no
 * key the family writes: an empty list, or a usage error, which the CLI's
 * shared code prints.
 */
const NO_KEY_OF_THE_FAMILY: ReadonlyArray<string> = [
  "list/empty-json",
  "deployments-list/empty-json",
  "env-list/empty-json",
  "env-pull/linked-gamma-empty-json",
  "help/scripts-unknown-flag-json",
];

/**
 * D29 is declared here and not scenario by scenario: every document and
 * every error document of the family changed its keys at once, so the rule
 * is the family's, with the exceptions named above.
 */
const withPascalKeys = (scenario: Scenario): Scenario =>
  scenario.args[0] === "scripts" &&
  wantsJson(scenario.args) &&
  !NO_KEY_OF_THE_FAMILY.includes(scenario.id)
    ? { ...scenario, declared: [...(scenario.declared ?? []), "D29"] }
    : scenario;

/** Every scenario, in one table that outlives the migration. */
export const SCENARIOS: Scenario[] = TABLE.map(withPascalKeys);
