/** Read the committed recordings. Node only: tests and `pnpm record` use it, nothing at run time. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Cassette } from "./cassette.ts";

/** Where `pnpm record` writes and tests read. */
export const RECORDINGS_DIR = fileURLToPath(new URL("../../test/recordings/", import.meta.url));

/** A cassette's file name: `pullzones.get-1234.json`. */
export const cassetteFile = (cassette: Cassette) => {
  const id = cassette.request.path
    .split("/")
    .filter((segment) => /^\d+$|^db_/.test(segment))
    .join("-");

  return `${cassette.command}${id ? `-${id}` : ""}.json`;
};

/** Every recording, in file order. */
export const loadCassettes = (dir: string = RECORDINGS_DIR): ReadonlyArray<Cassette> => {
  let files: string[];
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }

  return files
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Cassette);
};
