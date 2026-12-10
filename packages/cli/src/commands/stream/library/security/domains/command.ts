import { resolveLibraryRef } from "@/commands/stream/library/library-ref.ts";
import { emitSecurityResult } from "@/commands/stream/library/security/shared.ts";
import { DONE, defineToolCommand } from "@/core/define-tool-command.ts";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import { isInteractive, prompts, withSpinner } from "@/core/ui.ts";
import {
  type ReferrerChanges,
  type SecuritySettings,
  streamSecurityGet,
  streamSecurityUpdate,
} from "@/tools/stream/index.ts";

type DomainAction = "allow" | "block" | "remove";

const DESCRIPTIONS: Record<DomainAction, string> = {
  allow:
    "Allow embeds on these domains only; every other domain is refused once the list has an entry.",
  block: "Refuse embeds on these domains.",
  remove: "Remove domains from the allowed or blocked list.",
};

const EXAMPLES: Record<DomainAction, [string, string][]> = {
  allow: [
    [
      "$0 stream libraries security domains allow example.com '*.example.com'",
      "Allow embeds on one site and its subdomains (linked library)",
    ],
  ],
  block: [
    [
      "$0 stream libraries security domains block bad.example --library my-library",
      "Block embeds on one domain",
    ],
  ],
  remove: [
    [
      "$0 stream libraries security domains remove example.com",
      "Remove a domain from whichever list holds it",
    ],
  ],
};

function parseDomains(values: string[]): string[] {
  return [
    ...new Set(
      values
        .flatMap((v) => String(v).split(","))
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

async function askDomains(
  action: DomainAction,
  security: SecuritySettings,
): Promise<string[]> {
  if (action === "remove") {
    const listed = [
      ...security.allowedDomains.map((d) => ({
        title: `${d} (allowed)`,
        value: d,
      })),
      ...security.blockedDomains.map((d) => ({
        title: `${d} (blocked)`,
        value: d,
      })),
    ];
    if (listed.length === 0) return [];
    const { picked } = await prompts({
      type: "multiselect",
      name: "picked",
      message: "Domains to remove (space to toggle):",
      choices: listed,
      min: 1,
    });
    return picked ?? [];
  }
  const { value } = await prompts({
    type: "text",
    name: "value",
    message: `Domains to ${action} (space- or comma-separated):`,
  });
  return parseDomains(String(value ?? "").split(/\s+/));
}

export function domainCommand(action: DomainAction) {
  let notice: string | undefined;
  return defineToolCommand({
    tool: streamSecurityUpdate,
    command: `${action} [domains..]`,
    describe: DESCRIPTIONS[action],
    progress: "Updating domains...",
    examples: EXAMPLES[action],

    builder: (yargs) =>
      yargs
        .positional("domains", {
          type: "string",
          array: true,
          describe:
            "Domains, space- or comma-separated (wildcards like *.example.com; prompts if omitted)",
        })
        .option("library", {
          alias: "lib",
          type: "string",
          describe: "Video library name or ID (defaults to the linked library)",
        }),

    prepare: async (args, ctx) => {
      const { library, output } = args;
      let domains = parseDomains(args.domains ?? []);
      if (domains.length === 0 && !isInteractive(output)) {
        throw new UserError(
          `No domains to ${action}.`,
          `Pass them as arguments, e.g. \`bunny stream libraries security domains ${action} example.com\`.`,
        );
      }
      const lib = await resolveLibraryRef(ctx, library, { output });
      const security = await withSpinner("Fetching security settings...", () =>
        streamSecurityGet.invoke(ctx, { library: lib.id }),
      );
      if (domains.length === 0) domains = await askDomains(action, security);
      if (domains.length === 0) {
        logger.log(
          action === "remove"
            ? "No domains on either list."
            : "No domains given.",
        );
        return DONE;
      }

      if (action === "allow" || action === "block") {
        if (action === "allow" && security.allowedDomains.length === 0)
          notice = "Embeds now only play on the allowed domains.";
        const referrers: ReferrerChanges = { [action]: domains };
        return { input: { library: lib.id, referrers } };
      }

      const allowed = new Set(
        security.allowedDomains.map((d) => d.toLowerCase()),
      );
      const blocked = new Set(
        security.blockedDomains.map((d) => d.toLowerCase()),
      );
      const referrers: ReferrerChanges = {};
      const missing: string[] = [];
      for (const domain of domains) {
        const key = domain.toLowerCase();
        if (allowed.has(key))
          referrers.removeAllowed = [
            ...(referrers.removeAllowed ?? []),
            domain,
          ];
        if (blocked.has(key))
          referrers.removeBlocked = [
            ...(referrers.removeBlocked ?? []),
            domain,
          ];
        if (!allowed.has(key) && !blocked.has(key)) missing.push(domain);
      }
      if (missing.length > 0 && output !== "json")
        logger.dim(`Not on either list: ${missing.join(", ")}.`);
      if (!referrers.removeAllowed && !referrers.removeBlocked) {
        if (output === "json")
          emitSecurityResult(
            {
              library: lib.id,
              complete: true,
              changes: missing.map((domain) => ({
                change: `remove ${domain}`,
                status: "skipped" as const,
              })),
            },
            output,
          );
        return DONE;
      }
      if (referrers.removeAllowed?.length === allowed.size && allowed.size > 0)
        notice = "The allowed list is now empty, so embeds play on any domain.";
      return { input: { library: lib.id, referrers } };
    },

    emit: (result, { output }) => {
      emitSecurityResult(result, output);
      if (output !== "json" && notice) logger.dim(notice);
      return true;
    },

    render: () => {},
  });
}
