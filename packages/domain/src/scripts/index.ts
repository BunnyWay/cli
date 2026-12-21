/**
 * The Edge Script's code. The object is data in generator/overlay/scripts.ts → the
 * IR; its use cases, outputs, deploy's read (with the code) and id picker
 * (every page of the listing) are registered here by the names the IR uses.
 */
import { Effect } from "effect";
import { choicesFrom } from "../kernel/business-object.ts";
import type { Handlers } from "../kernel/from-ir.ts";
import {
  CodeDeploy,
  DeployedScript,
  EnvPull,
  EnvPush,
  Script,
  ScriptDomainChange,
  ScriptDomains,
  ScriptEnv,
  ScriptProject,
} from "./model/script.ts";
import { deployCode } from "./usecases/code.ts";
import { createDeployedScript, updateScript } from "./usecases/deploy.ts";
import { addDomain, listDomains, removeDomain } from "./usecases/domains.ts";
import { listEnv, pullEnv, pushEnv, removeEnv, setEnv } from "./usecases/env.ts";
import { initScript, templateChoices } from "./usecases/init.ts";
import { listScripts, readDeployedScript, readScript } from "./usecases/script.ts";

export { kindOf, scriptFromResources } from "./mapping/script.ts";
export * from "./model/assets.ts";
export * from "./model/script.ts";
export { deployAssets } from "./usecases/assets.ts";
export { deployCode, publishCode, uploadCode } from "./usecases/code.ts";
export { createDeployedScript, createScript, updateScript } from "./usecases/deploy.ts";
export { addDomain, listDomains, removeDomain } from "./usecases/domains.ts";
export { listEnv, pullEnv, pushEnv, removeEnv, setEnv } from "./usecases/env.ts";
export { initScript } from "./usecases/init.ts";
export { listScripts, readDeployedScript, readScript } from "./usecases/script.ts";

export const handlers: Handlers = {
  outputs: {
    Script,
    DeployedScript,
    CodeDeploy,
    EnvPull,
    EnvPush,
    ScriptEnv,
    ScriptDomains,
    ScriptDomainChange,
    ScriptProject,
  },
  actions: {
    "scripts.env.list": (_, id) => listEnv(id),
    "scripts.env.set": (_, id, input) => setEnv(id, input),
    "scripts.env.remove": (_, id, input) => removeEnv(id, input),
    "scripts.domains.list": (_, id) => listDomains(id),
    "scripts.domains.add": (_, id, input) => addDomain(id, input),
    "scripts.domains.remove": (_, id, input) => removeDomain(id, input),
    "scripts.env.pull": (_, id, input) => pullEnv(id, input),
    "scripts.env.push": (_, id, input) => pushEnv(id, input),
    "scripts.deploy": (_, id, input) => deployCode(id, input),
    "scripts.init": (_, __, input) => initScript(input),
    "scripts.status": (_, id) => readScript(id),
    "scripts.create": (_, __, input) => createDeployedScript(input),
    "scripts.update": (_, id, input) => updateScript(id, input),
  },
  // Deploy compares the code too, which status doesn't read.
  reads: { "scripts.deployed": readDeployedScript },
  choices: {
    "scripts.choices": () => Effect.map(listScripts, choicesFrom),
    "scripts.templates": ({ type }) => templateChoices(type),
  },
};
