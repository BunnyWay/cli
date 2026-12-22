import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import {
  findConfigFile,
  getConfigWritePath,
  getImportCredentialsPath,
  SYSTEM_CONFIG_PATH,
} from "./paths.ts";
import {
  type ConfigFile,
  ConfigFileSchema,
  type SandboxRecord,
} from "./schema.ts";

export interface ResolvedConfig {
  apiKey: string;
  /** Custom API base URL. Only set when explicitly overridden via env or profile config. */
  apiUrl?: string;
  profile: string;
}

let warnedAboutEnvTypo = false;

export function resolveConfig(
  profile: string,
  apiKeyOverride?: string,
  verbose?: boolean,
): ResolvedConfig {
  const envApiUrl = process.env.BUNNYNET_API_URL || undefined;
  const isVerbose = verbose ?? false;

  if (apiKeyOverride) {
    logger.debug("API key loaded from --api-key flag", isVerbose);
    return {
      apiKey: apiKeyOverride,
      apiUrl: envApiUrl,
      profile: "",
    };
  }

  const envApiKey = process.env.BUNNYNET_API_KEY;

  if (envApiKey) {
    logger.debug("API key loaded from BUNNYNET_API_KEY", isVerbose);
    return {
      apiKey: envApiKey,
      apiUrl: envApiUrl,
      profile: "",
    };
  }

  if (process.env.BUNNY_API_KEY && !warnedAboutEnvTypo) {
    warnedAboutEnvTypo = true;
    logger.warn(
      "BUNNY_API_KEY is set, but the CLI reads BUNNYNET_API_KEY. Rename the variable to use that key.",
    );
  }

  const file = loadConfigFile();
  if (file?.profiles[profile]) {
    const p = file.profiles[profile];
    return {
      apiKey: p.api_key,
      apiUrl: envApiUrl ?? p.api_url,
      profile,
    };
  }

  if (profile === "default") {
    return { apiKey: "", apiUrl: envApiUrl, profile };
  }

  throw profileNotFound(profile);
}

export function loadConfigFile(): ConfigFile | null {
  const path = findConfigFile();
  if (!path) return null;
  setFileMode(path);

  try {
    const raw = readFileSync(path, "utf-8");
    return ConfigFileSchema.parse(JSON.parse(raw));
  } catch {
    logger.warn(`Failed to parse config file: ${path}`);
    return null;
  }
}

// The system-wide file keeps its own mode.
function setFileMode(path: string): void {
  if (path === SYSTEM_CONFIG_PATH) return;
  try {
    if (statSync(path).mode & 0o077) chmodSync(path, 0o600);
  } catch {}
}

function saveConfigFile(data: ConfigFile, filePath?: string): void {
  const target = filePath ?? getConfigWritePath();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  setFileMode(target);
}

export function setProfile(profile: string, apiKey: string): void {
  const existing = loadConfigFile() ?? { profiles: {}, sandboxes: {} };

  existing.profiles[profile] = {
    api_key: apiKey,
  };

  saveConfigFile(existing);
}

export function deleteProfile(profile: string): void {
  const existing = loadConfigFile();
  if (!existing?.profiles[profile]) throw profileNotFound(profile);

  delete existing.profiles[profile];
  saveConfigFile(existing);
}

export function profileExists(profile: string): boolean {
  const file = loadConfigFile();
  return !!file?.profiles[profile];
}

export function profileNotFound(profile: string): UserError {
  return new UserError(
    `Profile "${profile}" not found.`,
    'Run "bunny config profile list" to see your profiles.',
  );
}

export function requireProfile(profile: string): void {
  if (!profileExists(profile)) throw profileNotFound(profile);
}

export function getSandbox(name: string): SandboxRecord | null {
  return loadConfigFile()?.sandboxes?.[name] ?? null;
}

export function setSandbox(name: string, record: SandboxRecord): void {
  const existing = loadConfigFile() ?? { profiles: {}, sandboxes: {} };
  existing.sandboxes[name] = record;
  saveConfigFile(existing);
}

export function deleteSandbox(name: string): void {
  const existing = loadConfigFile();
  if (!existing) return;
  delete existing.sandboxes[name];
  saveConfigFile(existing);
}

// Profile, then source id, then environment variable name.
const ImportCredentialsSchema = z.record(
  z.string(),
  z.record(z.string(), z.record(z.string(), z.string())),
);
type ImportCredentials = z.infer<typeof ImportCredentialsSchema>;

function loadImportCredentials(): ImportCredentials {
  try {
    return ImportCredentialsSchema.parse(
      JSON.parse(readFileSync(getImportCredentialsPath(), "utf-8")),
    );
  } catch {
    return {};
  }
}

// Owner-only on every write, so a file created looser (or by an older version) is tightened too.
function saveImportCredentials(data: ImportCredentials): void {
  const target = getImportCredentialsPath();
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  chmodSync(target, 0o600);
}

export function getImportCredentials(
  profile: string,
  source: string,
): Record<string, string> {
  return loadImportCredentials()[profile]?.[source] ?? {};
}

export function setImportCredentials(
  profile: string,
  source: string,
  values: Record<string, string>,
): void {
  const all = loadImportCredentials();
  all[profile] = { ...all[profile], [source]: values };
  saveImportCredentials(all);
}

export function deleteImportCredentials(profile: string, source: string): void {
  const all = loadImportCredentials();
  if (!all[profile]?.[source]) return;
  delete all[profile][source];
  saveImportCredentials(all);
}
