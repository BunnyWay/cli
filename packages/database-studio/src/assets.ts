import { readFile } from "node:fs/promises";

/** The built client's files by request path. The CLI's bundle swaps this module for one with the files embedded. */
const files: Record<string, { file: string; type: string }> = {
  "/index.html": {
    file: "index.html",
    type: "text/html; charset=utf-8",
  },
  "/assets/index.js": {
    file: "assets/index.js",
    type: "text/javascript; charset=utf-8",
  },
  "/assets/index.css": {
    file: "assets/index.css",
    type: "text/css; charset=utf-8",
  },
};

export interface Asset {
  body: Uint8Array;
  type: string;
}

/** A client file, or undefined when there's none at that path. */
export const readAsset = async (path: string): Promise<Asset | undefined> => {
  const found = Object.hasOwn(files, path) ? files[path] : undefined;
  if (!found) return undefined;
  try {
    const body = await readFile(
      new URL(`../dist/client/${found.file}`, import.meta.url),
    );
    return { body, type: found.type };
  } catch (err: unknown) {
    if ((err as { code?: string })?.code !== "ENOENT") throw err;
    throw new Error(
      "The studio's client isn't built. Run `pnpm build:studio` first.",
    );
  }
};
