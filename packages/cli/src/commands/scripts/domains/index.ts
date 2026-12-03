import type { CommandModule } from "yargs";
import { scriptsHostnamesCommands } from "@/commands/scripts/hostnames/index.ts";
import { defineNamespace } from "@/core/define-namespace.ts";
import { scriptsDomainsListCommand } from "./list.ts";
import { scriptsDomainsRemoveCommand } from "./remove.ts";
import { scriptsDomainsSslCommand } from "./ssl.ts";

const NAMESPACE = "domains";
const DESCRIPTION = "Manage custom domains for an Edge Script.";
/** Works, and stays out of help. */
const HIDDEN_ALIAS = "hostnames";

/**
 * `domains add` has not moved yet: it is still the command the shared
 * hostnames module builds. That module hands over a whole namespace and
 * may not change for this rewrite, so the one command is taken out of the
 * namespace it built, by registering the namespace on a recorder in place
 * of yargs. It goes when `add` moves.
 */
const oldAddCommand = (): CommandModule => {
  const registered: CommandModule[] = [];
  const recorder = {
    command: (module: CommandModule) => {
      registered.push(module);
      return recorder;
    },
  };
  const [namespace] = scriptsHostnamesCommands;
  if (typeof namespace?.builder !== "function") {
    throw new Error("the old domains namespace has no builder to read");
  }
  try {
    // The builder registers its four commands and then groups help options, which a recorder does not have: by then the commands are held.
    Reflect.apply(namespace.builder, undefined, [recorder]);
  } catch {
    // Nothing to do: see above.
  }
  const add = registered.find(
    (module) =>
      typeof module.command === "string" && module.command.startsWith("add "),
  );
  if (add === undefined) {
    throw new Error("the old domains namespace registered no add command");
  }
  return add;
};

/** The `domains` namespace and its hidden `hostnames` alias, in the order help lists them. */
export const scriptsDomainsNamespaces = (): CommandModule[] => {
  const subcommands = [
    oldAddCommand(),
    scriptsDomainsSslCommand,
    scriptsDomainsListCommand,
    scriptsDomainsRemoveCommand,
  ];
  return [
    defineNamespace(NAMESPACE, DESCRIPTION, subcommands),
    defineNamespace(HIDDEN_ALIAS, false, subcommands),
  ];
};
