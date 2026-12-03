import type { Scenario } from "../harness/scenario.ts";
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

/** Every scenario, in one table that outlives the migration. */
export const SCENARIOS: Scenario[] = [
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
