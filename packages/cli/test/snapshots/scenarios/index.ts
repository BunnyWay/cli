import type { Scenario } from "../harness/scenario.ts";
import { configFlagScenarios } from "./config-flag.ts";
import { createScenarios } from "./create.ts";
import { deleteScenarios } from "./delete.ts";
import { deployScenarios } from "./deploy.ts";
import { deployAssetsScenarios } from "./deploy-assets.ts";
import { deploymentsScenarios } from "./deployments.ts";
import { domainsScenarios } from "./domains.ts";
import { envScenarios } from "./env.ts";
import { helpScenarios } from "./help.ts";
import { initScenarios } from "./init.ts";
import { linkScenarios } from "./link.ts";
import { listScenarios } from "./list.ts";
import { outsideScenarios } from "./outside.ts";
import { PASCAL_DOCUMENTS } from "./pascal-documents.ts";
import { projectConfigScenarios } from "./project-config.ts";
import { showScenarios } from "./show.ts";
import { statsScenarios } from "./stats.ts";
import { writeCommandScenarios } from "./write-commands.ts";

const TABLE: Scenario[] = [
  ...listScenarios,
  ...showScenarios,
  ...linkScenarios,
  ...deleteScenarios,
  ...deployScenarios,
  ...deployAssetsScenarios,
  ...deploymentsScenarios,
  ...statsScenarios,
  ...envScenarios,
  ...writeCommandScenarios,
  ...createScenarios,
  ...initScenarios,
  ...domainsScenarios,
  ...projectConfigScenarios,
  ...configFlagScenarios,
  ...helpScenarios,
  ...outsideScenarios,
];

/**
 * D29 is declared here and not scenario by scenario: every document of the
 * family changed its keys at once. The list names the scenarios that print
 * one, and a test holds it to the snapshots.
 */
const withPascalKeys = (scenario: Scenario): Scenario =>
  PASCAL_DOCUMENTS.has(scenario.id)
    ? { ...scenario, declared: [...(scenario.declared ?? []), "D29"] }
    : scenario;

/** Every scenario, in one table that outlives the migration. */
export const SCENARIOS: Scenario[] = TABLE.map(withPascalKeys);
