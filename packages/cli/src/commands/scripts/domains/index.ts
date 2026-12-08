import type { CommandModule } from "yargs";
import { defineNamespace } from "@/core/define-namespace.ts";
import { scriptsDomainsAddCommand } from "./add.ts";
import { scriptsDomainsListCommand } from "./list.ts";
import { scriptsDomainsRemoveCommand } from "./remove.ts";
import { scriptsDomainsSslCommand } from "./ssl.ts";

const NAMESPACE = "domains";
const DESCRIPTION = "Manage custom domains for an Edge Script.";
/** Works, and stays out of help. */
const HIDDEN_ALIAS = "hostnames";

/** The `domains` namespace and its hidden `hostnames` alias, in the order help lists them. */
export const scriptsDomainsNamespaces = (): CommandModule[] => {
  const subcommands = [
    scriptsDomainsAddCommand,
    scriptsDomainsSslCommand,
    scriptsDomainsListCommand,
    scriptsDomainsRemoveCommand,
  ];
  return [
    defineNamespace(NAMESPACE, DESCRIPTION, subcommands),
    defineNamespace(HIDDEN_ALIAS, false, subcommands),
  ];
};
