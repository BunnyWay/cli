import { type Dirent, readdirSync } from "node:fs";
import { extname } from "node:path";

/** Files in `dir` with one of `extensions` (lowercase, with the dot), sorted by name. */
export function matchingFiles(
  dir: string,
  extensions: readonly string[],
): string[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        extensions.includes(extname(entry.name).toLowerCase()),
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}
